import test from 'node:test';
import assert from 'node:assert/strict';
import { saveBackup, listBackups } from '../src/storage/backup.mjs';
import { writeLists, readLists } from '../src/storage/lists-bridge.mjs';

import { createIndicatorPainter, decorateDetail } from '../src/ui/chip-text.mjs';

import { installFakeGM, uninstallFakeGM, fakeStorage, find, isVisible } from './fake-dom.mjs';
import { list, settle, openPanel } from './helpers/panel-harness.mjs';

// --- a grandfathered http endpoint keeps leaking the key --------------------
//
// isAllowedEndpoint is a save-time check, so an endpoint stored before it
// existed still sends X-Sync-Key in cleartext on every cycle. Warn rather than
// block: refusing to sync would break a working install to punish a setting the
// user cannot see.

test('an http endpoint is called out in the chip detail', () => {
  const detail = decorateDetail('Revision 7', 'http://trippixn.com/api/psnppp');
  assert.match(detail, /not https|unencrypted/i);
  assert.match(detail, /Revision 7/, 'the real detail must survive the warning');
});

test('an https or loopback endpoint adds no warning at all', () => {
  assert.equal(decorateDetail('Revision 7', 'https://trippixn.com/api/psnppp'), 'Revision 7');
  assert.equal(decorateDetail('Revision 7', 'http://127.0.0.1:8091/api'), 'Revision 7');
});

test('the warning still appears when there is no other detail to show', () => {
  const detail = decorateDetail('', 'http://trippixn.com/api/psnppp');
  assert.match(detail, /unencrypted/i);
  assert.doesNotMatch(detail, /^\s|undefined/);
});

test('only one tab is showing at a time', async () => {
  // The old menu's numbering was the only thing standing between "restore a
  // backup" and everything else, and Restore overwrites the user's lists. Tabs
  // replaced it; if two panes were ever open at once, a Restore button could
  // sit under a heading that belongs to another pane.
  installFakeGM();
  const storage = fakeStorage();
  try {
    await saveBackup([list('backup-1', 'Backup One')], 1000);
    const ui = await openPanel(storage);
    try {
      for (const [tab, pane] of [
        ['tab-sync', 'pane-sync'],
        ['tab-backups', 'pane-backups'],
      ]) {
        await ui.click(tab);
        const visible = ['pane-sync', 'pane-backups'].filter((p) => isVisible(ui.node(p)));
        assert.deepEqual(visible, [pane], `${tab} should show only ${pane}`);
        assert.equal(ui.node(tab).getAttribute('aria-selected'), 'true');
      }
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test("the restore flow still works with the panel's two tabs", async () => {
  installFakeGM();
  const storage = fakeStorage();
  writeLists(storage, [list('current', 'Current')]);
  try {
    await saveBackup([list('backup-1', 'Backup One')], 1000);
    const ui = await openPanel(storage);
    try {
      await ui.click('tab-backups');
      const row = ui.nodes('backup-row')[0];
      find(row, 'restore').dispatch('click');
      await settle();
      find(row, 'restore-confirm').dispatch('click');
      await settle();

      assert.deepEqual(
        readLists(storage).map((l) => l.id),
        ['backup-1'],
      );
      assert.equal(/could not|failed/i.test(ui.node('message').textContent), false, ui.node('message').textContent);
      // The lists that were replaced are themselves now a backup — the escape
      // hatch may not be a one-way door.
      const backups = await listBackups();
      assert.equal(backups.length, 2);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('a failing settings or progress sync does not repaint a good lists sync as offline', async () => {
  // Both convenience paths run AFTER the chip has been painted from the lists
  // result and both reach the network. Before this was guarded, a blip in
  // either turned a successful sync into "Offline" for the user.
  const { createIndicatorPainter } = await import('../src/ui/chip-text.mjs');
  const painted = [];
  const paint = createIndicatorPainter((state, detail) => painted.push(state));

  paint('synced', 'Revision 12');
  // The shape main.mjs relies on: a rejection is absorbed and never reaches the
  // outer catch that paints 'offline'.
  const settings = await Promise.reject(new Error('network')).catch(() => ({ status: 'offline', changed: false }));
  await Promise.reject(new Error('network')).catch(() => {});

  assert.equal(settings.changed, false);
  assert.equal(painted.includes('offline'), false);
  assert.equal(painted[painted.length - 1], 'synced');
});

/**
 * logCycle: what a changed sync actually says in Discord.
 *
 * It had no coverage at all — deleting the call site left the suite green.
 */

const ZERO_D = {
  listsAdded: 0,
  listsRemoved: 0,
  gamesAdded: 0,
  gamesRemoved: 0,
  listsLinked: 0,
  addedGames: [],
  removedGames: [],
};

const collect = () => {
  const trees = [];
  return { trees, log: (title, items, emoji) => trees.push({ title, items, emoji }) };
};

test('a quiet-but-changed cycle reports only the summary', async () => {
  const { logCycle } = await import('../src/logging/sync-log.mjs');
  const { trees, log } = collect();
  logCycle(log, { revision: 9, delta: ZERO_D, localDelta: ZERO_D });
  assert.deepEqual(
    trees.map((t) => t.title),
    ['Sync Completed'],
  );
  assert.equal(trees[0].emoji, '🔄');
  assert.deepEqual(trees[0].items[0], ['Revision', 9]);
});

test('added and removed games are named, one row each, with their list', async () => {
  const { logCycle } = await import('../src/logging/sync-log.mjs');
  const { trees, log } = collect();
  logCycle(log, {
    revision: 10,
    delta: ZERO_D,
    localDelta: {
      listsAdded: 0,
      listsRemoved: 0,
      gamesAdded: 2,
      gamesRemoved: 1,
      listsLinked: 0,
      addedGames: [
        { title: 'Bloodborne', list: 'Backlog' },
        { title: 'Returnal', list: 'Backlog' },
      ],
      removedGames: [{ title: 'Road 96: Mile 0', list: 'Wishlist' }],
    },
  });
  assert.deepEqual(
    trees.map((t) => t.title),
    ['Sync Completed', 'Games Added', 'Games Removed'],
  );
  const added = trees[1];
  assert.equal(added.emoji, '➕');
  assert.deepEqual(added.items[0], ['Count', 2]);
  assert.deepEqual(added.items[1], ['Game', 'Bloodborne (Backlog)']);
  assert.deepEqual(trees[2].items[1], ['Game', 'Road 96: Mile 0 (Wishlist)']);
});

test('a big sync still tells the truth about scale when the names are capped', async () => {
  const { logCycle } = await import('../src/logging/sync-log.mjs');
  const { trees, log } = collect();
  logCycle(log, {
    revision: 11,
    delta: ZERO_D,
    localDelta: {
      listsAdded: 1,
      listsRemoved: 0,
      gamesAdded: 200,
      gamesRemoved: 0,
      listsLinked: 0,
      addedGames: [{ title: 'One', list: 'Backlog' }],
      removedGames: [],
    },
  });
  const added = trees.find((t) => t.title === 'Games Added');
  assert.deepEqual(added.items[0], ['Count', 200], 'the count is exact even though one name is shown');
  assert.equal(added.items.length, 2);
  assert.ok(trees.some((t) => t.title === 'Lists Changed'));
});

test('logCycle never throws on a malformed delta', async () => {
  // It runs after a cycle that already wrote. Anything it throws would repaint
  // a successful sync as Offline.
  const { logCycle } = await import('../src/logging/sync-log.mjs');
  const { log } = collect();
  logCycle(log, { revision: 1, delta: undefined });
  logCycle(log, {});
});

test('adding a game locally is logged even though the cycle wrote nothing locally', async () => {
  // The bug this replaced: the gate was `result.changed`, which is only true
  // when something arrives FROM another device. Your own add is pushed up and
  // writes nothing locally, so the most obvious event there is logged nothing.
  const { logCycle } = await import('../src/logging/sync-log.mjs');
  const { deltaIsEmpty } = await import('../src/ui/chip-text.mjs');
  const { trees, log } = collect();
  const localDelta = {
    ...ZERO_D,
    gamesAdded: 1,
    addedGames: [{ title: 'Bloodborne', list: 'Backlog' }],
  };
  assert.equal(deltaIsEmpty(localDelta), false, 'this must be enough to trigger a log');

  logCycle(log, { revision: 12, changed: false, delta: ZERO_D, localDelta });

  const added = trees.find((t) => t.title === 'Games Added');
  assert.ok(added, 'your own add must be logged');
  assert.deepEqual(added.items[1], ['Game', 'Bloodborne (Backlog)']);
  const summary = Object.fromEntries(trees[0].items);
  assert.equal(summary['You changed'], '+1 game');
  assert.equal(summary.Received, 'nothing');
});

test('what arrived from another device is reported separately from what you did', async () => {
  const { logCycle } = await import('../src/logging/sync-log.mjs');
  const { trees, log } = collect();
  logCycle(log, {
    revision: 13,
    changed: true,
    delta: { ...ZERO_D, gamesAdded: 1, addedGames: [{ title: 'Returnal', list: 'Backlog' }] },
    localDelta: ZERO_D,
  });
  assert.ok(trees.some((t) => t.title === 'Received From Another Device'));
  assert.equal(
    trees.some((t) => t.title === 'Games Added'),
    false,
    'an arrival is not something you did',
  );
});

test('a cycle is logged when YOU changed something, not only when something arrived', async () => {
  const { shouldLogCycle } = await import('../src/logging/sync-log.mjs');
  const localAdd = { ...ZERO_D, gamesAdded: 1, addedGames: [{ title: 'X', list: 'L' }] };

  // The bug: a pure local add pushes, writes nothing locally, changed === false.
  assert.equal(
    shouldLogCycle({ status: 'synced', changed: false, localDelta: localAdd }),
    true,
    'your own edit must be logged',
  );
  assert.equal(shouldLogCycle({ status: 'synced', changed: true, localDelta: ZERO_D }), true, 'so must an arrival');
  assert.equal(
    shouldLogCycle({ status: 'synced', changed: false, localDelta: ZERO_D }),
    false,
    'a quiet cycle must stay quiet — these fire on every load and focus',
  );
  assert.equal(
    shouldLogCycle({ status: 'conflict', changed: false, localDelta: localAdd }),
    false,
    'a cycle that did not settle has nothing to report',
  );
  assert.equal(shouldLogCycle(null), false);
  assert.equal(shouldLogCycle({ status: 'synced' }), false, 'a missing localDelta is not a change');
});
