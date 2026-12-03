import test from 'node:test';
import assert from 'node:assert/strict';
import { saveBackup, listBackups, MAX_BACKUPS } from '../src/storage/backup.mjs';
import { writeLists, readLists } from '../src/storage/lists-bridge.mjs';
import { LISTS_KEY } from '../src/constants/storage-keys.mjs';

import { loadBase } from '../src/storage/base.mjs';

import { emptyDoc, toDoc } from '../src/sync/doc.mjs';
import { stampChanges } from '../src/sync/merger.mjs';

import { installFakeGM, uninstallFakeGM, fakeStorage, find, isVisible } from './fake-dom.mjs';
import { list, settle, openPanel, assertNoDialogs } from './helpers/panel-harness.mjs';

// --- restore -----------------------------------------------------------------

test('restoring the oldest of a full backup log succeeds without evicting itself', async () => {
  installFakeGM();
  const storage = fakeStorage();
  writeLists(storage, [list('current', 'Current', [{ id: 'gX', title: 'X', platforms: {}, tags: [] }])]);

  try {
    // Fill every backup.mjs slot. The oldest one — timestamp 1000 — is the
    // pre-corruption snapshot a user restoring from a full backup log is
    // most likely to want, and it's the slot at risk of being evicted by the
    // restore's own "back up current lists first" step if that step runs
    // before the restore reads the chosen entry.
    await saveBackup([list('oldest', 'Oldest')], 1000);
    for (let i = 1; i < MAX_BACKUPS; i++) {
      await saveBackup([list(`slot-${i}`, `Slot ${i}`)], 1000 + i);
    }
    const backups = await listBackups();
    assert.equal(backups.length, MAX_BACKUPS);
    // listBackups is newest-first (backup.test.mjs pins this), so the oldest
    // entry is the LAST row in the panel.
    assert.equal(backups[backups.length - 1].listCount, 1);

    const ui = await openPanel(storage);
    try {
      await ui.click('tab-backups');
      const rows = ui.nodes('backup-row');
      assert.equal(rows.length, MAX_BACKUPS);

      const oldestRow = rows[rows.length - 1];
      find(oldestRow, 'restore').dispatch('click');
      await settle();
      find(oldestRow, 'restore-confirm').dispatch('click');
      await settle();

      assert.deepEqual(
        readLists(storage).map((l) => l.id),
        ['oldest'],
      );
      assert.equal(
        /could not|failed/i.test(ui.node('message').textContent),
        false,
        `unexpected failure: ${ui.node('message').textContent}`,
      );
      assert.ok(ui.fake.wasReloaded());
      assertNoDialogs(ui.fake);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('the backup rows are newest first, with the time and the list count', async () => {
  installFakeGM();
  const storage = fakeStorage();
  try {
    await saveBackup([list('a', 'A')], 1000);
    await saveBackup([list('b', 'B'), list('c', 'C')], 2000);

    const ui = await openPanel(storage);
    try {
      await ui.click('tab-backups');
      const rows = ui.nodes('backup-row');
      assert.equal(rows.length, 2);
      // Newest first: the two-list snapshot was taken second.
      assert.match(find(rows[0], 'backup-count').textContent, /2 lists/);
      assert.match(find(rows[1], 'backup-count').textContent, /1 list\b/);
      assert.match(
        rows[0].textContent,
        new RegExp(new Date(2000).toLocaleString().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      );
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('declining the restore confirmation leaves storage untouched', async () => {
  installFakeGM();
  const storage = fakeStorage();
  writeLists(storage, [list('current', 'Current')]);

  try {
    await saveBackup([list('backup-1', 'Backup One')], 1000);
    const before = storage.getItem(LISTS_KEY);

    const ui = await openPanel(storage);
    try {
      await ui.click('tab-backups');
      const row = ui.nodes('backup-row')[0];

      find(row, 'restore').dispatch('click');
      await settle();
      assert.ok(isVisible(find(row, 'backup-confirm')), 'the confirmation must appear in the row');

      find(row, 'restore-cancel').dispatch('click');
      await settle();

      assert.equal(storage.getItem(LISTS_KEY), before);
      assert.equal(ui.fake.wasReloaded(), false);
      assert.equal((await listBackups()).length, 1, 'declining must not take a backup either');
      assert.ok(ui.dom.panel, 'and must not close the panel');
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('a restore that cannot be read says so, on screen, and leaves the lists alone', async () => {
  // The escape hatch's own failure mode. It used to be a window.alert; if the
  // panel swallowed it the user would click "Replace lists", see nothing
  // happen, and have no idea whether their lists had just been overwritten.
  installFakeGM();
  const storage = fakeStorage();
  writeLists(storage, [list('current', 'Current')]);
  try {
    await saveBackup([list('gone', 'Gone')], 1000);
    // The index entry survives, the blob does not — what an evicted or
    // half-deleted slot looks like from here.
    await GM.deleteValue('psnppp.backup.1000');
    const before = storage.getItem(LISTS_KEY);

    const ui = await openPanel(storage);
    try {
      await ui.click('tab-backups');
      const row = ui.nodes('backup-row')[0];
      find(row, 'restore').dispatch('click');
      await settle();
      find(row, 'restore-confirm').dispatch('click');
      await settle();

      const message = ui.node('message');
      assert.ok(isVisible(message), 'the failure must be visible, not swallowed');
      assert.match(message.textContent, /could not restore/i);
      assert.match(message.textContent, /No such backup/i, 'and must name what went wrong');
      assert.equal(message.getAttribute('role'), 'alert');

      assert.equal(storage.getItem(LISTS_KEY), before, 'the lists must be untouched');
      assert.equal(ui.fake.wasReloaded(), false);
      assert.ok(ui.dom.panel, 'the panel must stay open so another backup can be tried');
      assertNoDialogs(ui.fake);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('no backups yet says so rather than showing an empty tab', async () => {
  installFakeGM();
  const storage = fakeStorage();
  try {
    const ui = await openPanel(storage);
    try {
      await ui.click('tab-backups');
      assert.match(ui.node('backups-empty').textContent, /no backups/i);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('settings that cannot be read still open a panel, with the reason showing', async () => {
  // Opening is the recovery path. Refusing to open because the backup index is
  // unreadable would take away the credential form too — and re-entering
  // credentials is a plausible fix for exactly that.
  installFakeGM();
  globalThis.GM.getValue = async () => {
    throw new Error('extension storage is unavailable');
  };
  const storage = fakeStorage();
  try {
    const ui = await openPanel(storage);
    try {
      assert.ok(ui.panel, 'the panel must still open');
      const message = ui.node('message');
      assert.ok(isVisible(message));
      assert.match(message.textContent, /extension storage is unavailable/);
      assert.equal(message.getAttribute('role'), 'alert');
      assert.deepEqual(ui.fake.alerts, [], 'and it must land in the panel, not in a dialog');
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

// --- loadBase must never hand a shapeless document to the cycle -------------
//
// Every consumer of the base iterates `base.lists`. A base that parses but has
// no lists object ({} or {version:1}) therefore throws a raw TypeError out of
// stampChanges on every cycle, forever, and the user sees it as an "Offline"
// chip with a stack-trace message and no way to recover.

test('a base with no lists object is treated as an empty document, not a permanent TypeError', async () => {
  const store = installFakeGM();
  try {
    for (const raw of ['{}', '{"version":1}', 'null', '[]', '"nope"', '{"lists":null}']) {
      store.set('psnppp.base', raw);
      const base = await loadBase();
      assert.deepEqual(base, emptyDoc(), `${raw} must fall back to emptyDoc()`);
      // The fallback is only worth anything if it survives the thing that used
      // to throw: stampChanges reading "in base, missing from local".
      assert.doesNotThrow(() => stampChanges(base, emptyDoc(), 1000));
    }
  } finally {
    uninstallFakeGM();
  }
});

test('a well-shaped base is returned untouched', async () => {
  const store = installFakeGM();
  try {
    const doc = stampChanges(emptyDoc(), toDoc([list('A', 'Wishlist')]), 500);
    store.set('psnppp.base', JSON.stringify(doc));
    assert.deepEqual(await loadBase(), doc);
  } finally {
    uninstallFakeGM();
  }
});
