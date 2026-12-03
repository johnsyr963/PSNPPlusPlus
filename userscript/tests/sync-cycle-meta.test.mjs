import test from 'node:test';
import assert from 'node:assert/strict';

import { readLists, writeLists } from '../src/storage/lists-bridge.mjs';

import { fakeStorage, list, game, fakeServer, device } from './helpers/sync-cycle-fixtures.mjs';

// --- Final wave: a list that OMITS a meta field ----------------------------
//
// Every other fixture in this project supplies all 8 META_FIELDS. Real lists do
// not have to: PSNP+ carries `!= null` fallbacks for removeGames, orderBy and
// direction, and importList hands createList an arbitrary shape. doc.mjs copies
// all 8 unconditionally, so such a list gets `meta.removeGames = undefined`,
// while the base document is persisted with JSON.stringify, which drops the key
// outright. Any comparison that renders the two differently makes sameRecord
// false forever, and meta.updatedAt re-stamps to `now` on every single cycle.

/** A PSNP+ list with no `removeGames` key at all. */
const partialList = (id, name, games = []) => ({
  id,
  name,
  tags: [],
  removeStartedGames: false,
  orderBy: 'custom',
  direction: 'ascending',
  note: '',
  timestamp: 100,
  games,
});

test('a rename converges on a list that omits a meta field', async () => {
  const server = fakeServer();
  const sA = fakeStorage();
  const sB = fakeStorage();
  writeLists(sA, [partialList('A', 'Wishlist', [game('g1')])]);
  writeLists(sB, [partialList('A', 'Wishlist', [game('g1')])]);
  const A = device(sA, server);
  const B = device(sB, server);
  await A.sync(1000);
  await B.sync(1000);

  // The user renames the list on device A.
  writeLists(sA, [partialList('A', 'Backlog', [game('g1')])]);
  await A.sync(2000);
  await B.sync(3000);
  await A.sync(4000);
  await B.sync(5000);

  // With meta.updatedAt re-stamped to `now` every cycle, whichever device syncs
  // last always wins, so the two flip between 'Backlog' and 'Wishlist' forever.
  assert.equal(readLists(sA)[0].name, 'Backlog');
  assert.equal(readLists(sB)[0].name, 'Backlog', 'the rename must reach device B and stay');
  assert.equal(server.doc.lists.A.meta.name, 'Backlog');
});

test('a deleted list stays deleted when it omits a meta field', async () => {
  const server = fakeServer();
  const sA = fakeStorage();
  const sB = fakeStorage();
  writeLists(sA, [partialList('A', 'Wishlist', [game('g1')])]);
  writeLists(sB, [partialList('A', 'Wishlist', [game('g1')])]);
  const A = device(sA, server);
  const B = device(sB, server);
  await A.sync(1000);
  await B.sync(1000);

  // The user deletes the list on device A.
  writeLists(sA, []);
  await A.sync(2000);
  assert.equal(server.doc.lists.A.deletedAt, 2000);

  // B has not touched it. A perpetually re-stamped meta.updatedAt makes
  // latestActivity(B) beat the deletion, so B resurrects it — permanently, and
  // deleting it again just resurrects it again.
  await B.sync(3000);
  assert.deepEqual(
    readLists(sB).map((l) => l.id),
    [],
    'the deletion must reach device B',
  );
  await A.sync(4000);
  assert.deepEqual(
    readLists(sA).map((l) => l.id),
    [],
    'and must not come back to device A',
  );
  assert.equal(server.doc.lists.A.deletedAt, 2000, 'the tombstone must survive both cycles');
});
