import { emptyDoc, toDoc } from '../../src/sync/doc.mjs';
import { runSyncCycle } from '../../src/sync/sync-cycle.mjs';

export const fakeStorage = (initial = {}) => {
  const data = { ...initial };
  return {
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = String(value);
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
};

export const list = (id, name, games = [], over = {}) => ({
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
  ...over,
});
export const game = (id) => ({ id, title: `Game ${id}`, platforms: { ps5: true }, tags: [] });
export const gameTitled = (id, title) => ({ id, title, platforms: { ps5: true }, tags: [] });

/** Server stub holding one document. */
export const fakeServer = (doc = emptyDoc(), revision = 0) => ({
  doc,
  revision,
  async getState() {
    return { revision: this.revision, updatedAt: 0, doc: this.doc };
  },
  async putState(baseRevision, doc) {
    if (baseRevision !== this.revision) {
      return { ok: false, conflict: true, revision: this.revision, doc: this.doc };
    }
    this.doc = doc;
    this.revision += 1;
    return { ok: true, revision: this.revision };
  },
});

export const harness = (storage, client, base = emptyDoc()) => {
  let saved = base;
  const backups = [];
  return {
    args: {
      storage,
      client,
      loadBase: async () => saved,
      saveBase: async (doc) => {
        saved = doc;
      },
      saveBackup: async (lists) => {
        backups.push(lists);
      },
      confirmAdoptions: async () => true,
      now: 1000,
    },
    get base() {
      return saved;
    },
    backups,
  };
};

/** A settled two-list world: base and server agree, storage is about to lie. */
export const corruptionHarness = () => {
  const storage = fakeStorage();
  const base = toDoc([list('A', 'Wishlist', [game('g1')]), list('C', 'Backlog', [game('g2')])]);
  const server = fakeServer(base, 1);
  return { storage, server, h: harness(storage, server, base) };
};

/** One device: its own storage and its own base, sharing a server. */
export const device = (storage, server) => {
  let saved = emptyDoc();
  return {
    storage,
    // saveBase mirrors main.mjs, which persists the base with JSON.stringify.
    sync: (now) =>
      runSyncCycle({
        storage,
        client: server,
        loadBase: async () => saved,
        saveBase: async (doc) => {
          saved = JSON.parse(JSON.stringify(doc));
        },
        saveBackup: async () => {},
        confirmAdoptions: async () => true,
        now,
      }),
  };
};

export const ZERO = {
  listsAdded: 0,
  listsRemoved: 0,
  gamesAdded: 0,
  gamesRemoved: 0,
  listsLinked: 0,
  // Named alongside the counts so the log can say WHICH game moved. Empty here
  // and asserted explicitly in the tests where something actually moved.
  addedGames: [],
  removedGames: [],
};

/** A server that counts pushes, so a skipped push is observable. */
export const countingServer = (doc = emptyDoc(), revision = 0) => {
  const server = fakeServer(doc, revision);
  server.pushes = 0;
  const realPut = server.putState.bind(server);
  server.putState = async (baseRevision, next) => {
    server.pushes += 1;
    return realPut(baseRevision, next);
  };
  return server;
};
