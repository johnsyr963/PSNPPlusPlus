import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyDoc, toDoc } from '../src/sync/doc.mjs';
import { stampChanges } from '../src/sync/merger.mjs';
import { readLists, writeLists } from '../src/storage/lists-bridge.mjs';
import { LISTS_KEY } from '../src/constants/storage-keys.mjs';
import { runSyncCycle } from '../src/sync/sync-cycle.mjs';
import {
  fakeStorage,
  list,
  game,
  fakeServer,
  harness,
  corruptionHarness,
  device,
  ZERO,
} from './helpers/sync-cycle-fixtures.mjs';

// --- Fix round 4: corrupt storage (P1) and unfreeze divergence (P2) ---------

test('unreadable psnpp-lists is corruption, not "everything was deleted here"', async () => {
  const storage = fakeStorage();
  const base = toDoc([list('A', 'Wishlist', [game('g1')]), list('C', 'Backlog', [game('g2')])]);
  const server = fakeServer(base, 1);
  const h = harness(storage, server, base);

  // A truncated quota write, storage corruption, or another script writing junk
  // to the key. readLists swallows the parse failure and returns [] — which,
  // against a populated base, reads as "the user deleted every list".
  storage.setItem(LISTS_KEY, '{ this is not json');

  const result = await runSyncCycle(h.args);
  assert.equal(result.status, 'corrupt');
  assert.equal(result.reason, 'unreadable', 'the halt says which of its two causes it is');
  assert.equal(result.changed, false);
  assert.equal(server.revision, 1, 'nothing may be pushed from an unreadable local state');
  assert.equal(server.doc.lists.A.deletedAt, null);
  assert.equal(server.doc.lists.C.deletedAt, null);
  assert.equal(storage.getItem(LISTS_KEY), '{ this is not json', 'storage left as-is');
  assert.equal(h.backups.length, 0);
  assert.deepEqual(Object.keys(h.base.lists).sort(), ['A', 'C'], 'base must not advance');
});

test('an empty list array is a legitimate empty state, not corruption', async () => {
  const storage = fakeStorage();
  writeLists(storage, []);
  const server = fakeServer();
  const h = harness(storage, server);

  const result = await runSyncCycle(h.args);
  assert.equal(result.status, 'synced');
});

test('unfreezing a 📡 list that diverged from the server does not delete the difference', async () => {
  const storage = fakeStorage();
  // F is settled on the server with two games, under the server's name.
  const base = toDoc([list('F', 'Server Name', [game('g1'), game('g2')])]);
  const server = fakeServer(stampChanges(emptyDoc(), base, 500), 1);
  const h = harness(storage, server, base);

  // The user turns F into a 📡 remote list. PSNP+ repopulates the row from the
  // feed URL, so its content diverges from the server's copy.
  writeLists(storage, [list('F', 'Feed Name', [game('g1')], { url: 'https://x/y.json' })]);
  await runSyncCycle(h.args);
  assert.equal(server.doc.lists.F.deletedAt, null);

  // Later the user clears the url. F is syncable again, still holding only what
  // the feed left in it.
  writeLists(storage, [list('F', 'Feed Name', [game('g1')])]);
  const result = await runSyncCycle({ ...h.args, now: 5000 });
  assert.equal(result.status, 'synced');
  // The server's copy is not "missing from local" — this device simply was not
  // syncing F. Nothing it holds may be deleted server-wide.
  assert.deepEqual(Object.keys(server.doc.lists.F.games).sort(), ['g1', 'g2'], 'g2 must survive');
  assert.deepEqual(Object.keys(server.doc.lists.F.deletedGames), []);
  assert.deepEqual(
    readLists(storage)[0]
      .games.map((g) => g.id)
      .sort(),
    ['g1', 'g2'],
  );
});

test('a list deleted while frozen is deliberately NOT deleted server-wide (accepted tradeoff of keeping frozen lists out of base)', async () => {
  const storage = fakeStorage();
  const base = toDoc([list('F', 'Wishlist', [game('g1')])]);
  const server = fakeServer(stampChanges(emptyDoc(), base, 500), 1);
  const h = harness(storage, server, base);

  // F is frozen, and a cycle runs while it is frozen — which is what drops it
  // from base. That drop is what stops an unfreeze from deleting the server's
  // diverged content (see the previous test); this test pins what it costs.
  writeLists(storage, [list('F', 'Wishlist', [game('g1')], { url: 'https://x/y.json' })]);
  await runSyncCycle(h.args);
  assert.deepEqual(Object.keys(h.base.lists), [], 'frozen lists must not be in base');

  // Now the user deletes the 📡 row outright, while it is still frozen.
  writeLists(storage, []);
  const result = await runSyncCycle({ ...h.args, now: 6000 });
  assert.equal(result.status, 'synced');

  // THIS IS DELIBERATE, NOT A BUG. Frozen means excluded from sync entirely, so
  // this device has no standing to delete F anywhere else — it was not syncing
  // it. The alternative (keeping frozen lists in base so the delete
  // propagates) silently destroys diverged content on unfreeze, which is
  // unrecoverable; a deletion that does not propagate is not.
  assert.equal(server.doc.lists.F.deletedAt, null, 'the delete must NOT propagate');
  assert.deepEqual(Object.keys(server.doc.lists.F.games), ['g1']);

  // Visible consequence: the server still holds F, and this device no longer
  // has any record saying otherwise, so F comes back as an ordinary synced
  // list. Deleting it again now — unfrozen — does propagate normally.
  assert.deepEqual(
    readLists(storage).map((l) => l.id),
    ['F'],
  );
  assert.equal(readLists(storage)[0].url, undefined);
});

// --- Fix round 6: looksCorrupt must ask whether the bytes parsed -----------
//
// Round 4's guard byte-compared `raw.trim()` against a whitelist of "empty"
// spellings, which leaked in both directions. Each case below is a real byte
// sequence a browser can end up with.

const assertNothingDestroyed = (server, h, storage, raw) => {
  assert.equal(server.revision, 1, 'nothing may be pushed');
  assert.equal(server.doc.lists.A.deletedAt, null);
  assert.equal(server.doc.lists.C.deletedAt, null);
  assert.equal(storage.getItem(LISTS_KEY), raw, 'storage left as-is');
  assert.equal(h.backups.length, 0);
  assert.deepEqual(Object.keys(h.base.lists).sort(), ['A', 'C'], 'base must not advance');
};

test('an empty string does not parse and is corruption, not an empty state', async () => {
  const { storage, server, h } = corruptionHarness();
  storage.setItem(LISTS_KEY, '');

  const result = await runSyncCycle(h.args);
  assert.equal(result.status, 'corrupt');
  assertNothingDestroyed(server, h, storage, '');
});

test('a BOM-contaminated [] does not parse and is corruption', async () => {
  const { storage, server, h } = corruptionHarness();
  // U+FEFF is WhiteSpace, so String.prototype.trim removes it — but JSON.parse
  // rejects it. Any check that trims before comparing lets this straight through.
  storage.setItem(LISTS_KEY, '﻿[]');

  const result = await runSyncCycle(h.args);
  assert.equal(result.status, 'corrupt');
  assertNothingDestroyed(server, h, storage, '﻿[]');
});

test('an array of id-less objects is corruption, not a set of lists', async () => {
  const { storage, server, h } = corruptionHarness();
  // readLists only filters null/non-object, so `{}` survives as a "list" and
  // makes any emptiness test short-circuit. toDoc then keys it by its missing
  // id, i.e. under the literal string "undefined".
  storage.setItem(LISTS_KEY, '[{}]');

  const result = await runSyncCycle(h.args);
  assert.equal(result.status, 'corrupt');
  assertNothingDestroyed(server, h, storage, '[{}]');
  assert.equal(server.doc.lists.undefined, undefined, 'no list may be created under id "undefined"');
});

test('valid JSON spellings of an empty array still sync (no false positive)', async () => {
  for (const raw of ['[ ]', '[\n]', '[\n\n]']) {
    const storage = fakeStorage();
    storage.setItem(LISTS_KEY, raw);
    const server = fakeServer();
    const h = harness(storage, server);

    const result = await runSyncCycle(h.args);
    assert.equal(result.status, 'synced', `${JSON.stringify(raw)} is valid JSON for an empty list set`);
  }
});

// --- Final wave: an ABSENT psnpp-lists key ---------------------------------
//
// PSNP+ never removes the key by ordinary use — deleting the last list writes
// `[]` (ListStorage.remove -> _save). Its "Clear" button does
// (clearData -> ListStorage.clear -> localStorage.removeItem), as does clearing
// site data for psnprofiles.com. The GM-stored base lives in extension storage
// and survives all of them, so "key gone, base populated" is a wipe, not a
// deletion — and reading it as a deletion tombstones every list server-wide
// while taking ZERO backups (both sides collapse to empty, so changed is false).

test('PSNP+ Clear (an absent key) against a populated base is corruption, not a server-wide delete', async () => {
  const { storage, server, h } = corruptionHarness();
  writeLists(storage, [list('A', 'Wishlist', [game('g1')]), list('C', 'Backlog', [game('g2')])]);
  storage.removeItem(LISTS_KEY);

  const result = await runSyncCycle(h.args);
  assert.equal(result.status, 'corrupt');
  assert.equal(result.reason, 'missing', 'gone, not unreadable: the server copy is the way back');
  assert.equal(result.changed, false);
  assertNothingDestroyed(server, h, storage, null);
});

test('a brand-new device (absent key, EMPTY base) is not corruption and pulls the server down', async () => {
  const storage = fakeStorage();
  const server = fakeServer(stampChanges(emptyDoc(), toDoc([list('A', 'Wishlist', [game('g1')])]), 500), 1);
  const h = harness(storage, server);
  assert.equal(storage.getItem(LISTS_KEY), null, 'the key has never been written on this device');

  const result = await runSyncCycle(h.args);
  assert.equal(result.status, 'synced');
  assert.deepEqual(
    readLists(storage).map((l) => l.id),
    ['A'],
    'the server lists must arrive',
  );
  assert.equal(server.doc.lists.A.deletedAt, null, 'and nothing may be tombstoned');
});

test('a new device whose base holds only TOMBSTONES still syncs (the guard must not count deleted lists)', async () => {
  // The other device deleted every list, so the server's document is all
  // tombstones. Tombstones live in base for TOMBSTONE_TTL_MS (90 days), and
  // fromDoc skips deletedAt != null — so this device's first cycle writes
  // nothing (changed === false, psnpp-lists stays absent) while base.lists
  // gains a key. Counting keys rather than LIVE lists then wedges the device
  // permanently: every later cycle reports corrupt, it never receives a list
  // created afterwards, and the chip tells a perfectly healthy browser its
  // data is unreadable while offering zero backups to restore.
  const storage = fakeStorage();
  const deletedWorld = stampChanges(toDoc([list('A', 'Wishlist', [game('g1')])]), emptyDoc(), 500);
  assert.equal(deletedWorld.lists.A.deletedAt, 500, 'the server world is a tombstone');
  const server = fakeServer(deletedWorld, 1);
  const h = harness(storage, server);

  // Cycle 1: nothing to write locally, but base picks up the tombstone.
  const first = await runSyncCycle(h.args);
  assert.equal(first.status, 'synced');
  assert.equal(storage.getItem(LISTS_KEY), null, 'nothing is written, so the key stays absent');
  assert.deepEqual(Object.keys(h.base.lists), ['A'], 'base now has a key — but no LIVE list');

  // Cycle 2: same healthy device, same absent key. Still not corruption.
  const second = await runSyncCycle({ ...h.args, now: 2000 });
  assert.equal(second.status, 'synced', 'a tombstone-only base must not read as a wipe');

  // And the device must still be able to receive a list created elsewhere.
  const withZ = stampChanges(emptyDoc(), toDoc([list('Z', 'New List', [game('g2')])]), 3000);
  server.doc = { version: 1, lists: { ...server.doc.lists, ...withZ.lists } };
  const third = await runSyncCycle({ ...h.args, now: 4000 });
  assert.equal(third.status, 'synced');
  assert.equal(third.changed, true);
  assert.deepEqual(
    readLists(storage).map((l) => l.id),
    ['Z'],
    'the new list must arrive',
  );
});

test('deleting the last list ("[]") is a real deletion and still mints a tombstone', async () => {
  const storage = fakeStorage();
  const base = toDoc([list('A', 'Wishlist', [game('g1')])]);
  const server = fakeServer(stampChanges(emptyDoc(), base, 500), 1);
  const h = harness(storage, server, base);
  // ListStorage.remove -> _save writes an empty array; it never removes the key.
  writeLists(storage, []);
  assert.equal(storage.getItem(LISTS_KEY), '[]');

  const result = await runSyncCycle({ ...h.args, now: 6000 });
  assert.equal(result.status, 'synced');
  assert.equal(server.doc.lists.A.deletedAt, 6000, 'this deletion MUST propagate');
});

test('[null] is corruption — the length check is what stops it reading as "everything was deleted"', async () => {
  const { storage, server, h } = corruptionHarness();
  // readLists filters the null away and returns [], which against a populated
  // base is indistinguishable from "the user deleted every list here" unless
  // looksCorrupt notices that one parsed entry did not survive the filter.
  storage.setItem(LISTS_KEY, '[null]');

  const result = await runSyncCycle(h.args);
  assert.equal(result.status, 'corrupt');
  assertNothingDestroyed(server, h, storage, '[null]');
});
