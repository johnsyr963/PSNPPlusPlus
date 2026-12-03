// ==UserScript==
// @name         PSNP++
// @namespace    psnppp.trippixn
// @version      2.3.41
// @description  Two-way cross-device sync for your PSNP+ game lists
// @icon         https://raw.githubusercontent.com/trippixn963/PSNPPlusPlus/main/assets/icon-128.png
// @author       Trippixn
// @homepage     https://trippixn.com
// @supportURL   https://discord.gg/syria
// @match        https://psnprofiles.com/*
// @run-at       document-start
// @inject-into  page
// @sandbox      raw
// @noframes
// @grant        GM_xmlhttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @connect      trippixn.com
// @downloadURL  https://trippixn.com/psnppp.user.js
// @updateURL    https://trippixn.com/psnppp.meta.js
// ==/UserScript==
(() => {
  // userscript/src/sync/doc.mjs
  var DOC_VERSION = 1;
  var META_FIELDS = ["name", "tags", "removeStartedGames", "removeGames", "orderBy", "direction", "note", "timestamp"];
  function emptyDoc() {
    return { version: DOC_VERSION, lists: {} };
  }
  function isRemoteList(list) {
    return typeof list.url === "string" && list.url !== "";
  }
  function splitRemote(lists) {
    const syncable = [];
    const remote = [];
    for (const list of lists) {
      (isRemoteList(list) ? remote : syncable).push(list);
    }
    return { syncable, remote };
  }
  function toDoc(lists) {
    const doc = emptyDoc();
    for (const list of splitRemote(lists).syncable) {
      const meta = { updatedAt: 0 };
      for (const field of META_FIELDS) meta[field] = list[field];
      const games = {};
      const gameOrder = [];
      for (const game of list.games ?? []) {
        games[game.id] = { ...game, updatedAt: 0 };
        gameOrder.push(game.id);
      }
      doc.lists[list.id] = {
        meta,
        games,
        gameOrder,
        orderUpdatedAt: 0,
        deletedGames: {},
        deletedAt: null
      };
    }
    return doc;
  }
  function fromDoc(doc) {
    const lists = [];
    for (const [listId, node] of Object.entries(doc.lists)) {
      if (node.deletedAt != null) continue;
      const ordered = node.gameOrder.filter((id) => node.games[id] != null);
      const seen = new Set(ordered);
      for (const id of Object.keys(node.games)) {
        if (!seen.has(id)) ordered.push(id);
      }
      const list = { id: listId };
      for (const field of META_FIELDS) list[field] = node.meta[field];
      list.games = ordered.map((id) => {
        const { updatedAt, ...game } = node.games[id];
        return game;
      });
      lists.push(list);
    }
    return lists;
  }

  // userscript/src/sync/sync-client.mjs
  function gmRequest(options) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        ...options,
        onload: (response) => resolve({ status: response.status, responseText: response.responseText }),
        onerror: () => reject(new Error("Network error")),
        ontimeout: () => reject(new Error("Request timed out")),
        onabort: () => reject(new Error("Request aborted"))
      });
    });
  }
  function parseBody(response) {
    try {
      return JSON.parse(response.responseText);
    } catch {
      const snippet = String(response.responseText ?? "").slice(0, 120);
      throw new Error(`Malformed response body (HTTP ${response.status}): ${snippet}`);
    }
  }
  function assertDocVersion(doc) {
    if (doc == null || doc.version !== DOC_VERSION) {
      throw new Error(`Unsupported document version: ${doc?.version}`);
    }
  }
  function createSyncClient({ endpoint, key, request = gmRequest, timeoutMs = 15e3 }) {
    const base = String(endpoint).replace(/\/+$/, "");
    const headers = { "X-Sync-Key": key, "Content-Type": "application/json" };
    const url = `${base}/state`;
    return {
      async getState() {
        const response = await request({
          method: "GET",
          url,
          headers,
          timeout: timeoutMs
        });
        if (response.status !== 200) {
          throw new Error(`Sync server returned ${response.status}`);
        }
        const body = parseBody(response);
        assertDocVersion(body.doc);
        return { revision: body.revision, updatedAt: body.updatedAt, doc: body.doc };
      },
      async putState(baseRevision, doc) {
        const response = await request({
          method: "PUT",
          url,
          headers,
          timeout: timeoutMs,
          data: JSON.stringify({ baseRevision, doc })
        });
        if (response.status === 409) {
          const body = parseBody(response);
          assertDocVersion(body.doc);
          return { ok: false, conflict: true, revision: body.revision, doc: body.doc };
        }
        if (response.status !== 200) {
          throw new Error(`Sync server returned ${response.status}`);
        }
        return { ok: true, revision: parseBody(response).revision };
      }
    };
  }

  // userscript/src/logging/treelog.mjs
  var REQUEST_TIMEOUT_MS = 1e4;
  async function sendTree({ endpoint, key, title, items = [], emoji = "\u{1F4E6}", device = "", request = gmRequest }) {
    if (!endpoint || !key || !title) return false;
    const rows = device ? [["Device", device], ...items] : items;
    try {
      const response = await request({
        method: "POST",
        url: `${String(endpoint).replace(/\/+$/, "")}/log`,
        headers: { "Content-Type": "application/json", "X-Sync-Key": key },
        data: JSON.stringify({
          title: String(title),
          emoji: String(emoji),
          // Values are stringified HERE rather than server-side so a value that
          // cannot serialise costs one row, not the whole tree.
          items: rows.map(([k, v]) => [String(k), safeValue(v)])
        }),
        timeout: REQUEST_TIMEOUT_MS
      });
      return response?.status >= 200 && response?.status < 300;
    } catch {
      return false;
    }
  }
  function safeValue(value) {
    try {
      if (value == null) return "";
      if (typeof value === "string") return value;
      if (typeof value === "number" || typeof value === "boolean") return String(value);
      return JSON.stringify(value) ?? String(value);
    } catch {
      return "<unrenderable>";
    }
  }
  function sendTreeWithin(args, maxWaitMs) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), maxWaitMs);
      timer.unref?.();
      sendTree(args).then((sent) => {
        clearTimeout(timer);
        resolve(sent);
      });
    });
  }
  function createTreeLog({ endpoint, key, device = "", request = gmRequest } = {}) {
    return function log(title, items, emoji = "\u{1F4E6}") {
      void sendTree({ endpoint, key, title, items, emoji, device, request });
    };
  }

  // userscript/src/logging/device.mjs
  var BROWSERS = [
    ["Edg/", "Edge"],
    ["OPR/", "Opera"],
    ["Vivaldi/", "Vivaldi"],
    ["Firefox/", "Firefox"],
    ["Chrome/", "Chrome"],
    ["Safari/", "Safari"]
  ];
  var PLATFORMS = [
    ["Windows", "Windows"],
    ["Android", "Android"],
    ["iPhone", "iOS"],
    ["iPad", "iPadOS"],
    ["CrOS", "ChromeOS"],
    ["Mac OS X", "macOS"],
    ["Macintosh", "macOS"],
    ["Linux", "Linux"]
  ];
  function describeDevice(userAgent) {
    const agent = String(userAgent ?? "");
    if (agent === "") return "unknown device";
    const browser = BROWSERS.find(([token]) => agent.includes(token))?.[1] ?? "a browser";
    const platform = PLATFORMS.find(([token]) => agent.includes(token))?.[1] ?? "an unknown platform";
    return `${browser} on ${platform}`;
  }
  function currentDevice() {
    try {
      return describeDevice(typeof navigator !== "undefined" ? navigator.userAgent : "");
    } catch {
      return "unknown device";
    }
  }

  // userscript/src/sync/merger.mjs
  var TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1e3;
  var clone = (value) => JSON.parse(JSON.stringify(value));
  function stableStringify(obj) {
    if (obj === null || typeof obj !== "object") {
      return JSON.stringify(obj);
    }
    if (Array.isArray(obj)) {
      return "[" + obj.map((v) => v === void 0 ? "null" : stableStringify(v)).join(",") + "]";
    }
    const sorted = Object.keys(obj).filter((k) => obj[k] !== void 0).sort().map((k) => `"${k}":${stableStringify(obj[k])}`);
    return "{" + sorted.join(",") + "}";
  }
  function sameRecord(a, b) {
    if (a == null || b == null) return false;
    const { updatedAt: _a, ...left } = a;
    const { updatedAt: _b, ...right } = b;
    return stableStringify(left) === stableStringify(right);
  }
  function sameOrder(a, b) {
    return a.length === b.length && a.every((id, i) => id === b[i]);
  }
  function stampChanges(base, local, now) {
    const out = { version: DOC_VERSION, lists: {} };
    for (const [listId, localList] of Object.entries(local.lists)) {
      const baseList = base.lists[listId];
      const node = clone(localList);
      node.meta.updatedAt = sameRecord(localList.meta, baseList?.meta) ? baseList.meta.updatedAt : now;
      node.orderUpdatedAt = baseList != null && sameOrder(localList.gameOrder, baseList.gameOrder) ? baseList.orderUpdatedAt : now;
      for (const [gameId, localGame] of Object.entries(localList.games)) {
        const baseGame = baseList?.games?.[gameId];
        node.games[gameId].updatedAt = sameRecord(localGame, baseGame) ? baseGame.updatedAt : now;
      }
      node.deletedGames = {};
      for (const [gameId, timestamp] of Object.entries(baseList?.deletedGames ?? {})) {
        if (localList.games[gameId] == null) {
          node.deletedGames[gameId] = timestamp;
        }
      }
      for (const gameId of Object.keys(baseList?.games ?? {})) {
        if (localList.games[gameId] == null && node.deletedGames[gameId] == null) {
          node.deletedGames[gameId] = now;
        }
      }
      node.deletedAt = null;
      out.lists[listId] = node;
    }
    for (const [listId, baseList] of Object.entries(base.lists)) {
      if (local.lists[listId] != null) continue;
      out.lists[listId] = {
        meta: clone(baseList.meta),
        games: {},
        gameOrder: [],
        orderUpdatedAt: baseList.orderUpdatedAt,
        deletedGames: clone(baseList.deletedGames ?? {}),
        deletedAt: baseList.deletedAt ?? now
      };
    }
    return out;
  }
  function mergeTombstones(left = {}, right = {}) {
    const out = { ...left };
    for (const [gameId, deletedAt] of Object.entries(right)) {
      if (out[gameId] == null || deletedAt > out[gameId]) out[gameId] = deletedAt;
    }
    return out;
  }
  function latestActivity(node) {
    if (node == null) return 0;
    let latest = Math.max(node.meta?.updatedAt ?? 0, node.orderUpdatedAt ?? 0);
    for (const game of Object.values(node.games ?? {})) {
      if (game.updatedAt > latest) latest = game.updatedAt;
    }
    return latest;
  }
  function pickNewer(localItem, remoteItem) {
    const localTs = localItem?.updatedAt ?? 0;
    const remoteTs = remoteItem?.updatedAt ?? 0;
    if (localTs !== remoteTs) return localTs > remoteTs ? localItem : remoteItem;
    return stableStringify(localItem) >= stableStringify(remoteItem) ? localItem : remoteItem;
  }
  function pickOrderSource(localNode, remoteNode) {
    if (localNode.deletedAt != null) return remoteNode;
    if (remoteNode.deletedAt != null) return localNode;
    const localTs = localNode.orderUpdatedAt ?? 0;
    const remoteTs = remoteNode.orderUpdatedAt ?? 0;
    if (localTs !== remoteTs) return localTs > remoteTs ? localNode : remoteNode;
    return stableStringify(localNode.gameOrder) >= stableStringify(remoteNode.gameOrder) ? localNode : remoteNode;
  }
  function mergeList(localNode, remoteNode) {
    if (localNode == null) return clone(remoteNode);
    if (remoteNode == null) return clone(localNode);
    const deletedAt = Math.max(localNode.deletedAt ?? 0, remoteNode.deletedAt ?? 0);
    if (deletedAt > 0) {
      const survivor = localNode.deletedAt != null ? remoteNode : localNode;
      if (deletedAt > latestActivity(survivor)) {
        const meta2 = clone(pickNewer(localNode.meta, remoteNode.meta));
        const deletingNode = localNode.deletedAt != null ? localNode : remoteNode;
        return {
          meta: meta2,
          games: {},
          gameOrder: [],
          orderUpdatedAt: deletingNode.orderUpdatedAt ?? 0,
          deletedGames: mergeTombstones(localNode.deletedGames, remoteNode.deletedGames),
          deletedAt
        };
      }
    }
    const meta = clone(pickNewer(localNode.meta, remoteNode.meta));
    const deletedGames = mergeTombstones(localNode.deletedGames, remoteNode.deletedGames);
    const games = {};
    const gameIds = /* @__PURE__ */ new Set([...Object.keys(localNode.games), ...Object.keys(remoteNode.games)]);
    for (const gameId of gameIds) {
      const localGame = localNode.games[gameId];
      const remoteGame = remoteNode.games[gameId];
      const winner = localGame == null ? remoteGame : remoteGame == null ? localGame : pickNewer(localGame, remoteGame);
      const tombstone = deletedGames[gameId];
      if (tombstone != null && tombstone > winner.updatedAt) continue;
      if (tombstone != null) delete deletedGames[gameId];
      games[gameId] = clone(winner);
    }
    const orderSource = pickOrderSource(localNode, remoteNode);
    const gameOrder = orderSource.gameOrder.filter((id) => games[id] != null);
    const seen = new Set(gameOrder);
    for (const gameId of Object.keys(games)) {
      if (!seen.has(gameId)) gameOrder.push(gameId);
    }
    return {
      meta,
      games,
      gameOrder,
      orderUpdatedAt: Math.max(localNode.orderUpdatedAt ?? 0, remoteNode.orderUpdatedAt ?? 0),
      deletedGames,
      deletedAt: null
    };
  }
  function mergeDoc(base, local, remote, now) {
    const out = { version: DOC_VERSION, lists: {} };
    const listIds = /* @__PURE__ */ new Set([...Object.keys(local.lists), ...Object.keys(remote.lists)]);
    for (const listId of listIds) {
      out.lists[listId] = mergeList(local.lists[listId], remote.lists[listId]);
    }
    return out;
  }
  function gcTombstones(doc, now, ttl = TOMBSTONE_TTL_MS) {
    const out = { version: DOC_VERSION, lists: {} };
    for (const [listId, node] of Object.entries(doc.lists)) {
      if (node.deletedAt != null && now - node.deletedAt > ttl) continue;
      const copy = clone(node);
      for (const [gameId, deletedAt] of Object.entries(copy.deletedGames)) {
        if (now - deletedAt > ttl) delete copy.deletedGames[gameId];
      }
      out.lists[listId] = copy;
    }
    return out;
  }

  // userscript/src/constants/storage-keys.mjs
  var LISTS_KEY = "psnpp-lists";
  var SCRIPT_STATE_KEY = "psnpp-scriptstate";
  var KEY_PREFIX = "psnppp.";
  var OLD_KEY_PREFIX = "psnpsync.";
  var ENDPOINT_KEY = "psnppp.endpoint";
  var SECRET_KEY = "psnppp.key";
  var BASE_KEY = "psnppp.base";
  var BACKUP_INDEX_KEY = "psnppp.backups";
  var BACKUP_ID_PREFIX = "psnppp.backup.";
  var POSITION_KEY = "psnppp.chipPosition";
  var UNREADABLE_KEY = "psnppp.unreadableLists";
  var LAST_SYNC_KEY = "psnppp.lastSync";
  var HALT_LOG_KEY = "psnppp.haltLogged";
  var STARTUP_LOG_KEY = "psnppp.lastStartupLog";
  var PSNP_PLUS_VERSION_KEY = "psnppp.psnpPlusVersion";
  var UPDATE_STATE_KEY = "psnppp.updateCheck";
  var RETIRED_HISTORY_KEY = "psnppp.history";

  // userscript/src/storage/lists-bridge.mjs
  function readLists(storage) {
    try {
      const raw = storage.getItem(LISTS_KEY);
      if (raw == null) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((l) => l != null && typeof l === "object");
    } catch {
      return [];
    }
  }
  function writeLists(storage, lists) {
    storage.setItem(LISTS_KEY, JSON.stringify(lists));
  }
  function readSyncable(storage) {
    return splitRemote(readLists(storage));
  }
  function writeSyncable(storage, syncedLists) {
    const { remote } = readSyncable(storage);
    const remoteIds = new Set(remote.map((l) => l.id));
    const cleaned = syncedLists.filter((l) => {
      if (isRemoteList(l)) {
        console.warn("[psnppp] writeSyncable: dropping remote list in syncedLists:", l.id);
        return false;
      }
      if (remoteIds.has(l.id)) {
        console.warn("[psnppp] writeSyncable: dropping syncedList with remote id collision:", l.id);
        return false;
      }
      return true;
    });
    writeLists(storage, [...cleaned, ...remote]);
  }
  function watchLists(storage, onChange, { intervalMs = 2e3, target = globalThis } = {}) {
    let last = storage.getItem(LISTS_KEY);
    let inCheck = false;
    const check = () => {
      if (inCheck) return;
      inCheck = true;
      try {
        const current = storage.getItem(LISTS_KEY);
        if (current === last) return;
        last = current;
        try {
          onChange();
        } catch (e) {
          console.error("[psnppp] Sync callback error:", e);
        }
      } finally {
        last = storage.getItem(LISTS_KEY);
        inCheck = false;
      }
    };
    const proto = target.Storage?.prototype;
    const originalSetItem = proto?.setItem;
    let patchedSetItem;
    if (originalSetItem) {
      patchedSetItem = function(key, value) {
        originalSetItem.call(this, key, value);
        if (key === LISTS_KEY) {
          try {
            check();
          } catch (e) {
            console.error("[psnppp] Storage patch error:", e);
          }
        }
      };
      proto.setItem = patchedSetItem;
    }
    const onStorageEvent = (event) => {
      if (event.key === LISTS_KEY) {
        try {
          check();
        } catch (e) {
          console.error("[psnppp] Storage event error:", e);
        }
      }
    };
    target.addEventListener?.("storage", onStorageEvent);
    const timer = setInterval(() => {
      try {
        check();
      } catch (e) {
        console.error("[psnppp] Poll error:", e);
      }
    }, intervalMs);
    return function stop() {
      if (originalSetItem && proto.setItem === patchedSetItem) {
        proto.setItem = originalSetItem;
      }
      target.removeEventListener?.("storage", onStorageEvent);
      clearInterval(timer);
    };
  }

  // userscript/src/sync/cycle-delta.mjs
  var ZERO_DELTA = {
    listsAdded: 0,
    listsRemoved: 0,
    gamesAdded: 0,
    gamesRemoved: 0,
    listsLinked: 0
  };
  var NAMED_GAME_LIMIT = 20;
  var zeroDelta = () => ({ ...ZERO_DELTA, addedGames: [], removedGames: [] });
  function summarizeDelta(before, after, renames) {
    const gameIds = (list) => new Set((list.games ?? []).map((g) => String(g.id)));
    const titlesById = (list) => new Map((list.games ?? []).map((g) => [String(g.id), typeof g.title === "string" ? g.title : ""]));
    const beforeById = new Map(before.map((l) => [renames.get(String(l.id)) ?? String(l.id), l]));
    const afterById = new Map(after.map((l) => [String(l.id), l]));
    const delta = { ...ZERO_DELTA, listsLinked: renames.size, addedGames: [], removedGames: [] };
    const note = (bucket, title, listName) => {
      if (bucket.length >= NAMED_GAME_LIMIT || !title) return;
      bucket.push({ title, list: listName });
    };
    const nameOf = (list) => typeof list.name === "string" && list.name ? list.name : "a list";
    for (const [listId, list] of afterById) {
      const previous = beforeById.get(listId);
      const titles = titlesById(list);
      const listName = nameOf(list);
      if (previous == null) {
        delta.listsAdded += 1;
        delta.gamesAdded += titles.size;
        for (const [, title] of titles) note(delta.addedGames, title, listName);
        continue;
      }
      const had = gameIds(previous);
      const hadTitles = titlesById(previous);
      for (const gameId of titles.keys()) {
        if (had.has(gameId)) continue;
        delta.gamesAdded += 1;
        note(delta.addedGames, titles.get(gameId), listName);
      }
      for (const gameId of had) {
        if (titles.has(gameId)) continue;
        delta.gamesRemoved += 1;
        note(delta.removedGames, hadTitles.get(gameId), listName);
      }
    }
    for (const [listId, list] of beforeById) {
      if (afterById.has(listId)) continue;
      delta.listsRemoved += 1;
      delta.gamesRemoved += gameIds(list).size;
      for (const [, title] of titlesById(list)) note(delta.removedGames, title, nameOf(list));
    }
    return delta;
  }
  function dropLists(doc, ids) {
    if (ids.size === 0) return doc;
    const out = { version: doc.version, lists: {} };
    for (const [listId, node] of Object.entries(doc.lists)) {
      if (!ids.has(listId)) out.lists[listId] = node;
    }
    return out;
  }

  // userscript/src/sync/adopt.mjs
  var clone2 = (value) => JSON.parse(JSON.stringify(value));
  var normalize = (name) => String(name ?? "").trim().toLowerCase();
  function indexByName(doc) {
    const byName = /* @__PURE__ */ new Map();
    for (const [listId, node] of Object.entries(doc.lists)) {
      if (node.deletedAt != null) continue;
      const key = normalize(node.meta?.name);
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(listId);
    }
    return byName;
  }
  function planAdoptions(localDoc, remoteDoc) {
    const remoteByName = indexByName(remoteDoc);
    const localByName = indexByName(localDoc);
    const adoptions = [];
    for (const [key, localIds] of localByName) {
      const remoteIds = remoteByName.get(key);
      if (localIds.length !== 1 || remoteIds == null || remoteIds.length !== 1) continue;
      const localId = localIds[0];
      const remoteId = remoteIds[0];
      if (localId === remoteId) continue;
      if (localDoc.lists[remoteId] != null) continue;
      if (remoteDoc.lists[localId] != null) continue;
      adoptions.push({ localId, remoteId, name: localDoc.lists[localId].meta.name });
    }
    return adoptions;
  }
  function applyAdoptions(localDoc, adoptions) {
    if (adoptions.length === 0) return localDoc;
    const rename = new Map(adoptions.map((a) => [a.localId, a.remoteId]));
    for (const { remoteId } of adoptions) {
      if (localDoc.lists[remoteId] != null && !rename.has(remoteId)) {
        throw new Error(`Collision: remoteId "${remoteId}" already exists in local and is not being renamed`);
      }
    }
    const out = { version: localDoc.version, lists: {} };
    for (const [listId, node] of Object.entries(localDoc.lists)) {
      const newId = rename.get(listId) ?? listId;
      out.lists[newId] = clone2(node);
    }
    return out;
  }
  var ACTIVE_LIST_FIELD = "lastActiveGameList";
  function repointActiveList(storage, adoptions) {
    if (!Array.isArray(adoptions) || adoptions.length === 0) return false;
    try {
      const raw = storage.getItem(SCRIPT_STATE_KEY);
      if (raw == null) return false;
      const state = JSON.parse(raw);
      if (state == null || typeof state !== "object" || Array.isArray(state)) return false;
      const current = state[ACTIVE_LIST_FIELD];
      if (typeof current !== "string" || current === "") return false;
      const renamed = adoptions.find((a) => a.localId === current);
      if (renamed == null) return false;
      state[ACTIVE_LIST_FIELD] = renamed.remoteId;
      storage.setItem(SCRIPT_STATE_KEY, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }
  function reconcileActiveList(storage, idsBefore, idsAfter) {
    try {
      const before = new Set(idsBefore ?? []);
      const after = new Set(idsAfter ?? []);
      const raw = storage.getItem(SCRIPT_STATE_KEY);
      if (raw == null) return null;
      const state = JSON.parse(raw);
      if (state == null || typeof state !== "object" || Array.isArray(state)) return null;
      const current = state[ACTIVE_LIST_FIELD];
      if (typeof current !== "string" || current === "") return null;
      if (after.has(current)) return null;
      if (!before.has(current)) return null;
      const survivor = (idsAfter ?? [])[0] ?? null;
      if (survivor == null) return null;
      state[ACTIVE_LIST_FIELD] = survivor;
      storage.setItem(SCRIPT_STATE_KEY, JSON.stringify(state));
      return { from: current, to: survivor };
    } catch {
      return null;
    }
  }

  // userscript/src/sync/sync-cycle.mjs
  var DEFAULT_MAX_ATTEMPTS = 3;
  function fingerprint(lists) {
    return JSON.stringify([...lists].sort((a, b) => String(a.id).localeCompare(String(b.id))));
  }
  function stableStringify2(value) {
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return "[" + value.map((v) => v === void 0 ? "null" : stableStringify2(v)).join(",") + "]";
    }
    const entries = Object.keys(value).filter((key) => value[key] !== void 0).sort().map((key) => `"${key}":${stableStringify2(value[key])}`);
    return "{" + entries.join(",") + "}";
  }
  function sameDoc(left, right) {
    return stableStringify2(left) === stableStringify2(right);
  }
  function readSnapshot(storage) {
    const raw = storage.getItem(LISTS_KEY);
    const { syncable, remote } = readSyncable(storage);
    return { raw, syncable, remote, corrupt: looksCorrupt(raw, syncable, remote) };
  }
  function looksCorrupt(raw, syncable, remote) {
    if (raw == null) return false;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return true;
    }
    if (!Array.isArray(parsed)) return true;
    if (parsed.length !== syncable.length + remote.length) return true;
    return syncable.some((l) => l.id == null) || remote.some((l) => l.id == null);
  }
  async function runSyncCycle({
    storage,
    client,
    loadBase: loadBase2,
    saveBase: saveBase2,
    saveBackup: saveBackup2,
    confirmAdoptions: confirmAdoptions2,
    now = Date.now(),
    maxAttempts = DEFAULT_MAX_ATTEMPTS
  }) {
    const base = await loadBase2() ?? emptyDoc();
    let remote = await client.getState();
    const adoptions = planAdoptions(toDoc(readSyncable(storage).syncable), remote.doc);
    const adopt = adoptions.length > 0 && await confirmAdoptions2(adoptions);
    const renames = new Map(adopt ? adoptions.map((a) => [String(a.localId), String(a.remoteId)]) : []);
    let pushed = false;
    let activeListRepair = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const snapshot = readSnapshot(storage);
      if (snapshot.raw == null && Object.values(base.lists).some((n) => n.deletedAt == null)) {
        return { status: "corrupt", reason: "missing", revision: remote.revision, changed: false, delta: zeroDelta() };
      }
      if (snapshot.corrupt) {
        return {
          status: "corrupt",
          reason: "unreadable",
          revision: remote.revision,
          changed: false,
          delta: zeroDelta()
        };
      }
      const frozenIds = new Set(snapshot.remote.map((l) => l.id));
      const workingBase = dropLists(base, frozenIds);
      const rawLocalDoc = toDoc(snapshot.syncable);
      const localDoc = adopt ? applyAdoptions(rawLocalDoc, adoptions) : rawLocalDoc;
      const stamped = stampChanges(workingBase, localDoc, now);
      const merged = gcTombstones(mergeDoc(workingBase, stamped, remote.doc, now), now);
      const mergedLists = fromDoc(dropLists(merged, frozenIds));
      const currentLists = snapshot.syncable;
      const changed = fingerprint(fromDoc(toDoc(currentLists))) !== fingerprint(mergedLists);
      const delta = changed ? summarizeDelta(currentLists, mergedLists, renames) : zeroDelta();
      const localDelta = summarizeDelta(fromDoc(workingBase), currentLists, /* @__PURE__ */ new Map());
      let settledRevision = remote.revision;
      if (!sameDoc(merged, remote.doc)) {
        const result = await client.putState(remote.revision, merged);
        if (!result.ok) {
          remote = { revision: result.revision, doc: result.doc };
          continue;
        }
        settledRevision = result.revision;
        pushed = true;
        remote = { revision: settledRevision, doc: merged };
      }
      if (storage.getItem(LISTS_KEY) !== snapshot.raw) {
        if (pushed && attempt < maxAttempts) continue;
        return { status: "synced", revision: settledRevision, changed: false, delta: zeroDelta() };
      }
      const deletedLocally = localDelta.gamesRemoved > 0 || localDelta.listsRemoved > 0;
      if (changed) {
        const removesLocalContent = delta.gamesRemoved > 0 || delta.listsRemoved > 0;
        await saveBackup2(deletedLocally ? fromDoc(workingBase) : currentLists, now, {
          force: removesLocalContent || deletedLocally
        });
        if (storage.getItem(LISTS_KEY) !== snapshot.raw) {
          if (pushed && attempt < maxAttempts) continue;
          return { status: "synced", revision: settledRevision, changed: false, delta: zeroDelta() };
        }
        const idsBefore = currentLists.map((l) => String(l.id));
        writeSyncable(storage, mergedLists);
        if (adopt) repointActiveList(storage, adoptions);
        activeListRepair = reconcileActiveList(
          storage,
          idsBefore,
          mergedLists.map((l) => String(l.id))
        );
      }
      await saveBase2(dropLists(merged, frozenIds));
      return { status: "synced", revision: settledRevision, changed, delta, localDelta, activeListRepair };
    }
    return { status: "conflict", revision: remote.revision, changed: false, delta: zeroDelta() };
  }

  // userscript/src/storage/backup.mjs
  var MAX_BACKUPS = 3;
  function trim(index) {
    const keep = [];
    const dropped = [];
    if (!Array.isArray(index)) return { keep, dropped };
    for (const [position, entry] of index.entries()) {
      if (position < MAX_BACKUPS || entry?.protected) keep.push(entry);
      else dropped.push(entry);
    }
    return { keep, dropped };
  }
  async function saveBackup(lists, now = Date.now(), { protect = null } = {}) {
    const index = await GM.getValue(BACKUP_INDEX_KEY, []);
    const id = `${BACKUP_ID_PREFIX}${now}`;
    await GM.setValue(id, JSON.stringify(lists));
    const next = [{ id, at: now, listCount: lists.length }, ...index].map((entry) => {
      const { protected: _cleared, ...rest } = entry;
      return entry.id === protect ? { ...rest, protected: true } : rest;
    });
    const { keep, dropped } = trim(next);
    await GM.setValue(BACKUP_INDEX_KEY, keep);
    for (const entry of dropped) {
      try {
        await GM.deleteValue(entry.id);
      } catch (error) {
        console.error("[psnppp] could not delete an evicted backup:", error);
      }
    }
    return id;
  }
  async function listBackups() {
    return trim(await GM.getValue(BACKUP_INDEX_KEY, [])).keep;
  }
  var easternDayFormat;
  function easternDay(at) {
    if (!Number.isFinite(at)) return null;
    try {
      easternDayFormat ??= new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      });
      return easternDayFormat.format(at);
    } catch (error) {
      console.error("[psnppp] could not read the Eastern date:", error);
      return null;
    }
  }
  async function saveDailyBackup(lists, now = Date.now(), { force = false } = {}) {
    if (force) return saveBackup(lists, now);
    const index = await GM.getValue(BACKUP_INDEX_KEY, []);
    const newest = Array.isArray(index) ? index[0] : null;
    const today = easternDay(now);
    const last = newest == null ? null : easternDay(newest.at);
    if (today != null && last === today) return null;
    return saveBackup(lists, now);
  }
  async function restoreBackup(id) {
    const raw = await GM.getValue(id, null);
    if (raw == null) throw new Error(`No such backup: ${id}`);
    try {
      return JSON.parse(raw);
    } catch (error) {
      throw new Error(`Backup ${id} is corrupt: ${error.message}`, { cause: error });
    }
  }

  // userscript/src/storage/config.mjs
  var DEFAULT_ENDPOINT = "https://trippixn.com/api/psnppp";
  async function loadConfig() {
    const endpoint = await GM.getValue(ENDPOINT_KEY, DEFAULT_ENDPOINT);
    const key = await GM.getValue(SECRET_KEY, "");
    return { endpoint, key };
  }
  async function saveConfig({ endpoint, key }) {
    await GM.setValue(ENDPOINT_KEY, endpoint);
    await GM.setValue(SECRET_KEY, key);
  }
  function isAllowedEndpoint(endpoint) {
    let parsed;
    try {
      parsed = new URL(String(endpoint));
    } catch {
      return false;
    }
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol !== "http:") return false;
    return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  }
  var INSECURE_ENDPOINT_MESSAGE = "That endpoint was not saved. The sync key is sent as a request header, so the endpoint must be https:// (http:// is allowed only for localhost or 127.0.0.1).";
  function describeStoredKey(key) {
    return key ? "One is already stored. Leave this blank to keep it." : "None stored yet.";
  }
  async function applyConfig(submitted) {
    const endpoint = String(submitted?.endpoint ?? "").trim();
    const rawKey = submitted?.key;
    if (!isAllowedEndpoint(endpoint)) {
      return { ok: false, message: INSECURE_ENDPOINT_MESSAGE };
    }
    const current = await loadConfig();
    const typedKey = String(rawKey ?? "").trim();
    const config = { endpoint, key: typedKey === "" ? current.key : typedKey };
    await saveConfig(config);
    return { ok: true, config };
  }

  // userscript/src/ui/chip-text.mjs
  var countOf = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  function describeDelta(delta) {
    if (delta == null) return "lists updated";
    const parts = [];
    if (delta.gamesAdded > 0) parts.push(`+${countOf(delta.gamesAdded, "game")}`);
    if (delta.gamesRemoved > 0) parts.push(`-${countOf(delta.gamesRemoved, "game")}`);
    if (delta.listsAdded > 0) parts.push(`+${countOf(delta.listsAdded, "list")}`);
    if (delta.listsRemoved > 0) parts.push(`-${countOf(delta.listsRemoved, "list")}`);
    if (delta.listsLinked > 0) parts.push(`${countOf(delta.listsLinked, "list")} linked`);
    return parts.length > 0 ? parts.join(", ") : "lists updated";
  }
  function describeSyncResult(result) {
    if (result.status === "synced") {
      return result.changed ? {
        state: "reload",
        detail: `Revision ${result.revision} \u2014 ${describeDelta(result.delta)} \u2014 reload the page to see your updated lists`
      } : { state: "synced", detail: `Revision ${result.revision}` };
    }
    if (result.status === "corrupt" && result.reason === "missing") {
      return {
        state: "halted",
        detail: "This device has no saved lists any more (cleared?) \u2014 nothing was synced. Right-click, open Backups and restore the Server copy."
      };
    }
    if (result.status === "corrupt") {
      return {
        state: "halted",
        detail: "Your PSNP+ list data looks unreadable \u2014 nothing was synced. Right-click to restore a backup."
      };
    }
    return { state: "conflict", detail: "Could not settle \u2014 try again" };
  }
  function createIndicatorPainter(setState) {
    let awaitingReload = false;
    let reloadDetail = "";
    let updateAvailable = false;
    let updateDetail = "";
    let saveFailed = false;
    let storageDetail = "";
    return (state, detail = "") => {
      if (state === "reload") {
        awaitingReload = true;
        reloadDetail = detail;
      }
      if (state === "update") {
        updateAvailable = true;
        updateDetail = detail;
      }
      if (state === "storage") {
        saveFailed = true;
        storageDetail = detail;
      }
      if (saveFailed && state !== "storage") {
        setState("storage", storageDetail);
        return;
      }
      if (awaitingReload && (state === "synced" || state === "syncing" || state === "update")) {
        setState("reload", reloadDetail);
        return;
      }
      if (updateAvailable && (state === "synced" || state === "syncing")) {
        setState("update", updateDetail);
        return;
      }
      setState(state, detail);
    };
  }
  var INSECURE_ENDPOINT_WARNING = "WARNING: this endpoint is not https, so your sync key is sent unencrypted. Right-click the chip and change it on the Sync tab.";
  function decorateDetail(detail, endpoint) {
    const lines = [];
    if (!isAllowedEndpoint(endpoint)) lines.push(INSECURE_ENDPOINT_WARNING);
    if (detail) lines.push(detail);
    return lines.join("\n");
  }
  function deltaIsEmpty(d) {
    if (d == null) return true;
    return !(d.gamesAdded || d.gamesRemoved || d.listsAdded || d.listsRemoved || d.listsLinked);
  }

  // userscript/src/logging/sync-log.mjs
  var STARTUP_LOG_INTERVAL_MS = 6 * 60 * 60 * 1e3;
  var gameRows = (named) => (named ?? []).map((g) => ["Game", `${g.title} (${g.list})`]);
  function shouldLogCycle(result) {
    if (result == null || result.status !== "synced") return false;
    return result.changed === true || !deltaIsEmpty(result.localDelta);
  }
  function logCycle(log, result) {
    const local = result.localDelta ?? {};
    const received = result.delta ?? {};
    log(
      "Sync Completed",
      [
        ["Revision", result.revision],
        ["You changed", deltaIsEmpty(local) ? "nothing" : describeDelta(local)],
        ["Received", deltaIsEmpty(received) ? "nothing" : describeDelta(received)]
      ],
      "\u{1F504}"
    );
    if (local.gamesAdded > 0) {
      log("Games Added", [["Count", local.gamesAdded], ...gameRows(local.addedGames)], "\u2795");
    }
    if (local.gamesRemoved > 0) {
      log("Games Removed", [["Count", local.gamesRemoved], ...gameRows(local.removedGames)], "\u2796");
    }
    if (local.listsAdded > 0 || local.listsRemoved > 0) {
      log(
        "Lists Changed",
        [
          ["Added", local.listsAdded ?? 0],
          ["Removed", local.listsRemoved ?? 0]
        ],
        "\u{1F4CB}"
      );
    }
    if (result.activeListRepair) {
      log(
        "Active List Repaired",
        [
          ["Reason", "our write removed the list PSNP+ had bookmarked"],
          ["Was", result.activeListRepair.from],
          ["Now", result.activeListRepair.to]
        ],
        "\u26A0\uFE0F"
      );
    }
    if (!deltaIsEmpty(received)) {
      log(
        "Received From Another Device",
        [
          ["Summary", describeDelta(received)],
          ...gameRows(received.addedGames),
          ...gameRows(received.removedGames).map(([, v]) => ["Removed", v])
        ],
        "\u{1F4E5}"
      );
    }
  }
  function countGames(lists) {
    return (lists ?? []).reduce((n, list) => n + (Array.isArray(list?.games) ? list.games.length : 0), 0);
  }
  function restoreLogRows(id, restored) {
    const at = Number(String(id).split(".").pop());
    const taken = Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : "unknown";
    return [
      ["Backup", id],
      ["Taken", taken],
      ["Lists", Array.isArray(restored) ? restored.length : 0],
      ["Games", countGames(restored)]
    ];
  }
  function outcomeFault(result) {
    if (result?.status === "conflict") return "conflict";
    if (result?.status === "corrupt") return `corrupt:${result.reason === "missing" ? "missing" : "unreadable"}`;
    return null;
  }
  function logOutcome(log, result) {
    if (result?.status === "conflict") {
      log(
        "Sync Conflicted",
        [
          ["Revision", result.revision],
          ["Attempts", DEFAULT_MAX_ATTEMPTS],
          ["Reason", "another device kept writing while this one merged"]
        ],
        "\u26A0\uFE0F"
      );
      return;
    }
    if (result?.status === "corrupt" && result.reason === "missing") {
      log(
        "Sync Halted (Lists Gone)",
        [
          ["Revision", result.revision],
          [
            "Reason",
            "this device has no saved lists, but it had lists at its last sync (PSNP+ Clear, or site data wiped)"
          ],
          ["Next", "right-click the chip, Backups, restore the Server copy"]
        ],
        "\u274C"
      );
      return;
    }
    if (result?.status === "corrupt") {
      log(
        "Sync Halted (Unreadable Lists)",
        [
          ["Revision", result.revision],
          ["Reason", "the saved lists did not parse"],
          ["Next", "right-click the chip and restore a backup"]
        ],
        "\u274C"
      );
    }
  }
  async function claimDailyLog(fault, now, { getValue, setValue }) {
    const stamp2 = `${fault}@${easternDay(now)}`;
    try {
      if (await getValue(HALT_LOG_KEY, null) === stamp2) return false;
      await setValue(HALT_LOG_KEY, stamp2);
    } catch (error) {
      console.error("[psnppp] could not read the halt log latch:", error);
    }
    return true;
  }
  function withBackupLog(save, log) {
    return async (lists, now, options = {}) => {
      const id = await save(lists, now, options);
      if (id != null) {
        log(
          "Backup Taken",
          [
            ["Reason", options.force ? "the merge removes something on this device" : "first merge of the day"],
            ["Lists", Array.isArray(lists) ? lists.length : 0],
            ["Games", countGames(lists)]
          ],
          "\u{1F4BE}"
        );
      }
      return id;
    };
  }
  async function shouldLogStartup() {
    try {
      const last = Number(await GM.getValue(STARTUP_LOG_KEY, 0)) || 0;
      if (Date.now() - last < STARTUP_LOG_INTERVAL_MS) return false;
      await GM.setValue(STARTUP_LOG_KEY, Date.now());
      return true;
    } catch {
      return false;
    }
  }

  // userscript/src/storage/base.mjs
  var loadBase = async () => {
    const raw = await GM.getValue(BASE_KEY, null);
    if (raw == null) return emptyDoc();
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return emptyDoc();
    }
    if (parsed == null || typeof parsed.lists !== "object" || parsed.lists === null || Array.isArray(parsed.lists)) {
      return emptyDoc();
    }
    return parsed;
  };
  var saveBase = async (doc) => GM.setValue(BASE_KEY, JSON.stringify(doc));

  // userscript/src/storage/migrate.mjs
  var OLD_DEFAULT_ENDPOINT = "https://trippixn.com/api/psnp-sync";
  var COPIED_SUFFIXES = ["endpoint", "key", "base"];
  var OLD_BACKUP_PREFIX = `${OLD_KEY_PREFIX}backup.`;
  var NEW_BACKUP_PREFIX = BACKUP_ID_PREFIX;
  var OLD_INDEX_KEY = `${OLD_KEY_PREFIX}backups`;
  var NEW_INDEX_KEY = BACKUP_INDEX_KEY;
  var NEW_ENDPOINT_KEY = ENDPOINT_KEY;
  var read = async (key) => GM.getValue(key, null);
  async function moveKey(oldKey, newKey) {
    const oldValue = await read(oldKey);
    if (oldValue == null) return false;
    if (await read(newKey) == null) await GM.setValue(newKey, oldValue);
    await GM.deleteValue(oldKey);
    return true;
  }
  async function migrateBackups() {
    const oldIndex = await read(OLD_INDEX_KEY);
    if (!Array.isArray(oldIndex)) return 0;
    if (await read(NEW_INDEX_KEY) != null) return 0;
    const newIndex = [];
    const oldBlobKeys = [];
    let moved = 0;
    for (const entry of oldIndex) {
      if (entry == null || typeof entry.id !== "string" || !entry.id.startsWith(OLD_BACKUP_PREFIX)) {
        newIndex.push(entry);
        continue;
      }
      const newId = NEW_BACKUP_PREFIX + entry.id.slice(OLD_BACKUP_PREFIX.length);
      const blob = await read(entry.id);
      if (blob != null) {
        await GM.setValue(newId, blob);
        oldBlobKeys.push(entry.id);
        moved += 1;
      }
      newIndex.push({ ...entry, id: newId });
    }
    await GM.setValue(NEW_INDEX_KEY, newIndex);
    for (const key of oldBlobKeys) await GM.deleteValue(key);
    await GM.deleteValue(OLD_INDEX_KEY);
    return moved;
  }
  async function rewriteDefaultEndpoint() {
    const current = await read(NEW_ENDPOINT_KEY);
    if (current == null) return false;
    if (current !== OLD_DEFAULT_ENDPOINT && current !== `${OLD_DEFAULT_ENDPOINT}/`) return false;
    await GM.setValue(NEW_ENDPOINT_KEY, DEFAULT_ENDPOINT);
    return true;
  }
  async function migrateGmStorage() {
    let keys = 0;
    for (const suffix of COPIED_SUFFIXES) {
      if (await moveKey(OLD_KEY_PREFIX + suffix, KEY_PREFIX + suffix)) keys += 1;
    }
    const blobs = await migrateBackups();
    const endpointRewritten = await rewriteDefaultEndpoint();
    const reaped = await reapRetiredKeys();
    return { keys, blobs, endpointRewritten, reaped };
  }
  var RETIRED_KEYS = [
    // The panel's Log tab, removed 2026-08-10. Sync activity goes to the Discord
    // webhook now (treelog.mjs), and keeping a second copy on the device was the
    // duplication this removed.
    RETIRED_HISTORY_KEY
  ];
  async function reapRetiredKeys() {
    let reaped = 0;
    for (const key of RETIRED_KEYS) {
      try {
        if (await GM.getValue(key, null) == null) continue;
        await GM.deleteValue(key);
        reaped += 1;
      } catch (error) {
        console.error(`[psnppp] could not reap the retired key ${key}:`, error);
      }
    }
    return reaped;
  }

  // userscript/src/storage/storage-guard.mjs
  var guarded = /* @__PURE__ */ new WeakMap();
  var approximateBytes = (value) => {
    try {
      return String(value ?? "").length;
    } catch {
      return 0;
    }
  };
  function isQuotaError(error) {
    if (error == null) return false;
    const name = typeof error.name === "string" ? error.name : "";
    const code = error.code;
    return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22 || code === 1014;
  }
  function describeStorageFailure({ key, error, bytes }) {
    const where = key ? `"${key}"` : "a value";
    return isQuotaError(error) ? `Browser storage is full \u2014 could not save ${where} (${bytes} bytes). Clearing site data for psnprofiles.com will free it.` : `Could not save ${where} to browser storage: ${error?.message ?? "unknown error"}.`;
  }
  function installStorageGuard(storage, { onFailure = () => {
  } } = {}) {
    if (storage == null) return () => {
    };
    const already = guarded.get(storage);
    if (already) return already;
    const original = {
      setItem: storage.setItem,
      removeItem: storage.removeItem
    };
    const report = (key, error, bytes) => {
      try {
        onFailure({ key, error, bytes });
      } catch (reportError) {
        console.error("[psnppp] the storage reporter itself failed:", reportError);
      }
    };
    const guard = (name, computeBytes) => function guardedWrite(key, value) {
      try {
        return original[name].call(storage, key, value);
      } catch (error) {
        report(key, error, computeBytes(value));
        throw error;
      }
    };
    const wrappedSet = guard("setItem", approximateBytes);
    const wrappedRemove = guard("removeItem", () => 0);
    storage.setItem = wrappedSet;
    storage.removeItem = wrappedRemove;
    const uninstall = () => {
      if (storage.setItem === wrappedSet) storage.setItem = original.setItem;
      if (storage.removeItem === wrappedRemove) storage.removeItem = original.removeItem;
      guarded.delete(storage);
    };
    guarded.set(storage, uninstall);
    return uninstall;
  }

  // userscript/src/sync/compat.mjs
  var isIdentity = (value) => typeof value === "string" || typeof value === "number";
  var isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  function readRaw(storage, key) {
    try {
      const raw = storage?.getItem?.(key);
      return typeof raw === "string" ? raw : null;
    } catch {
      return null;
    }
  }
  function readPsnpPlusVersion(storage) {
    const raw = readRaw(storage, SCRIPT_STATE_KEY);
    if (raw == null) return null;
    try {
      const state = JSON.parse(raw);
      if (!isPlainObject(state)) return null;
      const version = state.version;
      return typeof version === "string" && version !== "" ? version : null;
    } catch {
      return null;
    }
  }
  var REASONS = {
    "list-id": "a list whose id is no longer a plain value",
    "list-url": "a list whose feed url is no longer plain text",
    "games-not-array": "a list whose games are no longer stored as a list",
    "game-not-object": "a game entry that is no longer a record",
    "game-id": "a game with no usable id",
    "game-updated-at": "a game carrying a new updatedAt field, which PSNP++ uses for its own bookkeeping",
    "list-name": "lists that no longer carry a name"
  };
  var compatible = (version) => ({ ok: true, code: null, reason: null, version });
  var incompatible = (code, version) => ({ ok: false, code, reason: REASONS[code], version });
  var DEFER = Symbol("defer");
  var REMOTE = Symbol("remote");
  function checkList(list) {
    if (list.id == null) return DEFER;
    const url = list.url;
    if (url != null && typeof url !== "string") return "list-url";
    if (isRemoteList(list)) return REMOTE;
    if (!isIdentity(list.id)) return "list-id";
    const games = list.games;
    if (games == null) return null;
    if (!Array.isArray(games)) return "games-not-array";
    for (const game of games) {
      if (!isPlainObject(game)) return "game-not-object";
      if (!isIdentity(game.id)) return "game-id";
      if (Object.hasOwn(game, "updatedAt")) return "game-updated-at";
    }
    return null;
  }
  function checkPsnpPlusCompat(storage) {
    const version = readPsnpPlusVersion(storage);
    try {
      const raw = readRaw(storage, LISTS_KEY);
      if (raw == null) return compatible(version);
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return compatible(version);
      }
      if (!Array.isArray(parsed)) return compatible(version);
      const lists = parsed.filter(isPlainObject);
      let syncable = 0;
      let named = 0;
      for (const list of lists) {
        const verdict = checkList(list);
        if (verdict === DEFER || verdict === REMOTE) continue;
        if (verdict !== null) return incompatible(verdict, version);
        syncable += 1;
        if (Object.hasOwn(list, "name")) named += 1;
      }
      if (syncable > 0 && named === 0) return incompatible("list-name", version);
      return compatible(version);
    } catch (error) {
      console.error("[psnppp] compatibility check failed:", error);
      return compatible(version);
    }
  }
  function describeIncompatibility(result) {
    const version = typeof result?.version === "string" && result.version !== "" ? ` v${result.version}` : "";
    const reason = typeof result?.reason === "string" && result.reason !== "" ? ` \u2014 ${result.reason}` : "";
    return `PSNP+${version} has changed how it saves your lists${reason}. PSNP++ has paused syncing: nothing was uploaded and nothing on this device was changed, so your lists are untouched. Syncing resumes once PSNP++ understands the new format.`;
  }
  async function recordPsnpPlusVersion(version) {
    if (typeof version !== "string" || version === "") return;
    try {
      const seen = await GM.getValue(PSNP_PLUS_VERSION_KEY, null);
      if (seen === version) return;
      await GM.setValue(PSNP_PLUS_VERSION_KEY, version);
      if (seen != null) {
        console.info(`[psnppp] PSNP+ changed version: ${seen} -> ${version}`);
      }
    } catch (error) {
      console.error("[psnppp] could not record the PSNP+ version:", error);
    }
  }

  // userscript/src/ui/icon-data.mjs
  var ICON_DATA = Object.freeze({
    "backups-tab": "data:image/png;base64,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",
    "conflict": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEXHfwAAAAD7xhP4uAf81ijtqQKnaAD/fwC2dAD85kvLhwGSWQD//wD99ZCdYQHYlAGDTQCRWAB/fwD+8nD4zSZ+AAD94jGQVQCpVQD90Rv87WnjmwHBdwBqOwB5RgC0aQBRJgB/PwC6cwAwFQWBTACBTAD++6qJVAD/vwBVVQBmNQD/AAC6ewF4RgDCfQC3dQD/qgBmNwB5RwDTlADZlQC/fwBcOgBrPADIhABXNgh0RAAzAAzBfgDLgwCJPQXRlABOKQlnNgD+/seUWgH9/+FWKwBVABz774nZownfogjPhwDVkAD42kLSiADMiABCFgCDTgCCTwBDHgDosQexawDgogD/8VzjpAStbQC/PwB4Rg5zFwCqqgB2QAC7dADCdQB5C6iyAAAAYHRSTlNgAP7+/v79Avj+/PgB/fz809AC/fkD/jgG/v79NiuvMSoENg6y8/23BANNAdbR/00DjZWx0QQlq1Ie+Q/NeRlPFHP+SPlNCf2c/IKI/6zfFz5QItNFtvvZpgQkCwNuclmqmnkRAAACeElEQVR42u2V13LiQBBF1ZOYICGEJILAgMGAbZzDOq/T5pxz+P+/2BlJBiTww75tbfmqeOm5p7ura6ax4C9l3QH/HlDYKs86csFpoJD+MrJzwSlgBO3zdp6woXlem1/BhsMgQmewnPU/eSFwcyrNFNDbEw989Hu6xjI8rwx8dDoPKMORRJHw8QfYn/gt4gjSWMu2ZBeM9gtHLhJE+LQKadNbsBkMogqha71CLTbZBvgxhqUGiBCf70M8yBpUsfO4QjQwNUhrBGG72223u+23EmugLsTeiW2bHr+/dxztJw123ew2tbr3TYXNgKBYGCNzXBeVl3o6of3oo+8QI4pRKnwI1jdXXF0NBo7vRyISdQ0gQp7Bsg27IvHrLn3fiVV/dWFdS+xEUSSEMNmTRAT9AjgjfmxHKAgSMAgov2dVJa6QG91UrtPqJvpEUIAywi5f0ABN3fXJAUZfdis5twmnwEwcY+qdzgbnAskB5euei7D5MjLAmw2aRCd2jLnabvGnObfOk1bIx7FkffjJOJ0QNFFDT2lBuixWsaiKFJtPKrUK0NJEYtYnqmjEZPGd1fN4AjDVL5pM2GXavwhQ4tykxlT1lUo9Q301Xu8Ml7RarYNjbvyUsW3tD6GnNGH6YMfrpUSti8ybLknTJ2M78f1egY5iUhMuX8+8h1Fy1Wt2z5Oxfyl9X4vwUHFNuBve+HaPMhU8l1LOSid2CClxyZikDenNfdMaaDR4UXVgvIe+wqWejCuH85cAeFKPqqObH2sRDhhnG0OozQFWYLWkvNVpv3mSLaX6C5Oiud3aAQjzq6/TuXW3ltPfzKos37q9wznrOgzv/rL+B+APsbI55RuQB+cAAAAASUVORK5CYII=",
    "daily-backup": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEVpKAjgmwe2mWGvZAqjYgHUoR/Xs16mZwLbkwP44pfupwCqqgCASAB/RQDKspymkD15QgBxPwD84Bx/SADRxF9mLAD/f3/2twL8xwcAAAD91BXx6eaUVAHsqgKrZAD7+fXalAKHSgC/fwDPiALFegFeLgD94yynZQD82iabXACjXgDuuizs4ty4dAL9fgB/fwDimgD86Ej0xzD//wD+9W6ug1l8PAD+949tNgV8RQDXigb/qgD+8lD8+9HxxEnkkwD53ULo3dX/AACWYQv962WqVQD0yWr9+7KgXgHKeQvXlAbJgwDGoHjyuQzPiAbylAD502bHpYS8gwnz2IXspgCFSwHSegRfMgKMTgCycAGmek+6eAP1vA+Zgjvt063akwE8s0URAAAAYHRSTlMNZv8WZvP/mKH/GQPGXP//v2H/HP//Av7+AP7//v3+/v3yBP7+IP5y/XL+///+AgP9/v0B/f8H/v/tLgP//f8x/v8B//4D//1zKxPQ/8xXE//////FpxP/Sk3/sLD//4oeeB1wAAADcklEQVR42o2Wh3biOBSGDaRM2TpbVLBsOdI4joMphoSQ0NLbZpLN9Nkp7/8WeyXLRcDs2Z9zsHz1f1dXQrZwSKkTQmaze3016hDybPaOVOWUzT65+Zym+MkNtHL/4ecU39WO+icrgcbdwJ8M6JstA3T679BgcjnG34oUVeCIvMKTyaAXolfQVtoi3yJ/0uvRbkMVZwP99n37Cb4chyFlm+2bttKzPyHSCyPMP7YbfQs40rf/IMgf0u5mMeqtilAs1lTKoxJoE3I/mx0CEEYRANeHma5vMUQA2L6+bmtbBpyT2l0UYSTZGLqp8BhCGIGYROOQAqAib2qacBRYS4e+fznkfAx+KpKzwVDrTKAeRLBcHwwHIdKEQ56TGjrzJ8OznuCQTgFRNO+B5lHC1AA4eQzn8x5lavkc0nfW8WAYvgAn193Sw7k8FupLghHGFN02+ifOOWl0cahTPwrVi5ISOOVURTQAcxIfyXNni6x1EdUSLlfR4LEAEjVbJgKerYHYJltVAB+4Ukr3feHH7CCWMglG2l8A2wbAdP1AaYOiguDv/4DI79QGuAJUN53Xv9RfR6Uf0/TnL/WnEVoBZGOEYYhtRbCX0EJJnGGa5aMmb6GCAwZ35Q7pKMBzA5BrVLYWFcQ7ZF8BSeCeuqen33EFxXXkXmUA59E4++mqRWSVVMRkXhJnVG3rZTsA6dMHM2WYsywmrYBoeaYYTX3ff43MSFyulcCKhTF+TRigLCla6U/B3Wz6/gUqgH0DrPTvaj8QX9n3ALzK3zze6y4DODenKSr82t5sffLY0hxyO3rw/Smy/Xv6MbGBPD+6UKtygSx/zNkikO9n7YdV2WBWfuPXQL5bTf1mVfyvFb8wfrYMFHX4K/yrAMz/alqq+quAYGZjMs8iWvWKvzoHDWShKnG8Z/sLYEcBZljubZT1BIItAR0bUMTfzVaz1YL8gZ0fofyZvqoA8JQootUCv2T/BzDE8VI9lc13JbqoAgBR/+lTILuLfiySDNiRglGb8GLwLwBRKjVwTj54UiB1VhVbljHltt4GtPcgEu8DAITsu4mUfGM6naZpugtChsi0m2ldJon7G3EcOBLXvCXF+SeuRjfhkIMROs5b13bH8KZTX7GSvo89CL11OvnB/uMPgaXRKBhZt6Bffi0Pdvivsu+8/G/l/zH+Bf6ZG/6HnXVhAAAAAElFTkSuQmCC",
    "empty": "data:image/png;base64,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",
    "games": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEWkYASjYABqGQCjYgCmZADrnw3ooQLVcADrw1WsOQB+RAF5RAAfHwD////HfgHEfAD66MTXsUC/iCX/4Bz//1XnnwEAAAD3uAP8xwv81BjrqAKtZwCWVgD82if85DLPiAP86Ee6cwHalQHDeAH//wD99HZ6PQCvVwHjmgD/qgD/AAB/fwCLSQD/fwD+9479+7H8/Mr8/u9yPAB4OwB6QgDyxypVVQD88FLtpQekXQG/fwB7QwD3xhOuaQHShwJwPAD62Wz22ouFSwCHTQCZWAfmmgHonQHz01GTUgCqqgDSiwCyawDhmQTSlix4VQB+RQDztg3zsgb2vgvbkwDQiQrGgwTLhAPNiAHPhQDvzWT35I9SLADppwrrpQA5AAB0KwDSl73+AAAAYHRSTlMdYQ+i1RKhDP8E6jcIAbhx/////wPOAP7+/v79/P7+/P78/vwB/gcG/QMBAvoC/v79/VT/Uv8D/lD/BG3VLRhp//+MrBExUP8sA6+ti/8HjZGv2NklTWuOzf//EXHQBAtoFLu6AAADpElEQVR42t1WV5vbOAzk2t7U64WkQEkUVSzZlnvNenvPZlMvvf7/f3GAii3vJffdvWZebIEYYIagKTP+P8G+M0IYtloPwxsJ3dZ2q/tVQvePklZZbv2Yx1r/JGDo9tlicb6Py2Wsjd/OFh/PX/J1kK3yt5/tOo4jxfMzbNJuYzIqWeSxT+ecdzcILb6Q0WA47EeeJa7LDqfPnN5wgDFH3tovGKzI/4hLw0E09zzXktcx4na8/9wdDCLPdajLn/thZ0V4iPV7WH3uuriKDPHixe7urvQGPddCSCktcTWLS0LY3RbuoDfHWpblOJYb9aIo6vX6w8hyLDmVGeA1Fs4JLX7LilCNc3h46Eis6Ho5qLz8pe8JgQShWbuWEUL+ElySOh0OehEQYw1x0XddCUSAn/lORtjh1xKruZaI0IMWpNkqaTAlSxpbCPG22SZCm7NP1hy7CyDTxhdyBSFAI1krEAi9xztIaPFXwvGsw6N377CD8+udi+kq/+hoGqjApI+PLtAHbKEaIryRrive96OIdtzz5lO/yH/f91zQtq37EfmAn3B46OHuX9K1wME9pQmR0aDYSBoigADhoS2Nmk55myEHLFcmbjY0yv9dmNyGj/KlwUTqKBQStnjMdvhrgZP3AR1m5UFoXCNKogB0+vgOmvZBYTCp8x0W8itBne10rGhO9ng81iKHTtP0NzweIkjvPcCNgjoPGWdkAfsr29ChsW1loCAI8PUU9QsAn2IQNNH0XiLxwKCgxCeC0qt0gg8YxGHI7Cm4RMIryI4jltG+72s7oRVZEhLyo4LiGV0z/kbkBDwAKH+sSjUZyIed2mXThAhXwikIoI3R4KsMDwiK9rTiKXnEWedtSaCTg1NSdgXKl1VHRDjV0inzM1+bBANVBjSesD1/g6CVfbwcISaTyWj51Da62gHMKcNdtdb5ibEn1XtvSwVVUWAusYOoEAJ1zJ80V7j7uWGCqgd1yZgGa5WP4/7Sba8bdPj9DVG+YqzZSLIWNC0wasJnVUkxPzYkCkQ2lKDxhfFHOnMh8Oox6oTHm5d3p9nIdwqEdHRQx8FtGa0F/XQAd7QZ1jYJMz6x0TiWc6Y6QAEs5nUTBIHWRin7hqBCFM4diwaKBHQY79Tq+WFQ9vKmoExU7cQuEk6aYX63LrOp3hvxztdfU8uU1tOnn+lOyiIf7h8c1H74Vn7Ia6ODg9GH9XUflwa/gbjyUbxQZs1m59/enbg+a3+X/wT+E/4G7RH87h6sVnEAAAAASUVORK5CYII=",
    "halted": "data:image/png;base64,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",
    "incompatible": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEXgpxigXQCrXQEtGg7aKh/foAfeUSFOGADqYFuZXwGsawCxYFzoqmJ8SQDyzFd3RgC4KwLs4dxXLwGRPwDPjQDxpZf/vwC9gAB8RAD//3/txBW9ggL////AegG0kYkAAP8AAAD4twj8xhbtqAP81irOiAGTWQCyAgHZlQL//wCmaAF/fwC3dgD96EvOBAH94zj+9HLknAFVVQD/AAD6/fr5zSPmGQ786Wzw6uX9+bP/fwCQAQCpVQBjNgDrW1TvNyx8AADHegG1OQOziYPRFQrt2tddMgCQVgD654+dYQD91Bv/qgBzOQPalgD9+ZFXJwCQWAHtJxrdowFsOgDUlgH/81Q0BQFQKQD620WyYwDdoQr8+8+zFQN4RADNhwCLVADbO4pZAAAAYHRSTlPoJ+YQ/67/GP+fXP/+7P2s//9ZFmv/BOF0As55AaP/AQD+/v7+/Pr//gH4Avz+//7+/gMB/vz//f/+Av8FSf//Av3/////SbD9/v8DD7z9G9P/lTCS/xIu/Cr+/f8sVDNgXgE6AAADs0lEQVR42o2Vd3/aSBCGF9Fxd+rVbFWzJERAEBFMO3LUYHzmTHOc7/8tblcSQsjGvvcH/0jvszOzuzMCMK4x/zdWWQg1DT4jEH+gwVX6V8cB6UcIy/8D0OAjtd2pbRZxOgG1VwHhdyuuSblG3yf114Dy72/AlPuLlOIRRQWvoJeAMSzgmmt6AMZISr4WIQHziNrCLwDVmDyt+wlQIqaowOEBmJ49CIzfa0JjrcBUHAaQtED1w9uanHUI9QBk6Jfh43ocePzH03w+/0AcM4jQkdLfPc1XuxMRgDZJ12zb/peLb1DNXfoApUXTtIWKpAAbO2AMfxu5lY07ndp2jYv6NWOHLpemeDBYEimp7QANAmxOzaKoVRywX0JUiBk/4NUupSRDNHAHcmKAGgXK8IYhZ8++50dcTL+LAfgF91MgywiOZb3vjwMTDrxkRyQOfCB4xF8fcBOCVH2/aINgYgx1Q0UYxe26LOuGuIbtHZDUCZNleTgcMhQ1B37+Rj/bBhDncAX7fHlZOpF1Xd2zI2TI8tnZiZy/Kbd3AM/pbNZfJJOLmcGiAEFI95ru06EGWuxF4NWSzuztfP64gjCaEo/RgI226Lc+wTu7+J0O+CUuOuAt3F5XD7j6BWqNMnwP85juVidoUKlMRXPwe8mHVP1pSveM0tBeApuKCzKZbldiuGiCgPB2aZUG6UL2PgFqAxz60aZymsnlmplUtXeuUpO80a58oJ4ERbeGEXDcDQ39a9sG5+++5TKtVuq2qnQwTnt9CniAnyoabGx76g5oGEBdmuhBrN9q3d5Wq1WFYZIQhQOeWYKVtqMl9K+Lo26Vu31/r2edI/SHmJxeBA7Q8Ap5AEMjtSdW5kpZXD2lg8B9kFKCX28n6i+p/FJJVrXVbOaanlqWJSEm5r8fgSAcOd5SiTGMu1bqSyVUSukSJnY2SGkL+H6VGQidc+Di4puvL0dRIMHUyPlyvweICFtd+MDPCBBNiZSYTpBkWUd//hXo6Ksikc4P3kUCuDMIWatbMS5DVlFHsZSvoRSFlaT2dpDJ3LGvE0bIg8K3U9mqi1jePzge4lqO62Soko4S0QMQ0+/z9rYmrwP9Hejy0lBJJnSneseA9b3r6vfDMx/wPmOEPQi7ZaWa706BfqO1w34of45p0sjOGFuDTKrXS+WOB7SkX/vrAvi82jDbN5hKADg+PqV4LV8HPXoIEHPro97hW6yKg89nRcEvAuKDe/+xL/NJNsvfwegn66Amos0Xi6z4im7nGPwPu7xaIiON+bEAAAAASUVORK5CYII=",
    "key": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEVhHASmYAKfYQCfZQLfoALcpyK/gAHMiABeNAPrwiLIfADCfwnGfwB7SwMAAAD8xhD5ugX81yiQWACnaQD95DT//wDppwT90hr86U+3dgHXlwV/fwD7/fvIhwP99ZL896ycYgCpVAD/AAD/qgD/fwB6PAB4RQBSJwKDTQBmOgBUKAD8+sp/AAB4RgD+93F6SQDNiQLyyiXbogtnOwCpZgB2RAHhmgH86m3DfQCrZAC2dwC6dABpOwC/fwCSWQFtNwCSRwBmOADXlQbdnAXbnAf73EHRhgB3SAD/vwBVVQCqqgCPVwF9SwDhpAXjpATnqwe1eAO1cwKBTQLMhwCLVQCIVAD/8laBTAAtBgAAADnptgvpvSGaYACMVgFXKwCQVgC21ZaQAAAAYHRSTlMbLd6on+KJVk7eL26mQAD+/v75/P4B/P7+/fsC/vz9/f4FAQMCBPsX+U4r/gKP/rJz+/9qUTD+/v0stkvzBGYxD5p2k6v+kHAEAwPRx5Gw2W6RNqtAh/+jEwTQ+ci0UiwhtAT8AAADhElEQVR42oWWh3LbOBCGaafdpSxAgBUUJYrq3eouiUsctzi5tEtv7/8WWQC0LJuQghlpRpj/4/alLFhxIhe/Dh/ubezIX9XFvbVCXwHYufuNDIeEvDneU7/XAhUovx5+6vc/BYHj+OTuDrhrARcekH6nUAoCWx2fboGbrgYq8NwuFlDvKDUhxCcfMhuWUb9llwqFYiD90QCeUx2HZfJnjxQLHaUfUo8SSVBCtpSNPJBWD984JXQ/CIZxyDkPhQQo8XbcqglAh/yg76D+O0+SBD88phKgj+GlAUihIXyZHcfeThImT8IFApSK3xDlgZcw8XyVHY/z5rjd+GfAeChNUO8tms8Bz+A+9VXyBWdtddXjoaeATQzbyufoAyW27xNfhGdw2E1rLlzGGggbEBmAXY/YMvFeOO1GeFODjxmwPYWyEaC6VvH7allGFe3PiLbwvwGowu7M0wB9B5UoTSvwjtqrgQrciTPApxN1deCdzCUw4+8NMdRgPxZEEw493bCsvW/zjrIgeANSQ+GmfDszQRxn+O/3k1JhrmKIf5jSind3PGqrPGF+g34R+8rXWfuI9nPAObylTnGemcAWIr6vcBrzqaE1zuERCUolx8/kCBA7K/xPyHfrOWyRfqHjqKmRDScBJBxHhMkBXNwGXGxtpbczhzRiB4HgvAfR7QFy1Sx35OTLIGOqy2Gf3MNBGkD59ohe6bUBGjaTUIy80UjN3edsmV0DqQvHqFerwpd6Vm8ylk0QO8utGdeF1w7qnavnMw0kcux67dwii+DrsdLb1/pfrd7g1atBb9wA7f8S4LpfXyzpicdYs30dXbl7axmjP1d6nU8kWlC7KEeu65Zr6VJmrGy1S31xseZkiSc43oZjKf/hP6d0Qy/31kQVygDgJlJ6+0Z9kdhYeo8sAWnVundDH8aa8XYXubwBVODUV/qsocM6k4uOxPyHEYhgQ5D5Qk+8+tMmi3Fl8OTsOvtLwDOYCG8hxyeLp3XGhNjE7qyCEdiPZ3QpXDJCgsvurBrTGsE03MbdqaZRE6K3yZLPpgBU0BFcYvtinESIjIjb4/Gq97cEDqQHgsZN7mk9fwKwGoAutJAIZf/zmVypnDVqtTUALps2EgmTwY6kvmVsiqXmK0NjwOpHX44Yvmyk/gLWA/KBlmz/IwRkX8PfAJADEnVdGLPLlqm+kP83E3XV3vgC6/XwBwNOuqHdgDKWAAAAAElFTkSuQmCC",
    "last-sync": "data:image/png;base64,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",
    "lists": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEXemgXfjAegXgDinwjQegBcLgBtUAXpowM/HwC/PwDHfQCzbQB/SAClXwAAAAD7xgj1uAPqqQH81BSFSQD88muiWwCtZQD72Cf/fwCbWADVhwH//wDRiAHWigF/AABpNgHilQL85TTblgH894tpNwD76UdkLgD9/M3imwF/fwCESACpVQH8+7AsAADEeQCnZgCVWQB5RAD97mSVVgDilgb/AACOVweSVACHTAD7/fq5cwDQiAH/qgC6eQiRUgD3zCW6cgFZKgDZkQRpKQCUVwDckQPtqAGdYgBVVQCuaQGQUgGmZgHztAVVMQDsqgh6QwDSfwDTiwTEeQDBeQCkaQN4QQC9dAB9RgCVSgD881ZQGgChXgCPTQKbYwWqqgDZmARL4k7RAAAAYHRSTlOTIqVkHSEQwQgEocOqKAD+/v3+9P3++/4C+kQB+yUCHUb+/P0j/SH++QLbBP4F/C8wJv7RKAEQa278x80DCLL6/A0kEVhJziwDlo9xrxikGERym8tCRpz5CP8J1E8bAxWJ4DNjAAADKElEQVR42pWWCXeiMBSFY9dZE8hgRMGxoFasita9VWut2nW6L9Pp+v//xbwQULFKj/doXl7Ou6DHz3tAeEEhZ9VUbRGD2uaetmsNkCYMUFaqIfBB2w6+vJYFg4qrfwgh6xtYrYH1oFqFVzXu04EoIX4HFS8TJZNXDGkZd95QpNslXNJMXbxjpMUlZWcnk0xTcCwbmUw+n0+ClLHKZWcpl9Ok1UH4gibzyX9GhEqt+jpR0iDDMCLTopQQKttF1JEpn4hQIut3LYl6ItPiH8liRbQiUyr8sn62K82ZHhmOUNEkVPSWPfguzb6yJ5OV0Ksui0NZZ9u7gQYZRooIn+iyaOxnvOTsxwM+mabO2E9UKzFbt0x9n7EBbjAWDoedZazoWGzvGGVxiYHCLNrEOdyo/ApQdO8S0Mji+mklWllKwQ7jQmJS/fPzybYn4FNdsnL8HYx5rubSGuK0Qq199rdQR7RKh0OswXg85tPV1WQX7+Ma0LoBtGYUKiHcfr/oRrozfjBPh3G4w8GI1muMIpzWKVhH0CoGadURRiNa9XqLlNN+Uv0oclpzMjVgCI4k/Y7DBxRTMgcQE9AoWt4lBK2EzEPVM+jekckafsPUN5Y5fCX0eCsLWGU7nLr13+GDgxvwiW25TQVoNeWZskwunUXrqPbKmG06tL7g5hSoDqoTW3aKgdbis+hfgKamj9YtsY5UadQ1TutaY29r7zTh0Iovt131E18KT9upVA8XPLnZmp1Hq6ZpbnHV7njZGo+vJFwaP6c1h0MOrdcFx7rhV4wvw2EsNuS0PgKtb4LWpCGhjqqiLvBD5v7anNbaOFsRjtHMTn4erk62OrQqeSXt0Lr2jfDdFKkTSciTL2dRw4lWoHVwI83OSQ8OjkbRIuIaEH2Nm4+0fmDpSJfcc3O/8SDPA0/kIDf0dke0svsHmQbNC1rPbNNlPYpPrIBstSyThUtIq0f3bd2htYkHzBUE7FS0OjUssrXCJ6KQrV99tP6dqqAlnq0aPoexrR/3QGEN91Kpzc1NZ1ld5RvRitIf09p7EjUXzF7ut3jW4GPZY3H2O0Djh5OFn2YW0H+ni9cjNre+jQAAAABJRU5ErkJggg==",
    "offline": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEXeoBfZlgLMXhyfYgCpaQFbJAnTKhizXgHvWFH33VjvoqLVkQMbDBv/fwCeYAWqqgD02oXjpl+1KhR/TQDo49720RbEfgGrUE2LLgBfLgBuPQB8RAB4RADEfwH/vsQAAAD2twrsqAP8xhb81ynalAK1AgHimwH86UvMhgL//wD94znOBQL5/fi6dwCqVQD5zSioaADFewL/qgCUWQD9+9HoJBj862/vNy788m3u6uX0p6WSAAD91BvkGQ2pd3N/fwCBTAD8+ap7AACSVwDr3NjOFwz99o3410dzPABVVQC5FgZ7SQDrKiNpNADxQjiPVQYuAwB8RwDoqgf/AAC1NwFvOABWKAC/fwCCTAGCTABNJADuc3LNiATsuQ2eYQBrOwDTx3FnAAAAYHRSTlPwn/+aWhv/6f///2YQAiUD/v//KP/vW/8LU+Bv/6r/AP7+/v7+//7+/AH+//77BP/6/gP7/f/+//7////+//8C2f4Dzv///v4PA//Y/yr/MwqRrgH/RycEse4L/0bN9nCg1f1vAAADtUlEQVR42pWWB3eiShiGB+ymbJJtt88MDDAICNiTq9e2lphNL5ue//8v7jeACllj7n2Px6Pj8/BNYxDh/xm0qtGsmEEq5n8SLivLz5Xu+8IHjDOP0sWTdCFtbIPynlDBg43PqlEoldS2QqVtbK4XTPz4ZPRtuzZuGYZQvrwy0Gt+Qx3btt0HvKRCCJWSRlL4EfICN6BPqqsohKYS40DJ8X5RxmFvwgLAK1RP4/JqoWuWiWHXWgteFCCE8o/m5UqhgqV2o28YUX+CAkJg8U7FhC28TduNBB8UoCw33Rr8JMBuwBJRjRLQcV4IzinM34eEEJTcREQtzXHBR4Lup04zOJrdQLiEz48SQpSo87hzHgTKKEVSGrhIAHzjSYW+qEaEtxc4CMRoNMZjg0j3gkSCz1yU+rVav9WIBCXJG2A0diaKNIVxImyav1yUarC60PV2dPElT4grWqEZtsmfsIIgbEqf+7XWcioTOCHwLRoToWlcQT9wWimNV+M0EuatFE1NZE51xYjNTAwPEjlhC2wrhNNUURXXdZUVOHEnk4mqLFtSIEhUiVWN46gBM1cQ+9ANG3Q9d4amPKwaG2bYFzqp2bUC832O3JLh6jplTHem6DQUXtOUFmx7R5bl5vfR6IqrhssY48w5Rqe+Ph8bjYW5tdputvjXQ77Z/N6xZKISDgHho8Poz2G00ULZ4kFe8PV63boiCnM49+7Rjcf1OKqLMD4xyCyfPzkJ+E6no+UIcRw+xOhsyJlglrQOnUUTVc6eNEO+3hmNrJlOuOeLaU05oRGxQXyi0lGzHly7k7WCyET3vGsQMh4ILBHuK23f6pwUD+Z5sGAU1Ovdm6iMz53XBgiKbFkH9jJZa49S71d8iAbdzSEYNK5whyg5yyruf/v0Lcz+V21GaQ6L+2GAb+4cUSQ2qQ4lQrD35/m0p+3R4AyEO26AM0cexAEtiONVdeJb1uyfRb5q2hXRU3CWinv6EOOXu+rzc3Weuz84oZqlaX8vomky5engjsOiBt58OT866vXgBW9HvznQYc0CZZEZdPQYd+fnUjlxiJ+dDWFJtERkxFPRqREp5fhj4Bp2GF/S2VG+wP3gFF/5FIUfbjkjKMJH2ezDDoMC3bceu/BLJsc4RfIMeGuULzYor96YbwtgHD9zWE6EZHl3t6AqrHocFHhLgKnOwAYAhYrDQneGmWhi3hLE5X4fej7c0r7jDV+C1VoriMXB1+e3vd7t+XX0db2QWJzy+j8ny5GUgdyaHr73b2Zd/gUPEExn1RaGtgAAAABJRU5ErkJggg==",
    "reload": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEWmZgHfqBPWkwGkXADkmACUXACRWADcnQVjNwEuGwD40iLHbQCtOABYFgD65oLCfgDEeQC9hhe/vwAAAH9tPgB/UAL/zAD//1XtzkP///8AAAD3tgX7xhLvqQH71yqnaACSWQD96kv//wDLiAL94zi4dwL90hzYlgOqVQB/fwCdYQD/qgD995L8/fH/AAD/fwCNVgDzySf99XN2OgCqqgC/fwD9+813RQBVVQD96Wt/AABQJwCPWAAqAgI0FQD52ktpOQCSWQCNRgXjnAF5RgB7SQDalgBXKgD/9FWvWADrtgl6RwCOUwH8+a3lqQbNhACpagCATQDcqRW4dwDDbACxcwCBTABoNwB7SADMmQB7SgBZMgBZMwBuFwCTWADOhgAY5vD7AAAAYHRSTlNX5J0jGJjUclkT5B0RC/3lUPsEAoPCBQP/AQD+/v39/fj+Af3+/f78AwL+A/78AQLS+P4LAwT9TAP+AilwCRL9SK4Y/ZG1tBj/MbZuM/6zbIqm/7Awl/IwLgXNHC4KVFnv1m/FAAAD/UlEQVR42oWWZ3fqOBCGTUu9dfuOLMmWGwGbmkCAUNJ727S7KZv//y92JNmOIeXqA+cg3kdTNDPCgPeXgOsiwMr0pvGRfp6Nz9ozxNuAWBFiVWzRsGPntoT4GKj/8mfyG+3Ztpv/VdQ+AFbVcYXlYnH5aYPYjLluHsS7QP1vFM8fLTUZY+YSlYDPWB7W3gHwpOejpt3CdWDbB3bPliDzz6H4FlATUDxyw0502rJdlizfNJn5DNXXAGZvnoVRFIW2O6U3TZ98S70yXvRPZ3Ynik5t257Rm8QkRhK5kbr/dHQQRZ0wq/e13iTEpIVaPQsI8flsKZLeox4XU56YiZ4QehGHEQNrkHc7HSmXBkjg8Qrnjp/KHW8TyhmgCud+K1Rym/3DLcuqVKzbwNfuEKdiVbrQfwHqUCBuz1Wr6VkWEo3GvaVOV3JudZMaVIAY7vm2CtPF47lVmowAHj2VHkduHI/g02otBapgEDfW4/GXDyprXfSIBNyqWKV9gH/lzSaAgD1f55Gg78cA7XVow4ZDlfxyALIyCt+GiYU6nFCZc8w6l8GtyugQ4OhMRcrx9MO9JsPOqCmgCnmdcj+w+A4U4sp6mKtYm12AclnKWz1mGrI+VNC5+II4b2Qqeb97hxWzIuC8GYYME3Yly8NQHmkADXTj60n6Yx0/hk5urK7v6z7GbcAq5kgDDhrINFetrFO/OOfo+3YKeBmGSqoGPL6Bwb7qcdhMgP/QvgRuiPpOvFmPdJdDyVECmgJXVOnxUn/Mji11rRdBDCj/caP0E+CGxiW7MQME3skbgIArbUAC2qWLbU2gzdra6zG4mDM14OkYyrJqYhM3L9MhWWVhUKxCQsk2N2AdgRX44QXI4xb92hb9GQB70WTaI36nLg7gM3coVUa2L6A+q5elrx1u6NLAyDcdaQIZMzhRlZ/Rt6ndU0na9koyJQiUoetJE5ooQDHNlPgDtnJ2Zxwn/Q5D0A00nHO2lQlqMoo7olpeEfUqOnCYCyNtgHqNoYg7rg3HiQlqumb+U2JhK988jUJfZdXhx6rQVD/0R42UILZLzs6vD5evn/NNHLU9nN84DALeGKU9ja5NuBckBMNBLxvcDjudL/J9kL3l8QVdmHqQlWHHSwlKmuNeKwzDL2PZuXI+ND1+OTX58MtmlpADLF1Nd/wdHRK1LNAX+42MVySLsL88bg2mJp8kYDTHuZMlEn0O582jvILpB6UPw10ujZAsgbPNwVny+NKJU0/Wb5ZGUjXLObxi7UB6/uyzO9jFYcc9J5A2crnvcvDfT6b+b0wBaHdh11Krgg8ErtvdCUwPhmkLfayWxcnO/a2Cft9ZGAD85M/JuuqH4aD9MBilsy+7/gcnISIwQEvbxgAAAABJRU5ErkJggg==",
    "restore": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEWiWgDalAfrpgKjYgCaWwBtUgDipQM7FQfFfQO/eQHTcgB//wB9RABvOgC/PwDVjwMAAAD8yAX81RGvaAD85Cr//wDPhgH0uATppwPEegG6cwB/fwD/AACqVQD96VCYVwB2OwDXlAf983L89o3jnAH8+bD8/NH/fwD/qgCHTADuqQS6fQH83CRVKABwOwCiXACHSwDrqAAAAP+SVADysQqFSwD87Wd2QwDblgh9RACSVgGFSwDwtATlmghVVQB8RQCKRwCSVQCVVgCGSwCPUgPzyibCewHPiBDXkQLilgDMhgB8RABzOgD84B6ZMwCpZwCoaAB4QgB/AADupwm/vwCqqgD98VSfYQCESADblwb8/OffohHrtyK9ewDbkwPckQLlg8eyAAAAYHRSTlMaZKWUXwkWDEPcHQLOlATAAP7+/f4B/P38/PoCAQT99Az+/v38/fwCA/GOCP4TLPvTzAHQnK3+FzAzcIzJJQNqEU6zNij9jhbOabOpdP8FTBZLAlkEA/9lea79//g6VWa+qUNFAAADTUlEQVR42o2VZ2PTQAyG3RYoG/nO4xzP2JnObkmb7kUno5QONvz/f4FkOx5pEqp88vl9JJ01IkHBGnA6ksCC2SYVnm7gWj7e3rHUBwIqLLSrgfwGHgaoKoRK7YcjtM9zCGlCX1NYxZAeAqjqylvSf2SiJCGMB08a9dlArK8q7TYCy1nYe0wCmC8g0iuMsTK/GAwG29uL4fUOMfUpQOS/GihKGwFx7Dhrvu/fKUzeDpFpqJNAQc8cPwiq1WqtVqsGDtMXRwD1ImCaEDLSU0KpKYqzFkRIeIodkANUcyVkgT+hj+2j4vuKPBhBKwMs1QoZHk+Rx5Ech4k/aVZUo0V5jj5CmPg7zkqy4algdzm9nLPoGX8KEwtgx0ADToRg0/UZ2JYrT+KspBYsGVpFnqsnRD9r1WlOJBPeuSVNkzPtjGCYVCO6tAkHbsnQ9PR9ObKfuiwXGF1r0WBhHWzYWOU5ouT2ej3Oecko64UQJ3AbV9oGjwiREEaz6RKAhm7yIWiwol5CYogOY0I33Fcfvm0N+y4GwcMMKD/CgsfdakJni1JgkSN3nc46V0NCtJTQK0voOpmHLyps9ZDAY13rrXufbCoT3g0JPQWeeWClI1qHR/SxsK6a60WbadeDziHeo5wCOOxmtgRew5WLaelC416yyjzYX81CIHAJdm7NmNBt4jU5d8cAEkfZLdDVV2jlF5kHG336mP1P6UzacFjCxomtMgkg4b1vNvsbGCwFDngGGJsTAAm73ceFg32OKcUlLSPgFQGwzBhLn8ErjQFd4weFSycVMQsOECgLlrQAP4K6BHPNBMmoJG0pDLeTK9x0u7UutSSArBmH5GA+0IALoSvjjPDO/wEa8Luit50I0Dg25X8i2LB/pst+m+ZWcL5Fi2MegFviO+od0ssGd7v00WcCakuFFul9RsOtcf4t2kzTgPqNSht+ZWEgs2BtrF99vAswJ8Lzc5SvBXE+pF+PO+A+oMLoPAwH+HGCyD3el1q+m3SMdF9vC8UP8P+k6oxbCDu+C7swHcBNWPrloMX1FSR3h16yiqelVIclnGNBVtYwGd7r7+U6+D5gWbDp8rH1mv29ZTAtmA2QdfeG/Sbay/cfulHFYT5Agg5ZFNEuvPsHh7rHleHg3nEAAAAASUVORK5CYII=",
    "revision": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEWdYhCzpBzfmASbXQFiHQBqWA7ZmgnnpQX70Rc/PwAA/wB1PwB2PgB6PwB1QAJ8RAB/f3+fPx+PUgCNUgG2kUj/VQDwsgX3zjT//1XvxVv/7oMAAAD7xwvqpwH0tgP81Rf85C/OhwHjmwC4dAT82yauaAHZkwFxOACHSgCUVADDewD96keuZwD/AAD//wDtqAGqVQH/fwD8+I6iXQB/fwBxOgD89HB6QgD9//LspQHqvDD++65ZKQCbXAC9gQz88VV7QwD1yiR/AACRVQH521F3QgH9/M94QQBiLgCFSQDttgx6QQCFSQCRVABVVQCnZwCeYQGpagG0fwCscxD85Wq/eAK0cAGHSQDvpgXtqAfcohHrpQGCRgBMJgDjmQL//399wEqjAAAAYHRSTlMWBZpaGApjDeUEAV2U0XO/Agi03wcD1bMD/vwA/v7+/v7+/v7+/v7++v7+/qsBATcDAv79AhD+/fyw//3/jP//I/0DO/xN/4b/Lq3JyHADz/qPBTb5rdSZDk/7kK8KLgJ2dgApAAADjklEQVR42o2WCZfaNhSFPWvSJG2atE2baLFly8KWx67BwEAgnTXTZLbs+/b//0XfkwQYG87pPTMMY+73fPUkS3ikrb8bIqRYfOg1zEXx8c+3p6fS6ujoiFK66ZHuWuAHOe+NQGdnZ5NJrzccHshTOf696K8BuoXHHo2MMcuCIJC+zx9O6PhX0m8D3b82ftwiXpj1jBfko9jjXkDHG7NUC8BcuOftsmzoAIl+yh5nEgmXag4U5Pvu+fkDplU2tPUXgI/Eju2VN/d/OoVRDqVQgQMkApSGAOCb8Ua3uwBy4vHJaNLLqFbBQf0GMwAIMx8O6OZv2NthAAEiB0i5BFD4+fK6Wxgg/3gD3giZSWmAbB6oBlDq001su2tP+UbQoAbM/QAcmL8gDoQHuY4/fRkzoTmktoB0eYxRKShw0/27S7wu+X5TQuN5zAJsYqzm+W1hVkXiH1AEEu+IV9zgw9GoJ1UVyhng1/yU66QzU7oHg970R2eZT8NKQSIEpF0Sc4ApIYTWUaSFNgDtZaa09hsAdUPlDBWGSikE3jFpw0d0GaB0TnADhcwAWyEN0BnFFhB+A+AzABAEPM0MoFPuUx4CIGmrfg3Id96HMGGUi5QBwAxQVxN4TV4pagHxv4CSnGiGgEq1A/wV/lok8u196GP6KqYtgPMWQDbIK0HNcCvqN4CG3wIl2dJmuBG0yXTJX+e3QE4GUYiATlgN4DX7zG8BeB72FIbBNllgyTx3w0xboE+2BNSGvmo7cUv2hb8GPDeZVAptagKM1QGzloC43hPUtqkBMLYSGJArYRqUcrP41gDh4g6YCfuasCWgUX8BgF4IKK4TYQHWti8DJXkioLhINAJ2wlb4Qy6ezIATzIRt4lEM46ENuYyfo6tZpJ8gkxk1F0kVRysVgw4d8IfNFMOow7iz32lpP0FdPid9C2AmhaNWPlMx7EP7IONJU/x9mf5yeHg4MLu8Ox62MRMuDlyGjCnci8xmBNuR1qIyPjyEHAB90hgniRXsiXGaQKxn06lJc/Hz5Ydtcn18nNdOIHgoTKbOFH3T6bPOfgpJKni5cifO8ikKDwVMAA8jjBxHQigBXUmTy69PSZ7nZb91sOPcwXriZpKViKs0ubhze7v9vWIBnMCMBfLos4DCyd1/nw7s9XINQPrb92MtoipJLpw5L8vj9XeAUex8+C356szF4DonK7X0XeObrTwo15hR/wECMzEOlQDI0AAAAABJRU5ErkJggg==",
    "save": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEXbjwPppQppGwDcqSzu2GddJQDlmwKjYgCJTgClYwF1PQD21yuZdVj/AACqYwfEfAC/o4vJnGH2wAt+QgDGpYb7xgn3uALw6efsqAEAAAD91Rj49vXr4t2tZgCph2n84y792ybl2dTOhgGYVABtOwC6cgLYlgSHRwCqeke2lXivaQDWxrr8603brGJ3PADzswDFegCjWgLjnADbzMPHk03MvVLxrgBxOADbshj782/e0ceFRwB8QwD9+I398lH//wCiWwDNwFe7m4Pcs2S4cwCbeFv7/s/QvKvnqAx/fwD8/K20hVCqVQDYpBX/fwDFjkjdoyaLVADOw2PaqFW8eQP/qgDspAN6RwCyey723knHiSzqmgDRigf15Yy9gy7svCDCrSKhAAAAYHRSTlMhaRX+//+21E2yX///ARxg//9aZ//+/v/+AP7+//P//v7//f6B+v7+//83//7/GFn9//7///9a///9/xn//f4BN////zb//P+DAv3/A/8C//8V//8PA9IZ////1yL+///CXmp6AAADDElEQVR42o2Wh1rbMBRGzaYUuiVLcoRXsaEx4DiAWSGssKGsUnbf/y16JcsrDuN8sT4l+Y90Jcd2NErpH/o27UPV0aBPtfm+g4ODvvlvS/MllpaWxAENxM5SoU37rCAwTZMQ/K+1srIh35imJRAtIoGJhjVViNamB1bLMPb2Wk7oDBiid3TUAhEIJFb4dBSwG2VotA9tGMbRSmBxHp63ZMTM+MgYQ/yjyUx08yir0iZuWNDagO8Y5/x0w8zLYXh5+RSD4GOGkIkeHukJCNcEBTJm8UYqyLyF4qGhoXUh/AMBMfRwTQ+ptuvhZFQGgmdaKi1KWY/j2IesPyAEMIY/tdupAJFESONiZN/1XSEsCwEjhoevz7TdCCdFJAJL4yC4bsPlmQAGij6rkqxcyBFCAwSsZgCiD4mQjMld7uVpwG3AGKgoOCMX2i8PqxpAcApxKKUBpILIE4evCUGF5AyowO3z/e3C64JTEpKzgUiMGcYVATHP566nsjiHNOI7VBQcrIpmHvdjP2cdgDaOdwLcLSTDmneDg5eXl4uLi1tbW9AsSraeBnEuXEihUDUrbqyaOo2TqlCsvRsihbUu4WWT5AJ5ZXiiUJ2SQM6vZoGr2Z2dndkc2b+K0hn+ZgKZNV5h35NGWBAG8m/1KsZXkghzqYAXVLZXHPgR4XJJiaAbL+T1GS9ZQ2mGSrwmeVkw9C+TM5LJEk29pm8LIcoELATdqE0qoeR09jMhLAu6YTdt216VNCX1erMOE9RUSakgzumC3L0S6Y7VUkGWtJkKvfenphY+U1pDNoMIpBmBLRCfJGsgFWF7skqnU9ftrm1NBXu6Eh/vdMb3ewnkt5jBrlfZr+u1ogCLxpmg9/wBwjqKQhjlQvd6M6oCvm/WKpupVHEck26BHDftHqyuira57WTXw+aUk1y+0fPx8fQL3CZ5KXyaUtuUX/FlIiDpIY+PzGn9I6H6geOuG033fQSdhxweKHSUh+EUvN6E8ym3n2qHdBSeTO678L/TCQ0evXNjP9/FWD/tF/9mTui7OaH0P0+MHgda+vf2AAAAAElFTkSuQmCC",
    "server-copy": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEWeVwFhGgDgmQJuPQDCfwIAAAD5uAf8xhTsqAL81yjZlAGoaQDinAGRWQD86Uz84zjNiQG2dAD//wCqVQD652udYQD+8lb90hr89ZX/fwD882z8+sz8/fL89av/qgD72Ux5PQB5SABOKABxQgB1RAD/AAB4RwB/fwD764rCfgFoOwAyCAB/AADmqga1cQTlqQRVVQCqqgC2dQBQJgDblwPqtQn3zCJ3RQCPVQFbMwAyGQCSOADJiQFiNgDIhAC4dwKWXARaLgB+SwOmaABpPAFoOQC4dwHPhgGzZwBPHwCsbAKucAHFgALkpwDfoQDMmQB/SgC9eADmzkuaYQCNVQDUkgKPWgD/vwAAACpOKQA/PwD83mlVMQChXgCDTwDFgQDDPE2YAAAAYHRSTlMkHLKBagD+/v7+/vv++/7+/f0BA/7+//7+Av79/f4D/wbRKJO1AfYC//1sDwLWN7ADA4gTqdD+bEJODRbPVJh1NENDlv8ju3tAEHPKXYaIBT5G/9uzfdAEBmIE/yT/4b9InRvKAAADaElEQVR42o2WB3fbNhDHkaYHggBBgkMkJWpYw7IlWXYSzzh7d2R1Jh1Jv/+36AESKQ5Z7b0nPYn4/w64O+BAAg3rb34G7cYoqT/YDwB+en+yPF+e/HZcobcDBwBvz+24E7uendBvCAS7gTbcOrPTbjdLOy4iFntSJ0jNP1nGWbdr5J5tI3EP7t4MBMGDZdzt9jpxrP2j3qLOD1WiCsCZl6F79L+ewLKYegrhDUAfvrXcrBOX9ZQ6r6G9HdgP9lgSddw41+sVUcpmV+UpSsAHeEIT11iuN4B6Af1+WAfanzB9D6ntelpe1jMuPpeKTtbpwa/T54p6xuy1XgOUcv+fszff5UU3AM53/O4cnVkrLVpiFcCFZXs2PTlelZCY7Dw4sWOd+yjXW2uj1HI7aa+XpR57YwgE7sIxxfJmaeS6VTkClgnJ89zogj7WqyKYZNRjeSOvrjZWrNFskxDIQZssvSzruKVYtxI4HScQkj48tqJeKZVFsBsmSVYP2etFm8BTZrmVUOnGyjOZGl5hDPeoVUsM3YJQU0PnBQIP634KLa3SDIEfgbxSrKFludX1jjglzxWjNWNRLz08jCJ3sEE07nAuRuRqxquOKGdp1uulKRLMZxtDvULgo69Y1RRPMMWJziVv5YMOyrlS4hX5WyinCvjcyrPMpc8crTZ6BH65JvD7rDwFjqwBnQcEHKeQczX7FdN66SuOOlYMCARWuxsBwdemFOcz/xJIcCp9ZeT5kAasAlD5Y+4oX34PJIS50HOY5ej1VoAWzqA96TCVaF3i5oM7MBY5YqojVFFJHUOeOyHERLdG3U/HUoiWNql/SF5Unn/BB9J80CaLYN8c0QDmQ4liOZU/Y4GjvwbFTrEHA/dCTLV8ehtb17oJ4FmdT4bT6Us16B3iprCLIzFAo/7L6XQ4v1VuM6ZNjUZ/+Iom1Z3IqOPLZ6PrXFQ0slD/vZZi1ti5fmusF7F31Oyte3Afa1I7FX5rCLm40e7vmJpU9Ko1XOhYb7iBQl0TXgpACTmCox13XAgT4W8ILuQz2Nt5i7Y1wfKjJOQj+HP3tXsEi+GKwH0i5Lzmf8vFfgCjr8Jf68cNfRPAVI0kEhbV+vC/Xx0AdDkwu0JOoPmqsQ1At4+kkFiAYP//Abiq+5PheFEtwC5Av6LcZP8CAhxrzDELTjMAAAAASUVORK5CYII=",
    "sync-tab": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEWragLSjgSPVwArGwCdYQDSwD61gwBaNADAfgd2UQrUsB6mjk3f0oL/////qgB6RwBgNQAAAAD3twX7xhHrqAP81yuNVgBbMwG2dQBUKwBjNQB/fwD950zIhgH84jXVlAKoagD963CcZAOOVgD90hyBTQCsZwDjngH6yip2QwByQwDax1H8+c78/PBsOgB5RwD88nH//wD99Yz82EWzmU3bpQ3/AAD/fwD77IvYymoxCQD8+K20m3K0cgDSvDpFHQCylzmCTADBfgF3AACESwBkOQBOKADWyYni05L+8V05GQB4OwBVVQA9FwCqVQBcMQDnzEdEIgD/vwBcMgDg0WtlOQBgLwDh06vWyqmYWwPhtSbYlgRDFgCqqgB6RwDtwBSr81xKAAAAYHRSTlNToKIWFf//IoP/////AQMZqwD+/v7+/P/9//8C/vz+/P7+/sn+9zv+/y2z///+LvD+Af7///0BAv//Df7/Ov8j/838BC5VI////g0KAyEDUv8PBGn/bf///y3/pBUDzt5pxwD0AAADFElEQVR42n2WiXaiMBSG7TL7GgjIFgXE0VYtSK1L7ejUTvd1urfTdt7/LeYmAQwK/Y/AOeZ+3Jv8WSigRF2Edn5S/ZjTMkK9KKqQxLfbaOGfotTrdZlLSoTxwgMyZ4BuG/0theHhoUVVKilMXgRjUkBnaeASLXhhK2DhFo9W4kyyVCbat3ZXBC7Re89phZYlEnFtFCCL6FkAvqKCfNhqBk4QhGHgQE0ioQAwWUTtKdBGBSlotZrDZrNJH0EQ9QRkWU5IS6osTftgfnmQwhZEMg2HkCNRv99vtpQa0dSjKUAHaNh02BtT1cd9kCnwJwHa6Bh7lhDupeOpEynARL9rMqtXYYTneTPxEta0yqYIlGWllGRIJ5BjAKUACQJLiubaLv258d21bS0LWOGApuvFtHQQkfMARU3iDWPKaPlAWY91axg6ULdw6R8zgDXCgNLo01an0/lFBc8tUKczULL6wAHFcsDjaP5xnx1HyRwlInnifJ5TRgZvxq/0spsHMIvORTIA2uZlVfMK4GHVr1bVGblYyhpWlsHW0ypS53UtH3D12GcjehhFQ38r47w+YJ/OHhY41YcLKRfw1huDwaDRaFzAdX19cHB3d/C5X6c7WTYA+4OodSY6k/DsAkqAnEHFNc1WMwH5FeBJBCZ4bjbADpksUApUxQxrWo234nklwNEsIMkb1GmQCnbzO1zgNAC2nTYOAHgTLNHIOmFtg9OZgMQBtpyZ0cxuuL0GYIPPIcHnYtFdpz2z7e00UGbDUh+9GY1GDa7BYP/+fn8fnJ4HVjiAYSThhKtHivZlNkyZGbJGNLbOtl+mwA5655Zzw5l52HZX+ckbnQ8VXlOSRrDao5sJcdUbdJwAJ+hctUmZiURP0AaT9Pi4QVz3ZbMrHLsm2o3W8tySjuTvQeXCKXqClnzb5U2rgnyV/6le8YKm5/QZqpCJBlK/I0HnKtHYv7vdkzTw3F0krE29MpdN0+z1eqZ51tusEjKBBnUcVZQAJtqrsA6sHgkJoG/bVd/3qzf8VE99zSB0Oh7vPaFZjU9Px+zbiOs/o3nprD66Px8AAAAASUVORK5CYII=",
    "synced": "data:image/png;base64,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",
    "syncing": "data:image/png;base64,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",
    "update": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEXRkwBYHgCNOwA3GgKMVQBOKgThsBTAfgC/vwBwPwB0QgCzdQCeYACnbQC8gAC/gAL/VQDBfwT/80z67qIAAAD4tgXvqQL8xxPMiQGWWwCqagD82Cn96U+4dQB8SQD94zbWkwL//wAvFgD984r/vwB6SADFhgB/fwDWlwD+9HL80R797GvFhgB3RQD7966qVQB7PQAoCADjnAD7+tH8/eX/fwC5fQDCfQH/AABVVQC3dgD6zCb77I+PVgB/AACqqgBhNAGHTACETQCdYwC8egB3RQCxdgFQKQF3RACHSwFoOwFdMgC5eACRRAC+gQD/qgCBSwDlpwSjZgKsbABuPgBqOwH83kJ2PwDXphZMJgDQkgKIVAkAAP+TWwKJUgDNjAHz5icBAAAAYHRSTlOVERoliVTmfwTVZyV/0H/+A57//QD+/v79/f3+/fzm//0BFvwEz30CzP7//c4y/QMIFP78/AIF/gEDefz9rQIDUPLM+4eRzTGyLG8tUhjNA6rad4EzmP/+/xJ8KgF51re3MehwAAACw0lEQVR42pWVh1biQBSGg3W7W+6UTBJIQGQRqQKKIBbsva29vP9b7MykkAbG7xjnnOT/5k7InUSBEBbAxET58HTi9PSpXIYISiR/MkMIssH48vHBGitswAkp5iqVXK5Y1PVMJkN2+LkxggVvRFtuNpvLXCrpOmnQFKyOWxIsIcKDfHJNWyQEU+MQCu8ISK5F4yQWvLwQyokEkV9MLMi4zH9EkPmEgojbeSHcvCOcCcGJE2JSlqSCm0cooUA+KAwLCKEG/Tih5TblGUZe3KkgLlnnQcHrr+c9W3Aa3FwZTMJztIIFX5W/NqYUnDyihrEkTysLYA0Fy3rCv4sC3qd6SUMeGGnilC43huUJbbhC3dwyh++CXo8Mha5e6vUqlT+9LjaycuFSKMALpTjjPGEURpyiBvMJfTgeGNT9/VEMPD8F1eFNF+ALM1bwqDiijG37bxq4fMQMAwfjmCP+y3w29OBqsBs2sIPIv6agE2qNatjw8iZj6r6b9/XST2kEw9G8T1htwQG/80DayW/yFcd3qzBwwGiE8gGhD/VXxp+HX+D5I38+WKED2S3G6Lh8aEkd2BeGV8Ng6j/7AY/acVXYV4c1YvKRLVqDTdWtYajqAbTe+aDwCaelgRDP5+O/QFZ7fsinNhzJVVGmfn6Yb3NarZa8tOEIVmSW6fSA/zxx8wthFVJryuOCy86Pneu17a2t9N3dxdXUt+s1zuysuKKcSKFvHV5mHDTvtY1m7u/tzebnrWaBcg6/SK4pkDtaUBRHsVgq6Q4lQS6n4Rco8HvYw11du721p++S0fsU03XYEELDVzWc8WOurENVCrHTBWlwXOF7A6MR4FCFCy60YN00Kf/jhykHah8R5ijdhZrSgZsBf0hJYOoxpERrbObTQfLb9pDPO4MgnT845l3htEa9nuXU7UG+gupyqGcn3RdSti6/Cv8BFhnxD5pIJXYAAAAASUVORK5CYII=",
    "warning": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAMAAABg3Am1AAABIFBMVEXfn5yoZAJiKwzhlgLlpAvlVlHHaRqiMBytXVXelAfkmwDPLiyeXADv57KpYwC7mYz52kI7BADKg2/bYwhqUADJfQCyh3h6QgB3AgK/vwAAAP9VAFWZMwD2wBT////d0swAAADTFAr3twLHCQT8xwT91RCwZgL95S/v5uPmGQ7sqAH2+fbwJBd9QwD/AACvBAPJciv72jD/fwD//wB9AAD+50z/qgCvFwfQiAGqqgDDdwDp2tfYlgN/fwBZKwA6GQDq4tyuWwCGRQDjmgGsJgZEGQCrVgD9+YaoSQDTiAD8/NH94RyRBAHEdwH78la8cQHUigCoOgCVFQj89Gn7MyKwaAfHeQP2zCTQhQBgLQDuu7ruKiKVJwGITADHewG6dQP9fvYTAAAAYHRSTlP/GBNX3P/3//8snP/E/mb//wn/Dwuc/3T/BAEDBbwB/wD//v/+/v7+///7/v/yAf///gIBAv8D//gD+//6Ai0U///79/8VBv3/rP38/078+s7///7/FTH8jzP////MaCXL081XAAAD3ElEQVR42o2ViVbiShCGm7Ao7o5zZ+bu6U5nhUmGBAwCQZAdUcCNcZ33f4upSgcI96JjeQ5op77+u/6qjkReG27i92Nv7ROybtH7R3wF7wRg62wymcyC0LuAYzn790zXVbaVXUOQNfsnC73hbu9SV601xP8AV87OdnPDkl4AEevIDX4B2F4i1csNLyFbVc/5QD75BZCAAw2H17rOVQzrTu6+CdjuEQhcl2bjvsZV+Jkk3DeBY3lLx/21K+pnVM65dQFrrwOud8d6PV1n7cebvG8hkUq43uvACQhAfqFJb/J52oR8zr6v1k1W85P8uqTrNf8GgEdaRqL1w3NfAWxPSulgKO8/5k3TzJtThhKDlSrISsVJDv3Vy34+TQjJmLQiJOL9jgGee2thv/jUTOcw0mbb4gwkiusBsFS9hGZVqPmQMwwjR0ysm61aS2JDdMf0AjS3/TgHFLNd44yxyV/BGuDkj61zHCCN3pgkAvJKH/KZ9bK0liwPdMF0GIaan89HwAeFmn4ZJWq3nv1foAuW6uBJny6ATYdSZYoS7LdFFSTWMxDgYCkAaQEoFCQqocSie2Q+RGAp5LOpuQAMBKjStlBiMSBkXsF3FQ80RoE5sIEAdTQEWgk7iAFgaShgPYGAadJtw2gYVQEo7RoSg+gmkaiCQSjQ9HGIIuBfPwSo0hQSgiAiP7SU165MBCjdrgKw6wiA+jVhlDsHbFdKqXhZ+gqeB6NqVA0yB0T3Whdh3SSs+IXhgcq+GeUrJNfIEYdG4ZeRmEiuAOzgtoUCbIPmowxlY3//00YEKKGExcQMktBSjgKaY863pMroyxeHCpcUhToVZlls0vU8AFzvh3UeWkoXgJJ+qJLtsG9IgKKFEi/yEQDe3FInlo/3x9iOsiGgeyBR7no2OYGenYeW0uWBSA5swmlVRFDnKZJIEPfPCbxDOTtzlvnKg9FooK9zQEgwVr61ibwXDkV5tMwPFapVY9NRlsBTCyX2oIYBXxXAx23SaDT2r2KA4owRyHwkiTLHJk+XJ0LoavPT5siZlyyc5QCMEwDg24rX4rvBfqPRyHHia+0DuEgtDYBKC19vaurbamQyGS2z/PPDbgmmo6x9JIc7IAG/z0pRHBwUVkLXdVi91vEFVdmBovcq4aHYq4EnDv8fsYoGLgWHO+NK7c1koTRLVbSdYkACWXrWVqKprY1mU3uW5IDItix9fv569hXjTHzFIlwRy8+fJUjG+wDXQqrXTzuder1+f39fr3cOTyE6sHRav4dPSZI6px1IK0Z3uiu/K6TYe8kuFm0bPkTYso0BS3IxKMLDAJ+KzJ9C5lwRIYYLVQAAAABJRU5ErkJggg=="
  });

  // userscript/src/ui/icons.mjs
  function hasIcon(name) {
    return Object.hasOwn(ICON_DATA, name);
  }
  function setIcon(img, name) {
    if (!hasIcon(name)) {
      img.style.display = "none";
      return;
    }
    img.style.display = "";
    img.setAttribute("src", ICON_DATA[name]);
  }
  function makeIcon(doc, name, className = "psnppp-ic") {
    const img = doc.createElement("img");
    img.className = className;
    img.setAttribute("alt", "");
    img.setAttribute("aria-hidden", "true");
    img.setAttribute("draggable", "false");
    img.setAttribute("data-icon", name);
    img.addEventListener?.("error", () => {
      img.style.display = "none";
    });
    setIcon(img, name);
    return img;
  }

  // userscript/src/ui/theme-tokens.mjs
  var TOKENS = {
    plate: "#1b1d1f",
    sunken: "#141618",
    control: "#24272a",
    hairline: "#26292b",
    edge: "#33373a",
    quiet: "#646464",
    engrave: "#8a8d91",
    data: "#cfd2d5",
    bright: "#e0e0e0",
    bronze: "#dd8301",
    bronzeDim: "#a77b34",
    silver: "#c3c6cc",
    gold: "#f0c117",
    platinum: "#a9d6ea",
    fault: "#ba4b47",
    faultDim: "#5c3230",
    // The same red as `fault`, in the form rgba() needs. Written out because a
    // hand-converted `rgba(186, 75, 71, …)` elsewhere in the sheet would keep the
    // old colour after `fault` changed, with nothing to catch it.
    faultRgb: "186, 75, 71"
  };
  var TIERS = {
    locked: TOKENS.edge,
    bronze: TOKENS.bronze,
    silver: TOKENS.silver,
    gold: TOKENS.gold,
    platinum: TOKENS.platinum,
    fault: TOKENS.fault
  };
  var LOCKED_TIER = "locked";
  var INDICATOR_ID = "psnppp-indicator";
  var PANEL_ID = "psnppp-panel";
  var PANEL_WIDTH_PX = 300;
  var EDGE_INSET_PX = 12;
  var CHIP_FALLBACK_SIZE = { width: 120, height: 26 };
  var DOCK_SNAP_MS = 220;
  var Z_LAYER = 99999;
  var PLATE_SHADOW = "0 1px 4px rgba(0, 0, 0, .45)";
  var TYPE = {
    display: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
    data: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
    body: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif'
  };

  // userscript/src/ui/theme-css-chip.mjs
  var t = TOKENS;
  var tierRules = Object.entries(TIERS).map(
    ([tier, color]) => `
#${INDICATOR_ID}.psnppp-tier-${tier} .psnppp-rail { background: ${color}; }
#${INDICATOR_ID}.psnppp-tier-${tier} .psnppp-label { color: ${tier === LOCKED_TIER ? t.engrave : color}; }`
  ).join("");
  var litTiers = Object.keys(TIERS).filter((tier) => tier !== LOCKED_TIER).map((tier) => `#${INDICATOR_ID}.psnppp-tier-${tier}`).join(",\n");
  var CHIP_CSS = `
/* A reset that cannot leak: the universal selector is fenced behind our own
   ids, so it only ever reaches our own descendants. psnprofiles.com sets
   margins, floats and text-shadows on plenty of generic elements, and any of
   them landing inside the widget would be a page style reaching in. */
#${INDICATOR_ID},
#${INDICATOR_ID} *,
#${PANEL_ID},
#${PANEL_ID} * {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  text-align: left;
  float: none;
  text-shadow: none;
  /* border:0 is not tidiness. The mark is built from bare i elements, and i is
     exactly the tag an icon-font site styles globally \u2014 a page rule as ordinary
     as "i { border: 1px solid }" (no !important needed) puts a box around each
     arm and thickens it. Every intentional border in this sheet is declared
     later at equal-or-greater specificity, so all of them survive.

     background-color is here for the same reason and was missed: the chip's
     mark is a span carrying only a background-IMAGE, and the image shorthand
     does not clear a colour underneath it. A page rule as ordinary as
     "span { background: #fff }" therefore paints a white disc behind our dark
     one \u2014 observed live on psnprofiles.com, where the mark rendered as a white
     circle that no local preview could reproduce.
     NOTE: this whole sheet is a template literal. No backticks in comments. */
  border: 0;
  background-color: transparent;
}

/* ---- the chip ---------------------------------------------------------- */

#${INDICATOR_ID} {
  position: fixed;
  right: ${EDGE_INSET_PX}px;
  bottom: ${EDGE_INSET_PX}px;
  z-index: ${Z_LAYER};
  display: inline-flex;
  align-items: stretch;
  gap: 0;
  max-width: calc(100vw - ${EDGE_INSET_PX * 2}px);
  min-height: ${CHIP_FALLBACK_SIZE.height - 2}px;
  overflow: hidden;
  background: ${t.plate};
  border: 1px solid ${t.edge};
  border-radius: 3px;
  box-shadow: ${PLATE_SHADOW};
  cursor: pointer;
  user-select: none;
  touch-action: none;
  opacity: .55;
  transition: opacity .18s ease, border-color .18s ease;
}

/* PSNP+'s own floating menu sits at opacity .2 until you touch it. Fading at
   rest is this page's established manner for a guest widget; .55 keeps ours
   legible while still receding. */
#${INDICATOR_ID}:hover,
#${INDICATOR_ID}:focus-visible,
#${INDICATOR_ID}.psnppp-open {
  opacity: 1;
}

#${INDICATOR_ID}:focus-visible {
  outline: 2px solid ${t.platinum};
  outline-offset: 2px;
}

/* The post-drop snap to an edge. Scoped to its own class rather than folded
   into the base transition list above: a drag has to track the pointer with
   no lag, and only the deliberate snap that happens AFTER release may ease.
   The class is added for exactly the snap's duration and lifted after, so an
   ordinary drag never picks up this transition by accident. */
#${INDICATOR_ID}.psnppp-dock-snap {
  transition: left ${DOCK_SNAP_MS}ms cubic-bezier(.22, .61, .36, 1),
    top ${DOCK_SNAP_MS}ms cubic-bezier(.22, .61, .36, 1);
}

#${INDICATOR_ID} .psnppp-rail {
  flex: 0 0 3px;
  width: 3px;
  align-self: stretch;
  background: ${t.edge};
  transition: background .18s ease;
}

#${INDICATOR_ID} .psnppp-label {
  flex: 0 1 auto;
  padding: 6px 10px 6px 8px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-family: ${TYPE.display};
  font-size: 10px;
  font-weight: 700;
  font-style: normal;
  line-height: 12px;
  letter-spacing: .14em;
  text-transform: uppercase;
  color: ${t.engrave};
  transition: color .18s ease;
}

/* Locked is the settled look: an unlit plate. No metal, no gradient, nothing
   to look at \u2014 which is the point, because nothing is being asked of anyone. */
${tierRules}

/* Anything with a metal has something to say, so it stops receding. */
${litTiers} {
  opacity: 1;
}

/* An error is the one state that may not be mistaken for the page. Full
   opacity, the only warm hue in the widget, and the plate's own edge turns. */
#${INDICATOR_ID}.psnppp-tier-fault {
  border-color: ${t.fault};
  box-shadow: ${PLATE_SHADOW}, 0 0 0 1px rgba(${t.faultRgb}, .35);
}

/* THE SIGNATURE \u2014 the pop.
   One specular band crosses the plate the moment a state arrives that needs
   the user, and never again until the next one. It is the trophy-unlock shine
   from the console this hobby lives on, spent once, on the only event worth
   spending it on. Locked states never get it. */
#${INDICATOR_ID} .psnppp-sheen {
  position: absolute;
  top: 0;
  left: 0;
  width: 40%;
  height: 100%;
  pointer-events: none;
  opacity: 0;
  background: linear-gradient(
    100deg,
    rgba(255, 255, 255, 0) 0%,
    rgba(255, 255, 255, .16) 50%,
    rgba(255, 255, 255, 0) 100%
  );
}

#${INDICATOR_ID}.psnppp-pop .psnppp-sheen {
  animation: psnppp-sweep .52s cubic-bezier(.22, .61, .36, 1) 1;
}

@keyframes psnppp-sweep {
  0%   { opacity: 0; transform: translateX(-120%); }
  12%  { opacity: 1; }
  100% { opacity: 0; transform: translateX(340%); }
}


`;

  // userscript/src/ui/theme-css-panel.mjs
  var t2 = TOKENS;
  var PANEL_CSS = `/* ---- the panel --------------------------------------------------------- */

#${PANEL_ID} {
  position: fixed;
  z-index: ${Z_LAYER};
  width: ${PANEL_WIDTH_PX}px;
  max-width: calc(100vw - ${EDGE_INSET_PX * 2}px);
  max-height: calc(100vh - ${EDGE_INSET_PX * 2}px);
  overflow: auto;
  background: ${t2.plate};
  border: 1px solid ${t2.edge};
  border-radius: 3px;
  box-shadow: 0 6px 22px rgba(0, 0, 0, .55);
  color: ${t2.engrave};
  font-family: ${TYPE.body};
  font-size: 12px;
  line-height: 1.45;
}

#${PANEL_ID} .psnppp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 10px;
  border-bottom: 1px solid ${t2.edge};
}

/* The mark, drawn rather than fetched.
   Same geometry and tokens as scripts/icon.html, built from two boxes per
   glyph: no image request, so nothing to 404 and nothing for psnprofiles.com's
   CSP to refuse, and it stays crisp at any zoom.

   Each plus is ONE element: the box is the vertical stroke, its ::before is the
   crossbar. Sized in fractional pixels because the crossbar has to sit centred
   on the arm \u2014 round it and the cross lands half a pixel off and reads as a
   smear rather than a glyph. */
#${PANEL_ID} .psnppp-mark {
  position: relative;
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
}

/* Only the PANEL's mark gets a plate of its own. The chip already IS a plate,
   and nesting one inside the other is a box in a box: it reads as a stray
   button sitting inside the status pill rather than as a wordmark. */
#${PANEL_ID} .psnppp-mark {
  border-radius: 4px;
  background:
    radial-gradient(120% 100% at 22% 8%, rgba(255,255,255,.07), rgba(255,255,255,0) 55%),
    linear-gradient(158deg, ${t2.control} 0%, ${t2.plate} 48%, ${t2.sunken} 100%);
  box-shadow:
    inset 0 0 0 1px rgba(169,214,234,.16),
    inset 0 1px 0 rgba(255,255,255,.05);
}

/* Proportions taken from scripts/icon.html rather than guessed, so the mark and
   the installed icon are the same drawing at two sizes:
     glyph pair : plate  = 0.62   (11.2px of 18)
     stroke     : arm    = 0.34   (1.8px of 5.2)
     gap        : glyph  = 0.18   (0.9px)
   The first version filled 89% of the plate and the arms ran almost to the
   edge \u2014 it read as crowded rather than as a mark with air around it. */
#${PANEL_ID} .psnppp-mark i {
  position: absolute;
  top: 6.4px;
  width: 1.8px;
  height: 5.2px;
  border-radius: 1px;
  background: linear-gradient(180deg, #ffdf72 0%, ${t2.gold} 46%, #c8960b 100%);
}
#${PANEL_ID} .psnppp-mark i::before {
  content: '';
  position: absolute;
  left: -1.7px;
  top: 1.7px;
  width: 5.2px;
  height: 1.8px;
  border-radius: 1px;
  background: inherit;
}
#${PANEL_ID} .psnppp-mark i:first-child,
#${INDICATOR_ID} .psnppp-mark i:first-child { left: 5.1px; }
#${PANEL_ID} .psnppp-mark i:last-child,
#${INDICATOR_ID} .psnppp-mark i:last-child { right: 5.1px; }

/* The chip is inline-flex with align-items:stretch, and an item with a definite
   height does not stretch \u2014 so without this the mark pins to the top edge and
   sits 6px above the label's optical centre. The margin gives it the same 8px
   inset the label already has. */
/* No mark on the chip. It is 26px of someone else's page and the rail already
   identifies it; a logo in there read as clutter at every size tried. The panel
   carries the branding, where there is room for it. */


#${PANEL_ID} .psnppp-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

/* The version sits with the wordmark rather than in the footer: it is the first
   thing anyone needs when reporting that something is wrong. */
#${PANEL_ID} .psnppp-version {
  font-family: ${TYPE.display};
  font-size: 9px;
  letter-spacing: .08em;
  color: ${t2.quiet};
  padding: 1px 5px;
  border: 1px solid ${t2.hairline};
  border-radius: 999px;
  white-space: nowrap;
}

/* Footer: two quiet links, weighted below everything actionable above them. */
#${PANEL_ID} .psnppp-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-top: 1px solid ${t2.edge};
  background: linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,.18) 100%);
}

#${PANEL_ID} .psnppp-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border: 1px solid ${t2.hairline};
  border-radius: 5px;
  background: ${t2.control};
  font-family: ${TYPE.display};
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .1em;
  text-transform: uppercase;
  transition: color 120ms ease, border-color 120ms ease, background 120ms ease;
  /* The sheet's only two !important declarations. See the header: specificity
     cannot beat an author !important, and "a { color: #06c !important }" is an
     ordinary thing for a site to ship. Blue underlined links in a graphite
     footer read as broken, not as different. */
  color: ${t2.engrave} !important;
  text-decoration: none !important;
}
#${PANEL_ID} .psnppp-link:hover {
  color: ${t2.bright} !important;
  border-color: ${t2.edge};
  background: ${t2.plate};
}
#${PANEL_ID} .psnppp-link svg { width: 11px; height: 11px; fill: currentColor; display: block; }
#${PANEL_ID} .psnppp-foot .psnppp-spacer { flex: 1 1 auto; }

#${PANEL_ID} .psnppp-title {
  font-family: ${TYPE.display};
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .14em;
  text-transform: uppercase;
  color: ${t2.engrave};
}

#${PANEL_ID} .psnppp-tabs {
  display: flex;
  gap: 0;
  border-bottom: 1px solid ${t2.edge};
}

#${PANEL_ID} .psnppp-tab {
  flex: 1 1 0;
  padding: 8px 4px;
  background: transparent;
  border: 0;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  font-family: ${TYPE.display};
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .12em;
  text-transform: uppercase;
  text-align: center;
  color: ${t2.quiet};
}

#${PANEL_ID} .psnppp-tab:hover { color: ${t2.engrave}; }

/* Deliberately NOT gold. Gold is spent once in this panel, on Save \u2014 the one
   control that writes anything. A gold tab underline competed with it and made
   "which tab am I on" look as urgent as "this is the button that commits". */
#${PANEL_ID} .psnppp-tab[aria-selected="true"] {
  color: ${t2.bright};
  border-bottom-color: ${t2.bright};
}

#${PANEL_ID} .psnppp-pane { padding: 10px; }

#${PANEL_ID} .psnppp-field { margin-bottom: 10px; }

#${PANEL_ID} .psnppp-fieldlabel {
  display: block;
  margin-bottom: 4px;
  font-family: ${TYPE.display};
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .12em;
  text-transform: uppercase;
  color: ${t2.quiet};
}

#${PANEL_ID} .psnppp-input {
  display: block;
  width: 100%;
  padding: 6px 7px;
  background: ${t2.sunken};
  border: 1px solid ${t2.edge};
  border-radius: 2px;
  font-family: ${TYPE.data};
  font-size: 11px;
  line-height: 1.4;
  color: ${t2.bright};
}

#${PANEL_ID} .psnppp-input:focus-visible {
  outline: 2px solid ${t2.platinum};
  outline-offset: 1px;
}

#${PANEL_ID} .psnppp-hint {
  margin-top: 4px;
  font-size: 11px;
  color: ${t2.quiet};
}

#${PANEL_ID} .psnppp-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 7px 0;
  border-top: 1px solid ${t2.hairline};
}

#${PANEL_ID} .psnppp-row:first-child { border-top: 0; }

#${PANEL_ID} .psnppp-rowmain {
  flex: 1 1 auto;
  min-width: 0;
  font-family: ${TYPE.data};
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: ${t2.data};
  overflow-wrap: anywhere;
}

#${PANEL_ID} .psnppp-rowmeta {
  display: block;
  font-size: 10px;
  color: ${t2.quiet};
}

#${PANEL_ID} .psnppp-empty {
  padding: 4px 0 2px;
  color: ${t2.quiet};
}

#${PANEL_ID} .psnppp-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  padding-top: 2px;
}

#${PANEL_ID} .psnppp-btn {
  padding: 5px 10px;
  background: ${t2.control};
  border: 1px solid ${t2.edge};
  border-radius: 2px;
  cursor: pointer;
  font-family: ${TYPE.display};
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .1em;
  text-transform: uppercase;
  color: ${t2.engrave};
}

#${PANEL_ID} .psnppp-btn:hover { border-color: ${t2.quiet}; color: ${t2.bright}; }

#${PANEL_ID} .psnppp-btn:focus-visible {
  outline: 2px solid ${t2.platinum};
  outline-offset: 1px;
}

#${PANEL_ID} .psnppp-btn-key { color: ${t2.gold}; border-color: ${t2.bronzeDim}; }
#${PANEL_ID} .psnppp-btn-key:hover { color: ${t2.gold}; border-color: ${t2.gold}; }

#${PANEL_ID} .psnppp-btn-danger { color: ${t2.fault}; border-color: ${t2.faultDim}; }
#${PANEL_ID} .psnppp-btn-danger:hover { color: ${t2.fault}; border-color: ${t2.fault}; }

#${PANEL_ID} .psnppp-close {
  padding: 2px 6px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 2px;
  cursor: pointer;
  font-family: ${TYPE.body};
  font-size: 14px;
  line-height: 1;
  color: ${t2.quiet};
}

#${PANEL_ID} .psnppp-close:hover { color: ${t2.bright}; }

#${PANEL_ID} .psnppp-close:focus-visible {
  outline: 2px solid ${t2.platinum};
  outline-offset: 1px;
}

#${PANEL_ID} .psnppp-message {
  padding: 8px 10px;
  border-top: 1px solid ${t2.edge};
  font-size: 11px;
  color: ${t2.engrave};
  overflow-wrap: anywhere;
}

#${PANEL_ID} .psnppp-message-error {
  color: ${t2.fault};
  background: rgba(${t2.faultRgb}, .08);
}

/* Full width, under the row it belongs to. Sitting beside the timestamp
   squeezed both into two ragged columns and put "Replace lists" \u2014 the only
   destructive control in the widget \u2014 where it read as an afterthought. */
#${PANEL_ID} .psnppp-confirm {
  flex: 1 0 100%;
  padding: 4px 0 2px;
  color: ${t2.engrave};
}

#${PANEL_ID} .psnppp-confirm .psnppp-actions { padding-top: 6px; }

`;

  // userscript/src/ui/theme-css-extras.mjs
  var t3 = TOKENS;
  var EXTRAS_CSS = `/* ---- the owner's gold icons (2026-12-03) --------------------------------
   img elements, so the page's own img rules are cleared here at id
   specificity: a site stylesheet that sets max-width, height:auto, borders or
   lazy-load opacity on every img would otherwise resize or hide these. */
#${INDICATOR_ID} .psnppp-ic,
#${PANEL_ID} .psnppp-ic {
  display: inline-block;
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  min-width: 0;
  max-width: none;
  opacity: 1;
  vertical-align: middle;
  object-fit: contain;
  image-rendering: auto;
}

#${INDICATOR_ID} .psnppp-ic { align-self: center; margin-left: 7px; }

#${INDICATOR_ID} .psnppp-spin { animation: psnppp-spin 1.1s linear infinite; }

@keyframes psnppp-spin { to { transform: rotate(360deg); } }

#${PANEL_ID} .psnppp-tab {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

#${PANEL_ID} .psnppp-tab .psnppp-ic { opacity: .5; transition: opacity .15s ease; }
#${PANEL_ID} .psnppp-tab[aria-selected="true"] .psnppp-ic,
#${PANEL_ID} .psnppp-tab:hover .psnppp-ic { opacity: 1; }

#${PANEL_ID} .psnppp-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

#${PANEL_ID} .psnppp-btn .psnppp-ic { width: 12px; height: 12px; }

#${PANEL_ID} .psnppp-stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  margin-bottom: 12px;
}

#${PANEL_ID} .psnppp-stat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 7px 4px 6px;
  background: ${t3.sunken};
  border: 1px solid ${t3.hairline};
  border-radius: 3px;
}

#${PANEL_ID} .psnppp-stat .psnppp-ic { width: 18px; height: 18px; margin-bottom: 2px; }

#${PANEL_ID} .psnppp-stat b {
  font-family: ${TYPE.data};
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: ${t3.bright};
}

#${PANEL_ID} .psnppp-stat span {
  font-family: ${TYPE.display};
  font-size: 8px;
  font-weight: 700;
  letter-spacing: .12em;
  text-transform: uppercase;
  color: ${t3.quiet};
}

#${PANEL_ID} .psnppp-row .psnppp-rowic { width: 22px; height: 22px; }

/* Shrinks before the button wraps: a long meta line used to push Restore onto
   a line of its own. The confirm still wraps under, as it is 100% wide. */
#${PANEL_ID} .psnppp-row > .psnppp-rowmain { flex: 1 1 0; }

/* The way back after a halt, so it leads the list and wears the one gold edge. */
#${PANEL_ID} .psnppp-row-server {
  padding: 7px 8px;
  margin-bottom: 4px;
  border: 1px solid ${t3.bronzeDim};
  border-radius: 3px;
  background: linear-gradient(90deg, rgba(240, 193, 23, .08), transparent);
}

#${PANEL_ID} .psnppp-row-server + .psnppp-row { border-top: 0; }

#${PANEL_ID} .psnppp-empty {
  display: flex;
  align-items: center;
  gap: 8px;
}

#${PANEL_ID} .psnppp-empty .psnppp-ic { width: 22px; height: 22px; }

/* The quality floor, not announced anywhere in the UI: a widget that animates
   through a vestibular disorder is a bug, and every transition above is
   decoration over an instant state change. */
@media (prefers-reduced-motion: reduce) {
  #${INDICATOR_ID},
  #${INDICATOR_ID} .psnppp-rail,
  #${INDICATOR_ID} .psnppp-label {
    transition: none;
  }
  #${INDICATOR_ID}.psnppp-pop .psnppp-sheen { animation: none; }
  #${INDICATOR_ID} .psnppp-spin { animation: none; }
  /* Same id+class specificity as the rule that turns the snap on, so this
     wins on being LATER in the sheet rather than needing !important \u2014 the
     same reasoning theme.mjs already documents for every other selector here. */
  #${INDICATOR_ID}.psnppp-dock-snap { transition: none; }
}

/* Narrow viewports: the plate keeps its metal and loses its width. */
@media (max-width: 420px) {
  #${INDICATOR_ID} .psnppp-label { padding: 6px 8px 6px 6px; max-width: 46vw; }
  #${PANEL_ID} { width: calc(100vw - ${EDGE_INSET_PX * 2}px); }
}
`;

  // userscript/src/ui/theme.mjs
  var STYLE_ID = "psnppp-style";
  var styled = /* @__PURE__ */ new WeakSet();
  var CSS = CHIP_CSS + PANEL_CSS + EXTRAS_CSS;
  function installStyles(doc) {
    if (!doc || styled.has(doc)) return null;
    if (doc.getElementById?.(STYLE_ID)) {
      styled.add(doc);
      return null;
    }
    const host = doc.head ?? doc.documentElement ?? doc.body;
    if (!host || typeof host.appendChild !== "function") return null;
    if (typeof doc.createElement !== "function") return null;
    const style = doc.createElement("style");
    style.id = STYLE_ID;
    style.textContent = CSS;
    host.appendChild(style);
    styled.add(doc);
    return style;
  }

  // userscript/src/ui/chip-states.mjs
  var STATES = {
    idle: { label: "Sync", tier: "locked", action: "sync", pops: false, icon: "syncing" },
    syncing: { label: "Syncing", tier: "silver", action: "sync", pops: false, icon: "syncing" },
    synced: { label: "Synced", tier: "locked", action: "sync", pops: false, icon: "synced" },
    reload: { label: "Reload page", tier: "platinum", action: "reload", pops: true, icon: "reload" },
    offline: { label: "Offline", tier: "fault", action: "sync", pops: true, icon: "offline" },
    conflict: { label: "Conflict", tier: "fault", action: "sync", pops: true, icon: "conflict" },
    unconfigured: { label: "Set up sync", tier: "bronze", action: "sync", pops: true, icon: "key" },
    // This device's lists are gone or unreadable, so the cycle refused to run
    // (sync-cycle.mjs). Its own state so the chip shows the halt, not a conflict.
    halted: { label: "Sync halted", tier: "fault", action: "sync", pops: true, icon: "halted" },
    // A userscript cannot silently self-install — that would be a security hole
    // — so this is an offer, not an update. The click opens the install page in
    // a NEW tab (see onUpdate below); it deliberately does not navigate the
    // current psnprofiles.com tab away.
    update: { label: "Update ready", tier: "gold", action: "update", pops: true, icon: "update" },
    // PSNP+ saves its lists in a shape this build does not understand, so the
    // sync cycle never runs at all (see compat.mjs). `sync` stays the action: the
    // check re-runs at the top of every cycle, so a click is the way back the
    // moment PSNP++ is updated — and a click that cannot make things worse is the
    // right thing to leave under a chip that has just refused to touch anything.
    incompatible: { label: "Sync paused", tier: "fault", action: "sync", pops: true, icon: "incompatible" },
    // A localStorage write threw — almost always a full quota (see
    // storage-guard.mjs). The page is now showing a change that is NOT in storage,
    // and storage is what the sync cycle reads, so this is the one state that says
    // the data itself is untrustworthy rather than reporting on data we trust.
    // `sync` stays the action: a cycle re-reads storage and re-reports, which is
    // the only useful thing a click can do about a quota this script cannot free.
    storage: { label: "Save failed", tier: "fault", action: "sync", pops: true, icon: "warning" }
  };
  var CLICK_HINT = {
    sync: "click to sync now, right-click for settings.",
    reload: "click to reload the page, right-click for settings.",
    update: "click to install the update, right-click for settings."
  };

  // userscript/src/ui/chip-geometry.mjs
  var EDGE_MARGIN = 8;
  var DRAG_THRESHOLD_PX = 4;
  var RESIZE_SETTLE_MS = 120;
  var FALLBACK_SIZE = CHIP_FALLBACK_SIZE;
  var finiteOr = (value, fallback) => Number.isFinite(value) ? value : fallback;
  function clampAxis(value, size, view, margin = EDGE_MARGIN) {
    const furthest = Math.max(margin, finiteOr(view, 0) - Math.max(0, finiteOr(size, 0)) - margin);
    return Math.min(Math.max(finiteOr(value, margin), margin), furthest);
  }
  function clampToViewport(position, size, viewport, margin = EDGE_MARGIN) {
    return {
      left: clampAxis(position?.left, finiteOr(size?.width, FALLBACK_SIZE.width), viewport?.width, margin),
      top: clampAxis(position?.top, finiteOr(size?.height, FALLBACK_SIZE.height), viewport?.height, margin)
    };
  }
  function isUsablePosition(position) {
    return position != null && typeof position === "object" && Number.isFinite(position.left) && Number.isFinite(position.top);
  }
  function isDockSide(value) {
    return value === "left" || value === "right";
  }
  function sideFor(left, width, viewWidth) {
    const view = finiteOr(viewWidth, 0);
    const distLeft = Math.max(0, finiteOr(left, 0));
    const distRight = view - distLeft - Math.max(0, finiteOr(width, 0));
    return distRight < distLeft ? "right" : "left";
  }
  function dockedLeft(side, width, viewWidth, inset = EDGE_INSET_PX) {
    const view = finiteOr(viewWidth, 0);
    return side === "right" ? clampAxis(view, width, view, inset) : clampAxis(-view, width, view, inset);
  }

  // userscript/src/ui/indicator.mjs
  var readPosition = async () => {
    const stored = await GM.getValue(POSITION_KEY, null);
    if (typeof stored === "string") {
      try {
        return JSON.parse(stored);
      } catch {
        return null;
      }
    }
    return stored;
  };
  var writePosition = async (position) => GM.setValue(POSITION_KEY, position);
  function createIndicator({
    onSyncNow,
    onSettings,
    onReload,
    onUpdate,
    loadPosition = readPosition,
    savePosition = writePosition,
    onPositionError = (error) => console.error("[psnppp] chip position:", error)
  } = {}) {
    installStyles(document);
    const element = document.createElement("div");
    element.id = INDICATOR_ID;
    element.setAttribute("role", "button");
    element.setAttribute("tabindex", "0");
    const rail = document.createElement("span");
    rail.className = "psnppp-rail";
    rail.setAttribute("aria-hidden", "true");
    element.appendChild(rail);
    const icon = makeIcon(document, STATES.idle.icon);
    element.appendChild(icon);
    const label = document.createElement("span");
    label.className = "psnppp-label";
    element.appendChild(label);
    const sheen = document.createElement("span");
    sheen.className = "psnppp-sheen";
    sheen.setAttribute("aria-hidden", "true");
    element.appendChild(sheen);
    let current = STATES.idle;
    let panelOpen = false;
    let snapping = false;
    let popping = false;
    const paintClasses = (pop = popping) => {
      popping = pop;
      element.className = [
        `psnppp-tier-${current.tier}`,
        popping ? "psnppp-pop" : "",
        panelOpen ? "psnppp-open" : "",
        snapping ? "psnppp-dock-snap" : ""
      ].filter(Boolean).join(" ");
    };
    const viewport = () => ({
      width: globalThis.window?.innerWidth ?? 0,
      height: globalThis.window?.innerHeight ?? 0
    });
    const rectOf = () => typeof element.getBoundingClientRect === "function" ? element.getBoundingClientRect() : null;
    const measure = () => {
      const rect = rectOf();
      return {
        width: rect?.width || element.offsetWidth || FALLBACK_SIZE.width,
        height: rect?.height || element.offsetHeight || FALLBACK_SIZE.height
      };
    };
    let position = null;
    let dockSide = "right";
    function apply(next) {
      position = next;
      element.style.left = `${next.left}px`;
      element.style.top = `${next.top}px`;
      element.style.right = "auto";
      element.style.bottom = "auto";
    }
    const place = (candidate, size = measure()) => apply(clampToViewport(candidate, size, viewport()));
    function applyDocked(side, top, size = measure()) {
      dockSide = isDockSide(side) ? side : "right";
      const view = viewport();
      apply({
        left: dockedLeft(dockSide, finiteOr(size?.width, FALLBACK_SIZE.width), view.width),
        top: clampAxis(top, finiteOr(size?.height, FALLBACK_SIZE.height), view.height, EDGE_MARGIN)
      });
      return position;
    }
    const persist = () => {
      if (position == null) return;
      try {
        Promise.resolve(savePosition({ ...position, side: dockSide })).catch(onPositionError);
      } catch (error) {
        onPositionError(error);
      }
    };
    async function restorePosition() {
      try {
        const stored = await loadPosition();
        if (!isUsablePosition(stored)) return null;
        const size = measure();
        const side = isDockSide(stored.side) ? stored.side : sideFor(stored.left, finiteOr(size.width, FALLBACK_SIZE.width), viewport().width);
        const corrected = applyDocked(side, stored.top, size);
        if (corrected.left !== stored.left || corrected.top !== stored.top || side !== stored.side) {
          persist();
        }
        return corrected;
      } catch (error) {
        onPositionError(error);
        return null;
      }
    }
    function handleResize() {
      if (position == null) return;
      const before = position;
      applyDocked(dockSide, position.top);
      if (position.left !== before.left || position.top !== before.top) persist();
    }
    let resizeTimer = null;
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        handleResize();
      }, RESIZE_SETTLE_MS);
    };
    globalThis.window?.addEventListener?.("resize", onResize);
    let drag = null;
    let suppressClick = false;
    const onPointerDown = (event) => {
      if ((event.button ?? 0) !== 0) return;
      suppressClick = false;
      const size = measure();
      const rect = rectOf();
      const start2 = position ?? clampToViewport({ left: rect?.left ?? 0, top: rect?.top ?? 0 }, size, viewport());
      drag = {
        pointerId: event.pointerId,
        originX: event.clientX ?? 0,
        originY: event.clientY ?? 0,
        startLeft: start2.left,
        startTop: start2.top,
        // Measured once here and reused for the whole gesture. The chip cannot
        // change size while it is being dragged, and re-measuring per move forced
        // a synchronous layout at pointer frequency (120Hz+) on a page we do not
        // own — write, read, write, every single move event.
        size,
        moved: false
      };
    };
    const takeCapture = (pointerId) => {
      try {
        element.setPointerCapture?.(pointerId);
      } catch {
      }
    };
    const onPointerMove = (event) => {
      if (drag == null || event.pointerId != null && event.pointerId !== drag.pointerId) return;
      const dx = (event.clientX ?? 0) - drag.originX;
      const dy = (event.clientY ?? 0) - drag.originY;
      if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      if (!drag.moved) takeCapture(drag.pointerId);
      drag.moved = true;
      place({ left: drag.startLeft + dx, top: drag.startTop + dy }, drag.size);
    };
    let snapTimer = null;
    function snapToNearestSide(size) {
      const side = sideFor(position?.left ?? 0, finiteOr(size?.width, FALLBACK_SIZE.width), viewport().width);
      snapping = true;
      paintClasses();
      applyDocked(side, position?.top ?? 0, size);
      persist();
      clearTimeout(snapTimer);
      snapTimer = setTimeout(() => {
        snapping = false;
        paintClasses();
      }, DOCK_SNAP_MS);
    }
    const endDrag = (event, { commit = true } = {}) => {
      if (drag == null || event?.pointerId != null && event.pointerId !== drag.pointerId) return;
      const { moved, pointerId, size } = drag;
      drag = null;
      try {
        element.releasePointerCapture?.(pointerId);
      } catch {
      }
      if (!commit || !moved) return;
      suppressClick = true;
      snapToNearestSide(size);
    };
    const onPointerUp = endDrag;
    const onPointerCancel = (event) => endDrag(event, { commit: false });
    const onContextMenu = (event) => {
      event.preventDefault?.();
      onSettings();
    };
    const SURFACE_EVENTS = [
      ["pointerdown", onPointerDown],
      ["pointermove", onPointerMove],
      ["pointerup", onPointerUp],
      ["pointercancel", onPointerCancel],
      ["contextmenu", onContextMenu]
    ];
    const bindDrag = (target) => {
      for (const [type, handler] of SURFACE_EVENTS) target.addEventListener?.(type, handler);
    };
    const unbindDrag = (target) => {
      for (const [type, handler] of SURFACE_EVENTS) target.removeEventListener?.(type, handler);
    };
    bindDrag(element);
    const activate = () => {
      if (current.action === "reload") onReload();
      else if (current.action === "update") onUpdate();
      else onSyncNow();
    };
    element.addEventListener("click", () => {
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      activate();
    });
    element.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
      event.preventDefault?.();
      activate();
    });
    function setState(state, detail = "") {
      const name = typeof state === "string" ? state : "";
      const text = typeof detail === "string" ? detail : "";
      const style = Object.hasOwn(STATES, name) ? STATES[name] : STATES.idle;
      const arrived = style.tier !== current.tier;
      const pop = style.pops && arrived;
      current = style;
      if (pop) {
        paintClasses(false);
        void element.offsetWidth;
      }
      paintClasses(pop);
      label.textContent = style.label;
      setIcon(icon, style.icon);
      icon.className = style === STATES.syncing ? "psnppp-ic psnppp-spin" : "psnppp-ic";
      const hint = CLICK_HINT[style.action] ?? CLICK_HINT.sync;
      const title = text ? `PSNP++ \u2014 ${text}
${hint[0].toUpperCase()}${hint.slice(1)}` : `PSNP++ \u2014 ${hint}`;
      element.title = title;
      element.setAttribute("aria-label", title.replace(/\n/g, " "));
    }
    function setPanelOpen(open) {
      panelOpen = Boolean(open);
      paintClasses();
    }
    setState("idle");
    return {
      element,
      setState,
      setPanelOpen,
      restorePosition,
      handleResize,
      /**
       * Release every listener and timer this installed.
       *
       * Nothing in the userscript calls this — the chip lives as long as the page
       * does. It exists because the resize listener is on `window`, which outlives
       * the chip: a test that builds a chip per case was leaving one behind on
       * every one of them, all still firing, all still measuring detached
       * elements. A widget that cannot be taken down is a leak waiting for a
       * caller.
       */
      destroy() {
        try {
          globalThis.window?.removeEventListener?.("resize", onResize);
          unbindDrag(element);
          clearTimeout(resizeTimer);
          clearTimeout(snapTimer);
        } catch (error) {
          onPositionError(error);
        }
      },
      /** Where the chip is, or null while it still sits in its default corner. */
      getPosition: () => position == null ? null : { ...position },
      /**
       * Which edge the chip is docked to — 'left' or 'right', always. Defaults
       * to 'right' before the first drag or restore, matching the CSS corner
       * the chip actually sits in until then, so the panel always has a real
       * side to open away from instead of a third "unknown" case to handle.
       */
      getSide: () => dockSide
    };
  }

  // userscript/src/ui/panel-text.mjs
  function describeFailure(error, fallback) {
    try {
      const text = typeof error?.message === "string" && error.message ? error.message : String(error);
      return text && text !== "null" && text !== "undefined" && text !== "[object Object]" ? `${fallback}: ${text}` : `${fallback}.`;
    } catch {
      return `${fallback}.`;
    }
  }
  var stamp = (at) => {
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? "unknown time" : date.toLocaleString();
  };
  var countOf2 = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  function sinceLabel(at, now = Date.now()) {
    if (at == null || !Number.isFinite(Number(at))) return "\u2014";
    const minutes = Math.floor(Math.max(0, now - Number(at)) / 6e4);
    if (minutes < 1) return "now";
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
  }

  // userscript/src/storage/server-copy.mjs
  var SERVER_COPY_ID = "server";
  function parsesToArray(raw) {
    try {
      return Array.isArray(JSON.parse(raw));
    } catch {
      return false;
    }
  }
  async function restoreServerCopy({ storage, client, saveBackup: saveBackup2, setValue, now = Date.now() }) {
    const { revision, doc } = await client.getState();
    const lists = fromDoc(doc);
    if (lists.length === 0) throw new Error("The server has no lists to restore");
    const raw = storage.getItem(LISTS_KEY);
    if (raw != null) {
      if (parsesToArray(raw)) {
        await saveBackup2(readSyncable(storage).syncable, now);
      } else {
        await setValue(UNREADABLE_KEY, raw);
      }
    }
    writeSyncable(storage, lists);
    return { revision, lists };
  }

  // userscript/src/ui/panel.mjs
  var TABS = [
    { name: "sync", label: "Sync", icon: "sync-tab" },
    { name: "backups", label: "Backups", icon: "backups-tab" }
  ];
  function createSettingsPanel({
    doc = globalThis.document,
    anchor = null,
    // Which edge the chip is docked to. Defaults 'right' to match the CSS
    // corner the chip sits in before it has ever been dragged (see
    // indicator.mjs's getSide) — that is also the one case `anchor` can be
    // non-null while genuinely undocked, so the default has to agree with it.
    side = "right",
    config = { endpoint: "", key: "" },
    backups = [],
    // Lead the Backups tab with a row that restores the server's lists, the way
    // back when this device's own are gone (2026-12-03). Only when a key is set.
    serverCopy = false,
    // The Sync tab's stats row: {syncedAt, revision, lists, games} for this
    // device, or null to leave the row out (2026-12-03).
    stats = null,
    // Injected so the stats row's "5m ago" is testable.
    now = Date.now(),
    // Refusing defaults, not permissive ones. An unwired panel must not report a
    // saved credential or a completed restore.
    onSave = async () => ({ ok: false, message: "Settings are not wired up." }),
    onRestore = async () => ({ ok: false, message: "Restore is not wired up." }),
    onClose = () => {
    },
    // The server's own revision history, newest first: [{revision, updatedAt, size}].
    // Empty when the server could not be reached — the panel must still open.
    // Why it is empty, when that is not simply "there is none".
    // Shown beside the wordmark. Passed in rather than read here so the panel
    // stays free of GM_info and keeps rendering in node under the test runner.
    version = null
  } = {}) {
    const make = (tag2, className, text) => {
      const node = doc.createElement(tag2);
      if (className) node.className = className;
      if (text != null) node.textContent = text;
      return node;
    };
    const tag = (node, value) => {
      node.setAttribute("data-psnppp", value);
      return node;
    };
    const show = (node, visible) => {
      node.hidden = !visible;
      node.style.display = visible ? "" : "none";
    };
    const withIcon = (node, icon, text) => {
      node.appendChild(makeIcon(doc, icon));
      node.appendChild(make("span", null, text));
      return node;
    };
    const element = make("div");
    element.id = PANEL_ID;
    element.setAttribute("role", "dialog");
    element.setAttribute("aria-label", "PSNP++ settings");
    const head = make("div", "psnppp-head");
    const brand = make("div", "psnppp-brand");
    const mark = tag(make("span", "psnppp-mark"), "mark");
    mark.setAttribute("aria-hidden", "true");
    mark.appendChild(make("i"));
    mark.appendChild(make("i"));
    brand.appendChild(mark);
    brand.appendChild(make("span", "psnppp-title", "PSNP++"));
    if (version) brand.appendChild(tag(make("span", "psnppp-version", `v${version}`), "version"));
    head.appendChild(brand);
    const closeButton = tag(make("button", "psnppp-close", "\xD7"), "close");
    closeButton.setAttribute("type", "button");
    closeButton.setAttribute("aria-label", "Close settings");
    closeButton.addEventListener("click", () => close());
    head.appendChild(closeButton);
    element.appendChild(head);
    const tabBar = make("div", "psnppp-tabs");
    tabBar.setAttribute("role", "tablist");
    const tabButtons = /* @__PURE__ */ new Map();
    const panes = /* @__PURE__ */ new Map();
    for (const { name, label, icon } of TABS) {
      const button = tag(withIcon(make("button", "psnppp-tab"), icon, label), `tab-${name}`);
      button.setAttribute("type", "button");
      button.setAttribute("role", "tab");
      button.addEventListener("click", () => selectTab(name));
      tabBar.appendChild(button);
      tabButtons.set(name, button);
    }
    element.appendChild(tabBar);
    const syncPane = tag(make("div", "psnppp-pane"), "pane-sync");
    if (stats) {
      const row = tag(make("div", "psnppp-stats"), "stats");
      const cells = [
        ["last-sync", sinceLabel(stats.syncedAt, now), "Synced"],
        ["revision", stats.revision == null ? "\u2014" : String(stats.revision), "Revision"],
        ["lists", String(Number(stats.lists) || 0), "Lists"],
        ["games", String(Number(stats.games) || 0), "Games"]
      ];
      for (const [icon, value, caption] of cells) {
        const cell = tag(make("div", "psnppp-stat"), "stat");
        cell.appendChild(makeIcon(doc, icon));
        cell.appendChild(tag(make("b", null, value), "stat-value"));
        cell.appendChild(make("span", null, caption));
        row.appendChild(cell);
      }
      syncPane.appendChild(row);
    }
    const endpointField = make("div", "psnppp-field");
    const endpointLabel = make("label", "psnppp-fieldlabel", "Endpoint");
    endpointLabel.setAttribute("for", "psnppp-endpoint");
    endpointField.appendChild(endpointLabel);
    const endpointInput = tag(make("input", "psnppp-input"), "endpoint");
    endpointInput.id = "psnppp-endpoint";
    endpointInput.setAttribute("type", "text");
    endpointInput.setAttribute("spellcheck", "false");
    endpointInput.setAttribute("autocomplete", "off");
    endpointInput.value = config?.endpoint ?? "";
    endpointField.appendChild(endpointInput);
    syncPane.appendChild(endpointField);
    const keyField = make("div", "psnppp-field");
    const keyLabel = make("label", "psnppp-fieldlabel", "Sync key");
    keyLabel.setAttribute("for", "psnppp-key");
    keyField.appendChild(keyLabel);
    const keyInput = tag(make("input", "psnppp-input"), "key");
    keyInput.id = "psnppp-key";
    keyInput.setAttribute("type", "password");
    keyInput.setAttribute("autocomplete", "off");
    keyInput.value = "";
    keyField.appendChild(keyInput);
    keyField.appendChild(tag(make("div", "psnppp-hint", describeStoredKey(config?.key)), "keyhint"));
    syncPane.appendChild(keyField);
    const syncActions = make("div", "psnppp-actions");
    const cancelButton = tag(make("button", "psnppp-btn", "Cancel"), "cancel");
    cancelButton.setAttribute("type", "button");
    cancelButton.addEventListener("click", () => close());
    syncActions.appendChild(cancelButton);
    const saveButton = tag(withIcon(make("button", "psnppp-btn psnppp-btn-key"), "save", "Save"), "save");
    saveButton.setAttribute("type", "button");
    saveButton.addEventListener("click", () => {
      submit().catch((error) => {
        showMessage(describeFailure(error, "Could not save your settings"), { error: true });
      });
    });
    syncActions.appendChild(saveButton);
    syncPane.appendChild(syncActions);
    element.appendChild(syncPane);
    panes.set("sync", syncPane);
    const backupsPane = tag(make("div", "psnppp-pane"), "pane-backups");
    if (serverCopy) {
      backupsPane.appendChild(backupRow({ id: "server", server: true }));
    }
    if (backups.length === 0) {
      backupsPane.appendChild(
        tag(
          withIcon(
            make("div", "psnppp-empty"),
            "empty",
            "No backups yet. One is taken each day, and before any merge that would remove something."
          ),
          "backups-empty"
        )
      );
    } else {
      for (const entry of backups) {
        backupsPane.appendChild(backupRow(entry));
      }
    }
    element.appendChild(backupsPane);
    panes.set("backups", backupsPane);
    function backupRow(entry) {
      const row = tag(make("div", entry?.server ? "psnppp-row psnppp-row-server" : "psnppp-row"), "backup-row");
      row.appendChild(makeIcon(doc, entry?.server ? "server-copy" : "daily-backup", "psnppp-ic psnppp-rowic"));
      const main = make("div", "psnppp-rowmain", entry?.server ? "Server copy" : stamp(entry?.at));
      main.appendChild(
        tag(
          make(
            "span",
            "psnppp-rowmeta",
            entry?.server ? "on your sync server" : countOf2(Number(entry?.listCount) || 0, "list")
          ),
          "backup-count"
        )
      );
      row.appendChild(main);
      const restoreButton = tag(withIcon(make("button", "psnppp-btn"), "restore", "Restore"), "restore");
      restoreButton.setAttribute("type", "button");
      row.appendChild(restoreButton);
      const confirm = tag(make("div", "psnppp-confirm"), "backup-confirm");
      confirm.appendChild(
        make(
          "div",
          null,
          entry?.server ? "Replace your lists with the server copy?" : "Replace your lists with this backup?"
        )
      );
      const confirmActions = make("div", "psnppp-actions");
      const keepButton = tag(make("button", "psnppp-btn", "Keep mine"), "restore-cancel");
      keepButton.setAttribute("type", "button");
      keepButton.addEventListener("click", () => {
        show(confirm, false);
        show(restoreButton, true);
      });
      confirmActions.appendChild(keepButton);
      const goButton = tag(make("button", "psnppp-btn psnppp-btn-danger", "Replace lists"), "restore-confirm");
      goButton.setAttribute("type", "button");
      goButton.addEventListener("click", () => {
        runRestore(entry?.id, goButton).catch((error) => {
          goButton.disabled = false;
          showMessage(describeFailure(error, "Could not restore that backup"), { error: true });
        });
      });
      confirmActions.appendChild(goButton);
      confirm.appendChild(confirmActions);
      show(confirm, false);
      row.appendChild(confirm);
      restoreButton.addEventListener("click", () => {
        show(restoreButton, false);
        show(confirm, true);
        position();
      });
      return row;
    }
    const message = tag(make("div", "psnppp-message"), "message");
    show(message, false);
    element.appendChild(message);
    const foot = make("div", "psnppp-foot");
    const link = (href, label, svgPath, key) => {
      const node = tag(make("a", "psnppp-link"), key);
      node.setAttribute("href", href);
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
      const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("aria-hidden", "true");
      const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", svgPath);
      svg.appendChild(path);
      node.appendChild(svg);
      node.appendChild(make("span", null, label));
      node.addEventListener("click", (event) => event.stopPropagation());
      return node;
    };
    const GLOBE = "M8 0a8 8 0 100 16A8 8 0 008 0zM6.6 1.6a10.8 10.8 0 00-1.3 3.2H2.9a6.6 6.6 0 013.7-3.2zM2.2 6.2h2.9a15 15 0 000 3.6H2.2a6.6 6.6 0 010-3.6zm.7 5h2.4a10.8 10.8 0 001.3 3.2 6.6 6.6 0 01-3.7-3.2zM8 14.6c-.7-.7-1.3-1.9-1.6-3.4h3.2c-.3 1.5-.9 2.7-1.6 3.4zm1.8-4.8H6.2a13.6 13.6 0 010-3.6h3.6a13.6 13.6 0 010 3.6zM8 1.4c.7.7 1.3 1.9 1.6 3.4H6.4C6.7 3.3 7.3 2.1 8 1.4zm1.4.2a6.6 6.6 0 013.7 3.2h-2.4a10.8 10.8 0 00-1.3-3.2zm1.5 4.6h2.9a6.6 6.6 0 010 3.6h-2.9a15 15 0 000-3.6zm-.2 5h2.4a6.6 6.6 0 01-3.7 3.2 10.8 10.8 0 001.3-3.2z";
    const GITHUB = "M8 0C3.6 0 0 3.6 0 8a8 8 0 005.5 7.6c.4.1.5-.2.5-.4v-1.4c-2.2.5-2.7-1-2.7-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.2 1.9.9 2.4.7.1-.5.3-.9.5-1.1-1.8-.2-3.6-.9-3.6-4 0-.9.3-1.6.8-2.1-.1-.2-.4-1 .1-2.1 0 0 .7-.2 2.2.8a7.5 7.5 0 014 0c1.5-1 2.2-.8 2.2-.8.5 1.1.2 1.9.1 2.1.5.5.8 1.2.8 2.1 0 3.1-1.8 3.8-3.6 4 .3.3.6.8.6 1.6v2.2c0 .2.1.5.5.4A8 8 0 0016 8c0-4.4-3.6-8-8-8z";
    foot.appendChild(link("https://trippixn.com", "trippixn.com", GLOBE, "link-site"));
    foot.appendChild(make("span", "psnppp-spacer"));
    foot.appendChild(link("https://github.com/trippixn963/PSNPPlusPlus", "GitHub", GITHUB, "link-repo"));
    element.appendChild(foot);
    function showMessage(text, { error = false } = {}) {
      message.textContent = text;
      message.className = error ? "psnppp-message psnppp-message-error" : "psnppp-message";
      message.setAttribute("role", error ? "alert" : "status");
      show(message, Boolean(text));
    }
    function clearMessage() {
      showMessage("");
    }
    let currentTab = null;
    function selectTab(name) {
      if (!panes.has(name) || name === currentTab) return;
      currentTab = name;
      for (const [key, pane] of panes) show(pane, key === name);
      for (const [key, button] of tabButtons) {
        button.setAttribute("aria-selected", key === name ? "true" : "false");
        button.setAttribute("tabindex", key === name ? "0" : "-1");
      }
      position();
    }
    async function submit() {
      clearMessage();
      const result = await onSave({ endpoint: endpointInput.value, key: keyInput.value });
      if (!result || result.ok !== true) {
        showMessage(result?.message ?? "Could not save your settings.", { error: true });
        return;
      }
      close();
    }
    async function runRestore(id, button) {
      clearMessage();
      button.disabled = true;
      const result = await onRestore(id);
      if (!result || result.ok !== true) {
        button.disabled = false;
        showMessage(result?.message ?? "Could not restore that backup.", { error: true });
        return;
      }
      showMessage(result.message ?? "Backup restored.");
    }
    let closed = false;
    let detachOutside = () => {
    };
    function close() {
      if (closed) return;
      closed = true;
      try {
        detachOutside();
      } catch {
      }
      try {
        element.remove?.();
      } catch (error) {
        console.error("[psnppp] could not remove the settings panel:", error);
      }
      try {
        onClose();
      } catch (error) {
        console.error("[psnppp] settings panel onClose failed:", error);
      }
    }
    element.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" && event.key !== "Esc") return;
      event.stopPropagation?.();
      close();
    });
    detachOutside = (() => {
      const onOutsidePointerDown = (event) => {
        const target = event?.target ?? null;
        if (target == null) return;
        if (element.contains?.(target)) return;
        if (anchor?.contains?.(target)) return;
        close();
      };
      doc.addEventListener?.("pointerdown", onOutsidePointerDown, true);
      return () => doc.removeEventListener?.("pointerdown", onOutsidePointerDown, true);
    })();
    selectTab(TABS[0].name);
    position();
    function position() {
      const view = {
        width: globalThis.window?.innerWidth ?? 0,
        height: globalThis.window?.innerHeight ?? 0
      };
      const rect = typeof anchor?.getBoundingClientRect === "function" ? anchor.getBoundingClientRect() : null;
      if (!rect || !view.width || !view.height) {
        element.style.right = `${EDGE_INSET_PX}px`;
        element.style.bottom = `${EDGE_INSET_PX * 2 + CHIP_FALLBACK_SIZE.height}px`;
        return;
      }
      const width = Math.min(PANEL_WIDTH_PX, Math.max(0, view.width - EDGE_INSET_PX * 2));
      const isDockedLeft = side === "left";
      const desiredLeft = isDockedLeft ? rect.right + EDGE_INSET_PX : rect.left - width - EDGE_INSET_PX;
      element.style.left = `${clampAxis(desiredLeft, width, view.width, EDGE_INSET_PX)}px`;
      element.style.right = "auto";
      const measured = [element.offsetHeight, element.getBoundingClientRect?.()?.height].find(
        (value) => Number.isFinite(value) && value > 0
      );
      const height = measured ?? 0;
      element.style.top = `${Math.round(clampAxis(rect.top, height, view.height, EDGE_INSET_PX))}px`;
      element.style.bottom = "auto";
    }
    return { element, close, showMessage, reposition: position };
  }

  // userscript/src/ui/update-check.mjs
  var THROTTLE_MS = 30 * 60 * 1e3;
  var REQUEST_TIMEOUT_MS2 = 8e3;
  function parseVersion(metaText) {
    if (typeof metaText !== "string") return null;
    const match = metaText.match(/@version\s+(\S+)/);
    if (!match) return null;
    const version = match[1];
    return /^\d+(\.\d+)*$/.test(version) ? version : null;
  }
  function isNewer(latest, current) {
    const segments = (value) => String(value ?? "").split(".").map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
    const a = segments(latest);
    const b = segments(current);
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i += 1) {
      const av = a[i] ?? 0;
      const bv = b[i] ?? 0;
      if (av !== bv) return av > bv;
    }
    return false;
  }
  async function checkForUpdate({
    currentVersion,
    metaUrl,
    request = gmRequest,
    now = Date.now(),
    loadState,
    saveState
  }) {
    let state = null;
    try {
      state = await loadState();
    } catch {
      state = null;
    }
    if (state && typeof state.checkedAt === "number" && now - state.checkedAt < THROTTLE_MS) {
      const cached = state.latest ?? null;
      return { available: cached != null && isNewer(cached, currentVersion), latest: cached };
    }
    let result = { available: false, latest: null };
    try {
      const response = await request({ method: "GET", url: metaUrl, timeout: REQUEST_TIMEOUT_MS2 });
      if (response && response.status === 200) {
        const latest = parseVersion(response.responseText);
        if (latest != null) {
          result = { available: isNewer(latest, currentVersion), latest };
        }
      }
    } catch {
    }
    try {
      await saveState({ checkedAt: now, latest: result.latest });
    } catch {
    }
    return result;
  }
  var UPDATE_META_URL = "https://trippixn.com/psnppp.meta.js";
  var UPDATE_INSTALL_URL = "https://trippixn.com/psnppp.user.js";
  var loadUpdateState = () => GM.getValue(UPDATE_STATE_KEY, null);
  var saveUpdateState = (state) => GM.setValue(UPDATE_STATE_KEY, state);
  function currentScriptVersion() {
    return typeof GM_info !== "undefined" && GM_info?.script?.version || null;
  }

  // userscript/src/ui/settings.mjs
  var RESTORE_LOG_WAIT_MS = 1500;
  async function confirmAdoptions(adoptions) {
    const names = adoptions.map((a) => `\u2022 ${a.name}`).join("\n");
    return window.confirm(
      `PSNP++ found lists on the server with the same names as lists on this device:

${names}

Link them so they stay in sync? Choose Cancel to keep them separate.`
    );
  }
  var activePanel = null;
  var PENDING_PANEL = { close() {
  } };
  async function restoreFromServer(config) {
    try {
      const client = createSyncClient({ ...config, request: gmRequest });
      const { revision, lists } = await restoreServerCopy({
        storage: window.localStorage,
        client,
        saveBackup,
        setValue: (key, value) => GM.setValue(key, value)
      });
      await sendTreeWithin(
        {
          endpoint: config.endpoint,
          key: config.key,
          device: currentDevice(),
          title: "Server Copy Restored",
          items: [
            ["Revision", revision],
            ["Lists", lists.length],
            ["Games", countGames(lists)]
          ],
          emoji: "\u267B\uFE0F"
        },
        RESTORE_LOG_WAIT_MS
      );
      window.location.reload();
      return { ok: true, message: "Server copy restored. Reloading." };
    } catch (error) {
      console.error("[psnppp] could not restore the server copy:", error);
      const message = describeFailure(error, "Could not restore the server copy");
      createTreeLog({ endpoint: config.endpoint, key: config.key, device: currentDevice() })(
        "Server Copy Restore Failed",
        [["Error", message]],
        "\u274C"
      );
      return { ok: false, message };
    }
  }
  async function openSettings({ chip = null } = {}) {
    let panel = null;
    let mounted = false;
    try {
      if (activePanel) {
        const open = activePanel;
        activePanel = null;
        open.close();
        return;
      }
      activePanel = PENDING_PANEL;
      const [backups, config, loadError] = await loadPanelData();
      const stats = await loadStats(window.localStorage, (key, fallback) => GM.getValue(key, fallback));
      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          activePanel = null;
          try {
            chip?.setPanelOpen?.(false);
          } catch (error) {
            console.error("[psnppp] could not un-mark the chip:", error);
          }
          resolve();
        };
        panel = createSettingsPanel({
          // Without this the version pill never renders on a real install: the
          // panel defaults it to null and only the tests were passing one.
          version: currentScriptVersion(),
          anchor: chip?.element ?? null,
          side: chip?.getSide?.() ?? "right",
          config,
          backups,
          // Only with a key: without one there is no server to read from.
          serverCopy: Boolean(config.key),
          stats,
          onSave: async ({ endpoint, key }) => {
            try {
              return await applyConfig({ endpoint, key });
            } catch (error) {
              console.error("[psnppp] could not save settings:", error);
              return { ok: false, message: describeFailure(error, "Could not save your settings") };
            }
          },
          onRestore: async (id) => {
            if (id === SERVER_COPY_ID) return restoreFromServer(config);
            try {
              const restored = await restoreBackup(id);
              const { syncable: currentLists } = readSyncable(window.localStorage);
              await saveBackup(currentLists, Date.now(), { protect: id });
              writeSyncable(window.localStorage, restored);
              await sendTreeWithin(
                {
                  endpoint: config.endpoint,
                  key: config.key,
                  device: currentDevice(),
                  title: "Backup Restored",
                  items: restoreLogRows(id, restored),
                  emoji: "\u267B\uFE0F"
                },
                RESTORE_LOG_WAIT_MS
              );
              window.location.reload();
              return { ok: true, message: "Backup restored. Reloading." };
            } catch (error) {
              console.error("[psnppp] could not restore a backup:", error);
              const message = describeFailure(error, "Could not restore that backup");
              createTreeLog({ endpoint: config.endpoint, key: config.key, device: currentDevice() })(
                "Backup Restore Failed",
                [
                  ["Backup", id],
                  ["Error", message]
                ],
                "\u274C"
              );
              return { ok: false, message };
            }
          },
          onClose: finish
        });
        activePanel = panel;
        chip?.setPanelOpen?.(true);
        document.body.appendChild(panel.element);
        panel.reposition();
        mounted = true;
        if (loadError) panel.showMessage(loadError, { error: true });
      });
    } catch (error) {
      console.error("[psnppp] settings failed:", error);
      if (mounted && panel) {
        panel.showMessage(describeFailure(error, "Settings failed"), { error: true });
        return;
      }
      activePanel = null;
      chip?.setPanelOpen?.(false);
      window.alert(`PSNP++ \u2014 ${describeFailure(error, "settings failed")}`);
    }
  }
  async function loadPanelData() {
    const [backups, config] = await Promise.allSettled([listBackups(), loadConfig()]);
    const failures = [backups, config].filter((result) => result.status === "rejected").map((result) => describeFailure(result.reason, "Could not read your saved settings"));
    const settings = config.status === "fulfilled" ? config.value : { endpoint: DEFAULT_ENDPOINT, key: "" };
    return [backups.status === "fulfilled" ? backups.value : [], settings, failures[0] ?? ""];
  }
  async function handleSyncNowClick({ loadConfig: loadConfig2, openSettings: openSettings2, sync }) {
    const config = await loadConfig2();
    if (!config.key) {
      await openSettings2();
      return;
    }
    await sync();
  }
  async function loadStats(storage, getValue) {
    let last = {};
    try {
      last = JSON.parse(await getValue(LAST_SYNC_KEY, "null")) ?? {};
    } catch (error) {
      console.error("[psnppp] could not read the last sync time:", error);
    }
    let lists = [];
    try {
      lists = readSyncable(storage).syncable;
    } catch (error) {
      console.error("[psnppp] could not count the lists:", error);
    }
    return {
      syncedAt: Number.isFinite(last.at) ? last.at : null,
      revision: Number.isFinite(last.revision) ? last.revision : null,
      lists: lists.length,
      games: countGames(lists)
    };
  }

  // userscript/src/main.mjs
  var CHANGE_DEBOUNCE_MS = 3e3;
  async function start() {
    try {
      await migrateGmStorage();
    } catch (error) {
      console.error("[psnppp] GM storage migration failed:", error);
    }
    let indicator;
    const settings = () => openSettings({ chip: indicator });
    indicator = createIndicator({
      onSyncNow: () => {
        void handleSyncNowClick({ loadConfig, openSettings: settings, sync });
      },
      onSettings: async () => {
        await settings();
        void sync();
      },
      // Only ever reached from the `reload` state, i.e. after a cycle that
      // actually wrote to localStorage behind an already-drawn PSNP+ list view.
      // Never automatic — the user asks for it by clicking the chip that says so.
      onReload: () => {
        window.location.reload();
      },
      // A userscript cannot silently self-install — Tampermonkey requires the
      // user's own click on its install page. window.open, not
      // window.location.assign: this never navigates the psnprofiles.com tab
      // itself away, only opens a new one.
      onUpdate: () => {
        window.open(UPDATE_INSTALL_URL, "_blank", "noopener");
      }
    });
    document.body.appendChild(indicator.element);
    indicator.restorePosition().catch((error) => {
      console.error("[psnppp] could not restore the chip position:", error);
    });
    const paint = createIndicatorPainter(indicator.setState);
    let treeLog = () => {
    };
    let lastFaultLogged = null;
    installStorageGuard(window.localStorage, {
      onFailure: (failure) => {
        const message = describeStorageFailure(failure);
        console.error(`[psnppp] ${message}`, failure.error);
        try {
          paint("storage", message);
          if (lastFaultLogged !== `storage:${failure.key}`) {
            lastFaultLogged = `storage:${failure.key}`;
            treeLog(
              "Storage Write Failed",
              [
                ["Key", failure.key],
                ["Bytes", failure.bytes],
                ["Error", message]
              ],
              "\u274C"
            );
          }
        } catch (error) {
          console.error("[psnppp] could not report the storage failure:", error);
        }
      }
    });
    let running = false;
    let pending = false;
    let timer = null;
    async function sync() {
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        const config = await loadConfig();
        treeLog = createTreeLog({ endpoint: config.endpoint, key: config.key, device: currentDevice() });
        if (!config.key) {
          paint("unconfigured", "Click to set up sync (or right-click for settings)");
          return;
        }
        if (await shouldLogStartup()) {
          treeLog(
            "Script Started",
            [
              ["Version", currentScriptVersion() ?? "unknown"],
              ["PSNP+ Version", readPsnpPlusVersion(window.localStorage) ?? "unknown"],
              ["Endpoint", config.endpoint]
            ],
            "\u{1F680}"
          );
        }
        const compat = checkPsnpPlusCompat(window.localStorage);
        void recordPsnpPlusVersion(compat.version);
        if (!compat.ok) {
          paint("incompatible", decorateDetail(describeIncompatibility(compat), config.endpoint));
          if (lastFaultLogged !== `halt:${compat.code}`) {
            lastFaultLogged = `halt:${compat.code}`;
            treeLog(
              "Sync Halted",
              [
                ["Reason", compat.reason ?? compat.code ?? "unknown"],
                ["Code", compat.code ?? "none"],
                ["PSNP+ Version", compat.version ?? "unknown"]
              ],
              "\u26A0\uFE0F"
            );
          }
          return;
        }
        paint("syncing");
        const client = createSyncClient({ ...config, request: gmRequest });
        const result = await runSyncCycle({
          storage: window.localStorage,
          client,
          loadBase,
          saveBase,
          confirmAdoptions,
          // Daily, not per-write. The two restore paths above still call
          // saveBackup directly and unconditionally: those snapshots exist so a
          // restore can itself be undone, which has nothing to do with how often
          // a routine backup is taken. Wrapped so each snapshot taken is logged.
          saveBackup: withBackupLog(saveDailyBackup, treeLog),
          now: Date.now()
        });
        const { state, detail } = describeSyncResult(result);
        paint(state, decorateDetail(detail, config.endpoint));
        if (result.status === "synced") {
          GM.setValue(LAST_SYNC_KEY, JSON.stringify({ at: Date.now(), revision: result.revision })).catch(
            (error) => console.error("[psnppp] could not note the sync time:", error)
          );
        }
        const fault = outcomeFault(result);
        if (fault == null) {
          lastFaultLogged = null;
        } else if (lastFaultLogged !== fault) {
          lastFaultLogged = fault;
          try {
            const daily = fault.startsWith("corrupt") ? await claimDailyLog(fault, Date.now(), GM) : true;
            if (daily) logOutcome(treeLog, result);
          } catch (error) {
            console.error("[psnppp] could not post the outcome log:", error);
          }
        }
        if (shouldLogCycle(result)) {
          try {
            logCycle(treeLog, result);
          } catch (error) {
            console.error("[psnppp] could not post the sync log:", error);
          }
        }
      } catch (error) {
        paint("offline", describeFailure(error, "Sync failed"));
        try {
          const reason = String(error && error.message ? error.message : error);
          if (lastFaultLogged !== `fail:${reason}`) {
            lastFaultLogged = `fail:${reason}`;
            treeLog(
              "Sync Failed",
              [
                ["Error", reason],
                ["Type", error && error.name ? error.name : typeof error]
              ],
              "\u274C"
            );
          }
        } catch {
        }
      } finally {
        running = false;
        if (pending) {
          pending = false;
          void sync();
        }
      }
    }
    watchLists(window.localStorage, () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void sync();
      }, CHANGE_DEBOUNCE_MS);
    });
    window.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void sync();
    });
    async function checkUpdateAndPaint() {
      const currentVersion = currentScriptVersion();
      if (!currentVersion) return;
      try {
        const { available, latest } = await checkForUpdate({
          currentVersion,
          metaUrl: UPDATE_META_URL,
          loadState: loadUpdateState,
          saveState: saveUpdateState
        });
        if (available) {
          paint("update", `Version ${latest} is available`);
          treeLog(
            "Update Available",
            [
              ["Installed", currentScriptVersion() ?? "unknown"],
              ["Latest", latest]
            ],
            "\u{1F199}"
          );
        }
      } catch (error) {
        console.error("[psnppp] update check failed:", error);
      }
    }
    void sync().then(() => {
      void checkUpdateAndPaint();
    });
  }
  if (typeof document !== "undefined") {
    const onStartError = (error) => console.error("[psnppp] start() failed:", error);
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => {
        start().catch(onStartError);
      });
    } else {
      start().catch(onStartError);
    }
  }
})();
