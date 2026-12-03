import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, toDoc } from '../src/sync/doc.mjs';
import { stampChanges } from '../src/sync/merger.mjs';
import { readLists, writeLists } from '../src/storage/lists-bridge.mjs';
import { LISTS_KEY } from '../src/constants/storage-keys.mjs';
import { runSyncCycle } from '../src/sync/sync-cycle.mjs';
import { fakeStorage, list, game, gameTitled, fakeServer, harness, device } from './helpers/sync-cycle-fixtures.mjs';

// --- Pinned behavior (already correct; guard against regression) -----------

test('pinned: a throwing saveBackup leaves storage untouched', async () => {
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const before = storage.getItem(LISTS_KEY);
  const server = fakeServer(stampChanges(emptyDoc(), toDoc([list('A', 'Wishlist', [game('g1'), game('g2')])]), 500), 1);
  const h = harness(storage, server);
  h.args.saveBackup = async () => {
    throw new Error('backup failed');
  };

  await assert.rejects(() => runSyncCycle(h.args), /backup failed/);
  assert.equal(storage.getItem(LISTS_KEY), before);
});

test('pinned: a getState version failure leaves storage untouched', async () => {
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const before = storage.getItem(LISTS_KEY);
  const server = fakeServer();
  server.getState = async () => {
    throw new Error('Unsupported document version: 2');
  };
  const h = harness(storage, server);

  await assert.rejects(() => runSyncCycle(h.args), /Unsupported document version/);
  assert.equal(storage.getItem(LISTS_KEY), before);
});

test('two cycles never share one named-games array', async () => {
  // ZERO_DELTA is spread to build every delta. If it held the arrays, a shallow
  // copy would hand every delta the SAME array and one cycle's games would
  // accumulate into the next one's log — invisibly, and only in production
  // where cycles actually run more than once.
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const server = fakeServer(stampChanges(emptyDoc(), toDoc([list('A', 'Wishlist', [game('g1'), game('g2')])]), 500), 1);
  const h = harness(storage, server);

  const first = await runSyncCycle(h.args);
  const second = await runSyncCycle(h.args);

  assert.deepEqual(first.delta.addedGames, [{ title: 'Game g2', list: 'Wishlist' }]);
  assert.deepEqual(second.delta.addedGames, [], 'the second cycle added nothing');
  assert.notEqual(first.delta.addedGames, second.delta.addedGames, 'must not be the same array');
});

test('a huge first sync names a bounded number of games, not the whole library', async () => {
  // A first sync, or deleting a list, can move hundreds at once. The log wants
  // to say what changed, not reproduce the library into a Discord message.
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist')]);
  const many = Array.from({ length: 200 }, (_, i) => game(`g${i}`));
  const server = fakeServer(stampChanges(emptyDoc(), toDoc([list('B', 'Backlog', many)]), 500), 1);

  const result = await runSyncCycle(harness(storage, server).args);
  assert.equal(result.delta.gamesAdded, 200, 'the COUNT stays exact');
  assert.equal(result.delta.addedGames.length, 20, 'only the names are capped');
});

test("an adoption carries PSNP+'s active-list bookmark across the rename", async () => {
  // Pins the CALL SITE: deleting the repointActiveList call from the cycle left
  // the whole suite green, and this is the bug it exists to stop. A stranded
  // bookmark makes PSNP+ throw while building its green add-to-list button, so
  // the button vanishes from every row with nothing in the UI to explain it.
  const storage = fakeStorage({
    'psnpp-scriptstate': JSON.stringify({ version: '11.16', lastActiveGameList: 'local-1' }),
  });
  writeLists(storage, [list('local-1', 'Wishlist', [game('g1')])]);
  const server = fakeServer(stampChanges(emptyDoc(), toDoc([list('remote-1', 'Wishlist', [game('g2')])]), 500), 1);

  const result = await runSyncCycle(harness(storage, server).args);

  assert.equal(result.delta.listsLinked, 1, 'the list really was adopted');
  assert.deepEqual(
    readLists(storage).map((l) => l.id),
    ['remote-1'],
  );
  assert.equal(
    JSON.parse(storage.getItem('psnpp-scriptstate')).lastActiveGameList,
    'remote-1',
    'the bookmark must follow the id we renamed',
  );
});

test('a cycle with no adoption leaves the bookmark alone', async () => {
  const storage = fakeStorage({
    'psnpp-scriptstate': JSON.stringify({ lastActiveGameList: 'A' }),
  });
  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const server = fakeServer(stampChanges(emptyDoc(), toDoc([list('A', 'Wishlist', [game('g1'), game('g2')])]), 500), 1);

  await runSyncCycle(harness(storage, server).args);
  assert.equal(JSON.parse(storage.getItem('psnpp-scriptstate')).lastActiveGameList, 'A');
});

test('a purely local add reports itself in localDelta even though nothing was written locally', async () => {
  // The end-to-end shape of the logging bug: the user adds a game, the cycle
  // PUSHES it, writes nothing to localStorage, and `changed` is false. Only
  // localDelta can see that anything happened.
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const server = fakeServer();
  const h = harness(storage, server);
  await runSyncCycle(h.args); // settle: base now matches storage

  writeLists(storage, [list('A', 'Wishlist', [game('g1'), gameTitled('g2', 'Bloodborne')])]);
  const result = await runSyncCycle(h.args);

  assert.equal(result.status, 'synced');
  assert.equal(result.changed, false, 'a pure push writes nothing locally');
  assert.equal(result.delta.gamesAdded, 0, 'and the sync delta cannot see it');
  assert.equal(result.localDelta.gamesAdded, 1, 'but localDelta can');
  assert.deepEqual(result.localDelta.addedGames, [{ title: 'Bloodborne', list: 'Wishlist' }]);
});

test('a purely local removal is named too', async () => {
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist', [game('g1'), gameTitled('g2', 'Returnal')])]);
  const server = fakeServer();
  const h = harness(storage, server);
  await runSyncCycle(h.args);

  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const result = await runSyncCycle(h.args);

  assert.equal(result.localDelta.gamesRemoved, 1);
  assert.deepEqual(result.localDelta.removedGames, [{ title: 'Returnal', list: 'Wishlist' }]);
});

test('a deletion from another device repoints the bookmark and reports it', async () => {
  // End to end: B is deleted elsewhere, our merge removes it here, and the
  // bookmark pointing at B would otherwise kill the add-to-list button.
  const storage = fakeStorage({
    'psnpp-scriptstate': JSON.stringify({ lastActiveGameList: 'B' }),
  });
  const before = [list('A', 'Wishlist', [game('g1')]), list('B', 'Backlog', [game('g8')])];
  writeLists(storage, before);
  const base = toDoc(before);
  const server = fakeServer(stampChanges(base, toDoc([list('A', 'Wishlist', [game('g1')])]), 5000), 1);
  const h = harness(storage, server, base);

  const result = await runSyncCycle({ ...h.args, now: 6000 });

  assert.deepEqual(
    readLists(storage).map((l) => l.id),
    ['A'],
    'B really was removed',
  );
  assert.deepEqual(result.activeListRepair, { from: 'B', to: 'A' });
  assert.equal(JSON.parse(storage.getItem('psnpp-scriptstate')).lastActiveGameList, 'A');
});

test('deleting a game locally takes a backup of the state before the deletion', async () => {
  // The dangerous case: the deletion is PUSHED, nothing is written locally, so
  // `changed` is false and the old backup gate never fired — while the tombstone
  // went out to every other device. Nothing was recoverable anywhere.
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist', [game('g1'), gameTitled('g2', 'Returnal')])]);
  const server = fakeServer();
  const h = harness(storage, server);
  await runSyncCycle(h.args); // settle, so base matches storage
  h.backups.length = 0;

  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const result = await runSyncCycle(h.args);

  // A backup WAS always taken here — of currentLists, which is already
  // post-deletion. It preserved the absence and restored nothing.
  assert.equal(h.backups.length, 1, 'one snapshot per cycle');
  const saved = h.backups[0];
  assert.deepEqual(
    saved.map((l) => l.id),
    ['A'],
  );
  assert.deepEqual(
    saved[0].games.map((g) => g.id).sort(),
    ['g1', 'g2'],
    'the snapshot must be the state BEFORE the deletion, not after',
  );
});

test('deleting a whole list locally is snapshotted too', async () => {
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist', [game('g1')]), list('B', 'Backlog', [game('g8')])]);
  const server = fakeServer();
  const h = harness(storage, server);
  await runSyncCycle(h.args);
  h.backups.length = 0;

  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const result = await runSyncCycle(h.args);

  assert.equal(result.localDelta.listsRemoved, 1);
  assert.equal(h.backups.length, 1);
  assert.deepEqual(h.backups[0].map((l) => l.id).sort(), ['A', 'B'], 'B is in the snapshot');
});

test('an ordinary addition does not spend a backup slot', async () => {
  // Five slots. Snapshotting every edit would evict the deletion snapshots that
  // are the only ones that matter, and an addition is recoverable by re-adding.
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const server = fakeServer();
  const h = harness(storage, server);
  await runSyncCycle(h.args);
  h.backups.length = 0;

  writeLists(storage, [list('A', 'Wishlist', [game('g1'), game('g2')])]);
  await runSyncCycle(h.args);
  assert.equal(h.backups.length, 0);
});

test('a deletion that also receives something is backed up once, not twice', async () => {
  // Both gates can be true in one cycle; the slots are too few to spend two on it.
  const storage = fakeStorage();
  const before = [list('A', 'Wishlist', [game('g1'), gameTitled('g2', 'Returnal')])];
  writeLists(storage, before);
  const base = toDoc(before);
  const server = fakeServer(
    stampChanges(base, toDoc([list('A', 'Wishlist', [game('g1'), game('g2'), game('g9')])]), 5000),
    1,
  );
  const h = harness(storage, server, base);

  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const result = await runSyncCycle({ ...h.args, now: 6000 });

  assert.equal(result.changed, true, 'g9 arrives, so the cycle also writes');
  assert.equal(h.backups.length, 1, 'one cycle, one slot');
});
