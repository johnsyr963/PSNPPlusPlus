import test from 'node:test';
import assert from 'node:assert/strict';
import { toDoc } from '../src/sync/doc.mjs';

import { readLists, writeLists } from '../src/storage/lists-bridge.mjs';
import { LISTS_KEY } from '../src/constants/storage-keys.mjs';
import { runSyncCycle } from '../src/sync/sync-cycle.mjs';
import { fakeStorage, list, game, fakeServer, harness, device, ZERO } from './helpers/sync-cycle-fixtures.mjs';

// --- A CAS abort AFTER an accepted push must retry, not give up -------------
//
// The push is the point of no return: once the server has accepted the merge,
// this device HAS settled on it, and `base` has to say so. Returning from a CAS
// abort left `base` one generation behind the server. The next cycle then read
// every record the stale base did not know about as brand new and stamped it
// with a fresh `now` — which outranks a tombstone another device pushed in the
// meantime, so a game (or a whole list) deleted elsewhere came back everywhere.
//
// Reproduced end to end below with two devices and a revision-CAS server. It
// needs NO failure at all: the user simply saves an edit in PSNP+ while a sync
// is in flight, which is exactly what the CAS is watching for.
//
// The fix is to retry the attempt rather than return, so a fresh snapshot is
// re-merged against what was actually just written and the cycle reaches
// saveBase. The CAS itself is untouched — the stale merge is still abandoned,
// it is just no longer the end of the cycle.

/** Fires its callback exactly once: the user saves one edit, mid-cycle. */
const oneShot = (fn) => {
  let fired = false;
  return () => {
    if (!fired) {
      fired = true;
      fn();
    }
  };
};

const addGame = (storage, id) => {
  const lists = readLists(storage);
  lists[0].games.push(game(id));
  writeLists(storage, lists);
};

const removeGame = (storage, id) => {
  const lists = readLists(storage);
  lists[0].games = lists[0].games.filter((g) => g.id !== id);
  writeLists(storage, lists);
};

/**
 * Two devices, one server, one concurrent save.
 *
 * A adds game 77 and, in the same cycle, receives game 55 from B — so the
 * cycle both pushes AND has a local write to make, which is what puts the
 * saveBackup abort (path D) on the table at all. `abortDuring` picks which
 * await the user's save lands in.
 *
 * Game ids are numeric strings because PSNP game ids are, and a fixture that
 * did not match production data shape has already hidden a Critical here.
 */
async function casAbortAfterPush(abortDuring) {
  const server = fakeServer();
  const storageA = fakeStorage();
  writeLists(storageA, [list('L1', 'Backlog', [game('9000'), game('30')])]);
  const storageB = fakeStorage();
  const A = harness(storageA, server);
  const B = harness(storageB, server);
  const runA = (now, over = {}) => runSyncCycle({ ...A.args, now, ...over });
  const runB = (now) => runSyncCycle({ ...B.args, now });

  await runA(1000); // A publishes 9000, 30
  await runB(2000); // B receives them
  addGame(storageB, '55');
  await runB(3000); // the server gains 55

  addGame(storageA, '77'); // A's own new game
  const userSaves = oneShot(() => addGame(storageA, '88'));
  const over =
    abortDuring === 'push'
      ? {
          client: {
            getState: () => server.getState(),
            putState: async (revision, doc) => {
              const result = await server.putState(revision, doc);
              userSaves(); // lands after the push, before the CAS
              return result;
            },
          },
        }
      : {
          saveBackup: async (lists) => {
            A.backups.push(lists);
            userSaves(); // lands inside the backup await
          },
        };

  const cycle = await runA(4000, over);
  const baseAfter = A.base.lists.L1?.games ?? {};

  await runB(5000); // B receives 77
  const bSaw77 = (readLists(storageB)[0]?.games ?? []).some((g) => g.id === '77');
  removeGame(storageB, '77');
  await runB(6000); // B deletes it — a tombstone is pushed

  await runA(7000); // A's next cycle: does it resurrect 77?
  await runB(8000);

  return {
    cycle,
    baseAfter,
    bSaw77,
    aLists: readLists(storageA),
    bGames: (readLists(storageB)[0]?.games ?? []).map((g) => g.id),
    server,
  };
}

test("C: a CAS abort DURING the push still settles base, so another device's deletion holds", async () => {
  const r = await casAbortAfterPush('push');

  assert.equal(r.cycle.status, 'synced');
  assert.ok(r.bSaw77, 'the scenario is only meaningful if 77 actually reached B');
  assert.ok(!r.bGames.includes('77'), '77 was deleted on B and must stay deleted');
  // ...and the mechanism that makes that true: base must know about the push it
  // made, or the next cycle re-stamps 77 with a fresh `now` that outranks B's
  // tombstone.
  assert.ok('77' in r.baseAfter, 'base must record the record the server accepted');
  assert.equal(r.server.doc.lists.L1.deletedGames['77'] != null, true, 'the tombstone must survive on the server too');
  // ...and the edit the user made mid-cycle is not collateral damage.
  assert.deepEqual(
    r.aLists[0].games.map((g) => g.id).sort(),
    ['30', '55', '88', '9000'],
    "A keeps its own concurrent edit and B's game",
  );
  assert.deepEqual(r.bGames.sort(), ['30', '55', '88', '9000']);
});

test("D: a CAS abort during saveBackup still settles base, so another device's deletion holds", async () => {
  const r = await casAbortAfterPush('backup');

  assert.equal(r.cycle.status, 'synced');
  assert.ok(r.bSaw77, 'the scenario is only meaningful if 77 actually reached B');
  assert.ok(!r.bGames.includes('77'), '77 was deleted on B and must stay deleted');
  assert.ok('77' in r.baseAfter, 'base must record the record the server accepted');
  assert.equal(r.server.doc.lists.L1.deletedGames['77'] != null, true, 'the tombstone must survive on the server too');
  assert.deepEqual(
    r.aLists[0].games.map((g) => g.id).sort(),
    ['30', '55', '88', '9000'],
    "A keeps its own concurrent edit and B's game",
  );
  assert.deepEqual(r.bGames.sort(), ['30', '55', '88', '9000']);
});

test('the retry is bounded — storage changing on every attempt exhausts maxAttempts and corrupts nothing', async () => {
  // A pathological second tab that writes during EVERY push. The retry must
  // not spin: it gets maxAttempts tries and then gives up, leaving the other
  // tab's write intact, base unadvanced, and a delta that claims nothing.
  const storage = fakeStorage();
  writeLists(storage, [list('L1', 'Backlog', [game('9000')])]);
  const server = fakeServer(toDoc([list('L2', 'Wishlist', [game('55')])]), 1);
  const h = harness(storage, server);

  let pushes = 0;
  const realPut = server.putState.bind(server);
  server.putState = async (revision, doc) => {
    pushes += 1;
    const result = await realPut(revision, doc);
    // A different write every time, so the snapshot is stale on every attempt.
    writeLists(storage, [list('L1', 'Backlog', [game('9000'), game(`x${pushes}`)])]);
    return result;
  };

  const result = await runSyncCycle({ ...h.args, maxAttempts: 3 });

  assert.equal(pushes, 3, 'exactly maxAttempts attempts, then stop');
  assert.equal(result.status, 'synced');
  assert.equal(result.changed, false, 'no write ever reached storage');
  assert.deepEqual(result.delta, ZERO);
  // The other tab's last write survives untouched, and base did not advance
  // past a write that never happened.
  assert.deepEqual(
    readLists(storage).map((l) => l.id),
    ['L1'],
  );
  assert.deepEqual(
    readLists(storage)[0]
      .games.map((g) => g.id)
      .sort(),
    ['9000', 'x3'],
  );
  assert.equal(h.base.lists.L1, undefined, 'base must not claim an abandoned write');
});

test('a retry that SKIPS its own push still owes base the push the cycle already made', async () => {
  // The debt is the CYCLE's, not the attempt's. Attempt 1 pushes and its CAS
  // aborts; attempt 2 re-merges to exactly what attempt 1 wrote, so it skips
  // the push — and if the flag that drives the retry were scoped to the
  // attempt it would read false there, return, and strand `base` a generation
  // behind a push that definitely happened. That is the original bug wearing a
  // different hat, and it is reachable: an external write touching only fields
  // toDoc ignores changes the raw bytes (aborting the CAS) without changing
  // the merge (so the push is skipped).
  const storage = fakeStorage();
  writeLists(storage, [list('A', 'Wishlist', [game('g1')])]);
  const server = fakeServer(toDoc([list('B', 'Backlog', [game('g9')])]), 1);
  const h = harness(storage, server);
  const withIgnoredField = (value) =>
    storage.setItem(LISTS_KEY, JSON.stringify([{ ...list('A', 'Wishlist', [game('g1')]), zzIgnoredByToDoc: value }]));

  let pushes = 0;
  const realPut = server.putState.bind(server);
  server.putState = async (revision, doc) => {
    pushes += 1;
    if (pushes === 1) withIgnoredField(1); // aborts attempt 1's CAS
    return realPut(revision, doc);
  };
  let backups = 0;
  h.args.saveBackup = async () => {
    backups += 1;
    if (backups === 1) withIgnoredField(2); // aborts attempt 2's CAS
  };

  const result = await runSyncCycle(h.args);

  assert.equal(pushes, 1, 'attempt 2 re-merged to the same document and skipped its push');
  assert.equal(result.status, 'synced');
  assert.equal(result.changed, true);
  assert.deepEqual(
    readLists(storage)
      .map((l) => l.id)
      .sort(),
    ['A', 'B'],
  );
  assert.deepEqual(
    Object.keys(h.base.lists).sort(),
    ['A', 'B'],
    'base must settle on the document the server accepted back in attempt 1',
  );
});
