import test from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig } from '../src/storage/config.mjs';
import { openSettings, handleSyncNowClick } from '../src/ui/settings.mjs';

import { describeSyncResult, describeDelta, createIndicatorPainter } from '../src/ui/chip-text.mjs';
import { currentScriptVersion } from '../src/ui/update-check.mjs';

import { list, settle } from './helpers/panel-harness.mjs';

// --- left-click on the chip: setup vs. sync-now -----------------------------
//
// A left-click used to always call sync(), which bails out to the same
// 'unconfigured' label with no visible change when no key is stored — a
// click that silently does nothing. handleSyncNowClick is the decision that
// replaced it: no key -> open settings; a key -> sync, unchanged.

test('with no key stored, a chip click opens settings instead of syncing', async () => {
  let openSettingsCalls = 0;
  let syncCalls = 0;
  await handleSyncNowClick({
    loadConfig: async () => ({ endpoint: 'https://example.test', key: '' }),
    openSettings: async () => {
      openSettingsCalls += 1;
    },
    sync: async () => {
      syncCalls += 1;
    },
  });
  assert.equal(openSettingsCalls, 1);
  assert.equal(syncCalls, 0);
});

test('with a key stored, a chip click syncs and does not open settings', async () => {
  let openSettingsCalls = 0;
  let syncCalls = 0;
  await handleSyncNowClick({
    loadConfig: async () => ({ endpoint: 'https://example.test', key: 'sekrit' }),
    openSettings: async () => {
      openSettingsCalls += 1;
    },
    sync: async () => {
      syncCalls += 1;
    },
  });
  assert.equal(syncCalls, 1);
  assert.equal(openSettingsCalls, 0);
});

// --- a completed sync that changed storage must say "reload" ---------------
//
// PSNP+ renders its list view from localStorage at render time; a write
// behind an already-drawn page is invisible until reload. `changed` is
// runSyncCycle's own truthful report of whether the cycle wrote, so the chip
// must say "reload" exactly when changed is true, and must not when it's
// false (the common, nothing-to-write case).

test('a sync that changed storage puts the chip in a reload-telling state', () => {
  const { state, detail } = describeSyncResult({ status: 'synced', revision: 7, changed: true });
  assert.match(state + ' ' + detail, /reload/i);
});

test('lists gone from this device point at the server copy', () => {
  const { state, detail } = describeSyncResult({ status: 'corrupt', reason: 'missing', revision: 305 });
  assert.equal(state, 'halted', 'a halt has its own chip state and icon');
  assert.match(detail, /no saved lists/);
  assert.match(detail, /Server copy/);
});

test('unreadable lists point at a backup', () => {
  const { state, detail } = describeSyncResult({ status: 'corrupt', reason: 'unreadable', revision: 12 });
  assert.equal(state, 'halted');
  assert.match(detail, /unreadable/);
  assert.match(detail, /restore a backup/i);
});

test('a sync that changed nothing keeps the plain synced text, no reload mention', () => {
  const { state, detail } = describeSyncResult({ status: 'synced', revision: 7, changed: false });
  assert.equal(state, 'synced');
  assert.doesNotMatch(detail, /reload/i);
});

// --- the tooltip says WHAT changed ------------------------------------------
//
// "Synced" answers a question nobody has. The merge already knows the delta,
// and the tooltip is the one place it can go without adding UI chrome — the
// chip's LABEL stays short and comes from indicator.mjs's fixed state table.

const delta = (over) => ({
  listsAdded: 0,
  listsRemoved: 0,
  gamesAdded: 0,
  gamesRemoved: 0,
  listsLinked: 0,
  ...over,
});

test('the delta appears in the tooltip detail', () => {
  const { detail } = describeSyncResult({
    status: 'synced',
    revision: 7,
    changed: true,
    delta: delta({ gamesAdded: 3, gamesRemoved: 1, listsAdded: 2, listsRemoved: 1, listsLinked: 1 }),
  });
  assert.match(detail, /3 games/);
  assert.match(detail, /1 game\b/);
  assert.match(detail, /2 lists/);
  assert.match(detail, /1 list\b/);
  assert.match(detail, /linked/);
  assert.match(detail, /Revision 7/);
});

test('the delta is singular or plural as the counts require', () => {
  const one = describeSyncResult({
    status: 'synced',
    revision: 1,
    changed: true,
    delta: delta({ gamesAdded: 1 }),
  }).detail;
  assert.match(one, /\b1 game\b/);
  assert.doesNotMatch(one, /1 games/);

  const many = describeSyncResult({
    status: 'synced',
    revision: 1,
    changed: true,
    delta: delta({ gamesAdded: 4 }),
  }).detail;
  assert.match(many, /\b4 games\b/);
});

test('counts that did not move are left out of the delta phrase entirely', () => {
  // Asserted on describeDelta rather than the whole tooltip: the tooltip's
  // trailing "reload the page to see your updated lists" legitimately contains
  // the word, and matching against it would test the sentence, not the counts.
  assert.equal(describeDelta(delta({ gamesAdded: 2 })), '+2 games');
  assert.equal(describeDelta(delta({ gamesRemoved: 1 })), '-1 game');
  assert.equal(describeDelta(delta({ listsAdded: 1, gamesAdded: 5 })), '+5 games, +1 list');
  assert.equal(describeDelta(delta({ listsLinked: 2 })), '2 lists linked');
});

test('a change with no countable delta still says something true', () => {
  // A rename or a reorder moves none of the five counters but genuinely wrote.
  // Reporting "0 games" there would be worse than saying nothing specific.
  const { detail } = describeSyncResult({
    status: 'synced',
    revision: 7,
    changed: true,
    delta: delta(),
  });
  assert.doesNotMatch(detail, /\b0\b/);
  assert.match(detail, /Revision 7/);
});

test('a result carrying no delta at all does not produce "undefined" in the tooltip', () => {
  // Defensive: a history entry written by an older version has no delta.
  const { detail } = describeSyncResult({ status: 'synced', revision: 7, changed: true });
  assert.doesNotMatch(detail, /undefined|NaN/);
});

// --- `reload` is an affordance, not a status --------------------------------
//
// Our own writeSyncable goes through the patched setItem -> watchLists.check()
// -> onChange -> the 3s debounce -> a second, no-op cycle. That cycle reports
// changed === false, which used to repaint the chip 'synced' about three
// seconds after it said 'reload'. PSNP+'s drawn list is still stale at that
// point, so the chip stopped telling the truth AND the one-click reload the
// user was being offered silently became a sync.

test('a quiet cycle cannot repaint the chip out of the reload state', () => {
  const painted = [];
  const paint = createIndicatorPainter((state, detail) => painted.push([state, detail]));

  paint('syncing');
  paint('reload', 'Revision 3 — +1 game');
  paint('syncing'); // the debounced second cycle starts
  paint('synced', 'Revision 3'); // ...and finds nothing to do

  assert.deepEqual(
    painted.map((p) => p[0]),
    ['syncing', 'reload', 'reload', 'reload'],
  );
  // The tooltip keeps the delta that earned the reload, not the empty later one.
  assert.equal(painted[3][1], 'Revision 3 — +1 game');
});

test('a later cycle that brings MORE changes keeps reload and updates the detail', () => {
  const painted = [];
  const paint = createIndicatorPainter((state, detail) => painted.push([state, detail]));

  paint('reload', 'Revision 3 — +1 game');
  paint('reload', 'Revision 4 — +2 lists');

  assert.deepEqual(painted[1], ['reload', 'Revision 4 — +2 lists']);
});

test('errors still show through a pending reload, and it survives them', () => {
  const painted = [];
  const paint = createIndicatorPainter((state, detail) => painted.push([state, detail]));

  paint('reload', 'Revision 3 — +1 game');
  paint('offline', 'Network error'); // must be visible, not swallowed
  paint('conflict', 'Could not settle');
  paint('synced', 'Revision 3'); // back to quiet -> reload returns

  assert.deepEqual(
    painted.map((p) => p[0]),
    ['reload', 'offline', 'conflict', 'reload'],
  );
});

test('before any reload, every state paints exactly as given', () => {
  const painted = [];
  const paint = createIndicatorPainter((state, detail) => painted.push([state, detail]));

  for (const state of ['idle', 'syncing', 'synced', 'offline', 'conflict', 'unconfigured']) {
    paint(state, `d-${state}`);
  }
  assert.deepEqual(
    painted.map((p) => p[0]),
    ['idle', 'syncing', 'synced', 'offline', 'conflict', 'unconfigured'],
  );
  assert.deepEqual(
    painted.map((p) => p[1]),
    ['d-idle', 'd-syncing', 'd-synced', 'd-offline', 'd-conflict', 'd-unconfigured'],
  );
});

// --- the update offer is sticky too, and loses to a pending reload ---------
//
// The update check runs once after the first sync and can fire while an
// ordinary quiet cycle (changed: false) is repainting 'synced' every focus
// and edit — without stickiness the offer would vanish within seconds of
// appearing, the same problem 'reload' had before createIndicatorPainter
// existed. DECISION: reload wins when both are pending. Reload means a merge
// already wrote real data this device's PSNP+ page is not showing yet — a
// correctness issue for what's on screen right now. Update is a discretionary
// offer for next time whose click opens an install page in a NEW tab, so
// showing it instead would not even get the stale page reloaded.

test('an update offer survives a quiet cycle the same way reload does', () => {
  const painted = [];
  const paint = createIndicatorPainter((state, detail) => painted.push([state, detail]));

  paint('update', '1.10.0 is available');
  paint('syncing');
  paint('synced', 'Revision 9');

  assert.deepEqual(
    painted.map((p) => p[0]),
    ['update', 'update', 'update'],
  );
  assert.equal(painted[2][1], '1.10.0 is available');
});

test('a pending reload wins over a pending update', () => {
  const painted = [];
  const paint = createIndicatorPainter((state, detail) => painted.push([state, detail]));

  paint('reload', 'Revision 3 — +1 game');
  paint('update', '1.10.0 is available'); // arrives while reload is still pending
  paint('synced', 'Revision 3'); // a later quiet cycle

  assert.deepEqual(
    painted.map((p) => p[0]),
    ['reload', 'reload', 'reload'],
  );
  assert.equal(painted[2][1], 'Revision 3 — +1 game', 'the reload detail must survive, not the update one');
});

test('an update that arrives BEFORE any reload still yields to one that follows', () => {
  const painted = [];
  const paint = createIndicatorPainter((state, detail) => painted.push([state, detail]));

  paint('update', '1.10.0 is available');
  paint('syncing');
  paint('reload', 'Revision 4 — +2 lists'); // a real write happens later

  assert.deepEqual(
    painted.map((p) => p[0]),
    ['update', 'update', 'reload'],
  );
});

test('errors show through an update offer exactly as they do through reload', () => {
  const painted = [];
  const paint = createIndicatorPainter((state, detail) => painted.push([state, detail]));

  paint('update', '1.10.0 is available');
  paint('offline', 'Network error');
  paint('conflict', 'Could not settle');
  paint('synced', 'Revision 3'); // back to quiet -> the update offer returns

  assert.deepEqual(
    painted.map((p) => p[0]),
    ['update', 'offline', 'conflict', 'update'],
  );
});

// --- reading the running version --------------------------------------------
//
// GM_info is a standard GM API, but this file already treats every GM
// capability as something that might be missing rather than assumed
// (migrateGmStorage's own try/catch). currentScriptVersion must degrade to
// null, never throw, whether GM_info is absent entirely or present but
// malformed.

function withGlobal(name, value, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, name);
  const previous = globalThis[name];
  globalThis[name] = value;
  try {
    return fn();
  } finally {
    if (had) globalThis[name] = previous;
    else delete globalThis[name];
  }
}

test('currentScriptVersion reads GM_info.script.version when present', () => {
  withGlobal('GM_info', { script: { version: '1.2.0' } }, () => {
    assert.equal(currentScriptVersion(), '1.2.0');
  });
});

test('currentScriptVersion returns null, not a throw, when GM_info is absent', () => {
  const had = Object.prototype.hasOwnProperty.call(globalThis, 'GM_info');
  const previous = globalThis.GM_info;
  delete globalThis.GM_info;
  try {
    assert.doesNotThrow(() => currentScriptVersion());
    assert.equal(currentScriptVersion(), null);
  } finally {
    if (had) globalThis.GM_info = previous;
  }
});

test('currentScriptVersion returns null on a malformed GM_info rather than throwing', () => {
  for (const bad of [{}, { script: {} }, { script: null }, null, 'nope']) {
    withGlobal('GM_info', bad, () => {
      assert.doesNotThrow(() => currentScriptVersion());
      assert.equal(currentScriptVersion(), null);
    });
  }
});
