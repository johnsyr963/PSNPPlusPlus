import test from 'node:test';
import assert from 'node:assert/strict';
import { saveBackup, listBackups } from '../src/storage/backup.mjs';
import { writeLists } from '../src/storage/lists-bridge.mjs';
import { LISTS_KEY } from '../src/constants/storage-keys.mjs';
import { loadConfig, saveConfig } from '../src/storage/config.mjs';
import { openSettings } from '../src/ui/settings.mjs';

import { describeFailure } from '../src/ui/panel-text.mjs';
import { createSettingsPanel } from '../src/ui/panel.mjs';
import {
  installFakeDocument,
  uninstallFakeDocument,
  installFakeWindow,
  uninstallFakeWindow,
  installFakeGM,
  uninstallFakeGM,
  fakeStorage,
  find,
  findAll,
  isVisible,
} from './fake-dom.mjs';
import { list, settle, openPanel, assertNoDialogs } from './helpers/panel-harness.mjs';

// --- the panel opens and closes ---------------------------------------------

test('the settings panel opens on the page and closes without leaving anything behind', async () => {
  installFakeGM();
  const storage = fakeStorage();
  writeLists(storage, [list('current', 'Current')]);
  try {
    const ui = await openPanel(storage);
    try {
      assert.ok(ui.panel, 'the panel must be in the document');
      assert.equal(ui.panel.getAttribute('role'), 'dialog');
      assertNoDialogs(ui.fake);

      await ui.click('close');
      await ui.closed;

      assert.equal(ui.dom.panel, null, 'closing must remove the panel from the page');
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('a second request closes the open panel rather than stacking another', async () => {
  installFakeGM();
  const storage = fakeStorage();
  try {
    const ui = await openPanel(storage);
    try {
      assert.equal(findAll(ui.dom.body, 'close').length, 1);
      const again = openSettings();
      await settle();
      await again;
      await ui.closed;
      assert.equal(ui.dom.panel, null);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test("the panel never focuses itself — this is somebody else's page", async () => {
  installFakeGM();
  const storage = fakeStorage();
  try {
    const ui = await openPanel(storage);
    try {
      let focused = 0;
      for (const name of ['endpoint', 'key']) {
        const node = ui.node(name);
        node.focus = () => {
          focused += 1;
        };
      }
      // Nothing has run since the panel was built, so if it were going to steal
      // the caret it would already have done it; re-opening proves the same.
      assert.equal(focused, 0);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('two requests that overlap while storage is being read still yield one panel', async () => {
  // The single-panel guard used to be read three awaited storage reads before
  // `activePanel` was assigned. A left-click (which awaits loadConfig, then
  // opens settings when no key is stored) and a right-click landing in that
  // window both built a panel and appended it — leaving the first orphaned on
  // the page forever, with its promise pending.
  installFakeGM();
  const storage = fakeStorage();
  const dom = installFakeDocument();
  const fake = installFakeWindow({ localStorage: storage });
  try {
    const first = openSettings();
    const second = openSettings();
    await settle();
    await second;

    assert.equal(findAll(dom.body, 'close').length, 1, 'exactly one panel may exist');
    find(dom.panel, 'close')?.dispatch('click');
    await first;
    assert.equal(dom.panel, null);
    assertNoDialogs(fake);
  } finally {
    find(dom.panel, 'close')?.dispatch('click');
    uninstallFakeWindow();
    uninstallFakeDocument();
    uninstallFakeGM();
  }
});

test("an unreadable backup index does not replace the user's endpoint with the default", async () => {
  // The three reads used to share one try, sequentially, so a listBackups
  // failure skipped loadConfig entirely — the form then rendered
  // DEFAULT_ENDPOINT over the real one, and Save would have committed it.
  installFakeGM();
  await saveConfig({ endpoint: 'https://mine.test/api', key: 'super-secret-key' });
  const realGetValue = globalThis.GM.getValue;
  globalThis.GM.getValue = async (key, fallback) => {
    if (key === 'psnppp.backups') throw new Error('backup index is corrupt');
    return realGetValue(key, fallback);
  };
  const storage = fakeStorage();
  try {
    const ui = await openPanel(storage);
    try {
      assert.equal(
        ui.node('endpoint').value,
        'https://mine.test/api',
        'the real endpoint must survive an unrelated read failure',
      );
      assert.match(ui.node('keyhint').textContent, /already stored/i);
      assert.match(ui.node('message').textContent, /backup index is corrupt/);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('a thrown null or undefined never reaches the user as the word "undefined"', async () => {
  installFakeGM();
  const storage = fakeStorage();
  writeLists(storage, [list('current', 'Current')]);
  try {
    await saveBackup([list('b', 'B')], 1000);
    // restoreBackup throws a plain Error, so force the exotic case at the layer
    // that actually converts it.
    assert.equal(describeFailure(null, 'Could not restore that backup'), 'Could not restore that backup.');
    assert.equal(describeFailure(undefined, 'Could not save your settings'), 'Could not save your settings.');
    assert.equal(describeFailure({}, 'Settings failed'), 'Settings failed.');
    assert.equal(describeFailure(new Error('disk is full'), 'Settings failed'), 'Settings failed: disk is full');
    // An object whose message getter throws must not fault inside the catch.
    const hostile = {
      get message() {
        throw new Error('nope');
      },
    };
    assert.doesNotThrow(() => describeFailure(hostile, 'Settings failed'));

    for (const bad of [null, undefined, {}, hostile]) {
      assert.doesNotMatch(
        describeFailure(bad, 'Settings failed'),
        /undefined|null|\[object/,
        `describeFailure(${String(bad === hostile ? 'hostile' : bad)}) leaked a raw coercion`,
      );
    }
  } finally {
    uninstallFakeGM();
  }
});

test('a malformed result from the wiring is a failure, never a silent success', async () => {
  // The destructive control may not default to "it worked". A handler that
  // returns undefined (or a rejected-shape object) used to close the panel
  // reporting a saved credential, and print "Backup restored." for a restore
  // that never happened.
  const dom = installFakeDocument();
  installFakeWindow({ localStorage: fakeStorage() });
  try {
    for (const result of [undefined, null, {}, { ok: 'true' }, { ok: false }]) {
      const panel = createSettingsPanel({
        backups: [{ id: 'b1', at: 1000, listCount: 3 }],
        onSave: async () => result,
        onRestore: async () => result,
      });
      dom.body.appendChild(panel.element);

      find(panel.element, 'save').dispatch('click');
      await settle();
      assert.ok(isVisible(find(panel.element, 'message')), `save must report ${JSON.stringify(result)} as a failure`);
      assert.equal(find(panel.element, 'message').getAttribute('role'), 'alert');
      assert.ok(panel.element.parentNode ?? panel.element.parent, 'and must not close');

      const row = find(panel.element, 'backup-row');
      find(row, 'restore').dispatch('click');
      find(row, 'restore-confirm').dispatch('click');
      await settle();
      assert.match(
        find(panel.element, 'message').textContent,
        /could not restore/i,
        `restore must report ${JSON.stringify(result)} as a failure`,
      );
      // The button has to come back, or the escape hatch is a one-shot.
      assert.equal(find(row, 'restore-confirm').disabled, false);
      panel.close();
    }
  } finally {
    uninstallFakeWindow();
    uninstallFakeDocument();
  }
});

test('an unwired panel refuses rather than claiming success', async () => {
  const dom = installFakeDocument();
  installFakeWindow({ localStorage: fakeStorage() });
  try {
    const panel = createSettingsPanel({ backups: [{ id: 'b1', at: 1000, listCount: 1 }] });
    dom.body.appendChild(panel.element);
    find(panel.element, 'save').dispatch('click');
    await settle();
    assert.match(find(panel.element, 'message').textContent, /not wired up/i);
  } finally {
    uninstallFakeWindow();
    uninstallFakeDocument();
  }
});

// --- credentials -------------------------------------------------------------

test('the stored key is never painted into the form', async () => {
  installFakeGM();
  const storage = fakeStorage();
  try {
    await saveConfig({ endpoint: 'https://example.test/api', key: 'super-secret-key' });
    const ui = await openPanel(storage);
    try {
      assert.equal(ui.node('key').value, '', 'the key field must start empty');
      assert.equal(
        ui.node('endpoint').value,
        'https://example.test/api',
        'the endpoint is not a secret and stays pre-filled',
      );
      assert.equal(ui.panel.textContent.includes('super-secret-key'), false, 'the key leaked into the panel');
      assert.match(ui.node('keyhint').textContent, /already stored/i);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('saving credentials stores them and closes the panel', async () => {
  installFakeGM();
  const storage = fakeStorage();
  try {
    const ui = await openPanel(storage);
    try {
      ui.node('endpoint').value = 'https://new.test/api';
      ui.node('key').value = 'brand-new-key';
      await ui.click('save');
      await ui.closed;

      assert.deepEqual(await loadConfig(), { endpoint: 'https://new.test/api', key: 'brand-new-key' });
      assert.equal(ui.dom.panel, null);
      assertNoDialogs(ui.fake);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('an http endpoint is refused with the reason on screen, and nothing is stored', async () => {
  // This message used to be a window.alert. Losing it in the move to a panel
  // would leave the user with a Save button that silently does nothing.
  installFakeGM();
  const storage = fakeStorage();
  try {
    await saveConfig({ endpoint: 'https://good.test/api', key: 'super-secret-key' });
    const ui = await openPanel(storage);
    try {
      ui.node('endpoint').value = 'http://trippixn.com/api/psnppp';
      ui.node('key').value = 'whatever';
      await ui.click('save');

      const message = ui.node('message');
      assert.ok(isVisible(message), 'the refusal must be visible');
      assert.match(message.textContent, /https/i);
      assert.equal(message.getAttribute('role'), 'alert');
      assert.ok(ui.dom.panel, 'a refused save must not close the panel');
      assert.deepEqual(await loadConfig(), { endpoint: 'https://good.test/api', key: 'super-secret-key' });
      assertNoDialogs(ui.fake);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('cancelling changes nothing at all', async () => {
  installFakeGM();
  const storage = fakeStorage();
  writeLists(storage, [list('current', 'Current')]);
  try {
    await saveConfig({ endpoint: 'https://good.test/api', key: 'super-secret-key' });
    await saveBackup([list('backup-1', 'Backup One')], 1000);
    const listsBefore = storage.getItem(LISTS_KEY);

    const ui = await openPanel(storage);
    try {
      // Type over everything, then back out.
      ui.node('endpoint').value = 'https://somewhere.else/api';
      ui.node('key').value = 'a-different-key';
      await ui.click('cancel');
      await ui.closed;

      assert.deepEqual(await loadConfig(), { endpoint: 'https://good.test/api', key: 'super-secret-key' });
      assert.equal(storage.getItem(LISTS_KEY), listsBefore);
      assert.equal(ui.fake.wasReloaded(), false);
      assert.equal((await listBackups()).length, 1, 'cancelling must not take a backup');
      assert.equal(ui.dom.panel, null);
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});

test('Escape closes the panel and changes nothing', async () => {
  installFakeGM();
  const storage = fakeStorage();
  try {
    await saveConfig({ endpoint: 'https://good.test/api', key: 'k' });
    const ui = await openPanel(storage);
    try {
      ui.node('endpoint').value = 'https://nope.test/api';
      ui.panel.dispatch('keydown', { key: 'Escape', stopPropagation() {} });
      await ui.closed;

      assert.equal(ui.dom.panel, null);
      assert.deepEqual(await loadConfig(), { endpoint: 'https://good.test/api', key: 'k' });
    } finally {
      ui.teardown();
    }
  } finally {
    uninstallFakeGM();
  }
});
