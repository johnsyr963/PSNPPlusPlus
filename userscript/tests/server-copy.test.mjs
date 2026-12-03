import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreServerCopy } from '../src/storage/server-copy.mjs';
import { UNREADABLE_KEY } from '../src/constants/storage-keys.mjs';
import { writeLists, readLists } from '../src/storage/lists-bridge.mjs';
import { LISTS_KEY } from '../src/constants/storage-keys.mjs';
import { toDoc } from '../src/sync/doc.mjs';
import { fakeStorage } from './fake-dom.mjs';

const list = (id, name, games = []) => ({
  id,
  name,
  tags: [],
  removeStartedGames: false,
  removeGames: false,
  orderBy: 'custom',
  direction: 'ascending',
  note: '',
  timestamp: 100,
  games,
});
const game = (id) => ({ id, title: id, platforms: {}, tags: [] });

const deps = (doc, revision = 305) => {
  const backups = [];
  const values = new Map();
  return {
    backups,
    values,
    client: { getState: async () => ({ revision, doc }) },
    saveBackup: async (lists) => {
      backups.push(lists);
      return 'id';
    },
    setValue: async (key, value) => {
      values.set(key, value);
    },
  };
};

test('lists gone from this device come back from the server', async () => {
  const storage = fakeStorage();
  const d = deps(toDoc([list('A', 'Wishlist', [game('g1')]), list('B', 'Backlog', [game('g2'), game('g3')])]));
  const result = await restoreServerCopy({ storage, ...d });
  assert.deepEqual(
    readLists(storage)
      .map((l) => l.id)
      .sort(),
    ['A', 'B'],
  );
  assert.equal(result.revision, 305);
  assert.equal(result.lists.length, 2);
  assert.equal(d.backups.length, 0, 'nothing was here to back up');
});

test('readable lists are backed up before the server copy replaces them', async () => {
  const storage = fakeStorage();
  writeLists(storage, [list('L', 'Local only')]);
  const d = deps(toDoc([list('A', 'Wishlist')]));
  await restoreServerCopy({ storage, ...d });
  assert.deepEqual(
    d.backups[0].map((l) => l.id),
    ['L'],
  );
  assert.deepEqual(
    readLists(storage).map((l) => l.id),
    ['A'],
  );
});

test('unreadable bytes are kept aside, never thrown away', async () => {
  const storage = fakeStorage();
  storage.setItem(LISTS_KEY, '{ this is not json');
  const d = deps(toDoc([list('A', 'Wishlist')]));
  await restoreServerCopy({ storage, ...d });
  assert.equal(d.values.get(UNREADABLE_KEY), '{ this is not json');
  assert.deepEqual(
    readLists(storage).map((l) => l.id),
    ['A'],
  );
});

test('deleted lists on the server stay deleted', async () => {
  const storage = fakeStorage();
  const doc = toDoc([list('A', 'Wishlist'), list('B', 'Gone')]);
  doc.lists.B.deletedAt = 5;
  await restoreServerCopy({ storage, ...deps(doc) });
  assert.deepEqual(
    readLists(storage).map((l) => l.id),
    ['A'],
  );
});

test('a server with no lists is refused, and this device is left alone', async () => {
  const storage = fakeStorage();
  writeLists(storage, [list('L', 'Local')]);
  const before = storage.getItem(LISTS_KEY);
  const d = deps(toDoc([]));
  await assert.rejects(restoreServerCopy({ storage, ...d }), /no lists/);
  assert.equal(storage.getItem(LISTS_KEY), before);
  assert.equal(d.backups.length, 0);
});

test('a server that cannot be reached changes nothing', async () => {
  const storage = fakeStorage();
  storage.setItem(LISTS_KEY, 'junk');
  const d = deps(null);
  d.client.getState = async () => {
    throw new Error('Network error');
  };
  await assert.rejects(restoreServerCopy({ storage, ...d }), /Network error/);
  assert.equal(storage.getItem(LISTS_KEY), 'junk');
  assert.equal(d.values.size, 0);
});
