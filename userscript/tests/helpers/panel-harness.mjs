import test from 'node:test';
import assert from 'node:assert/strict';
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
} from '../fake-dom.mjs';
import { openSettings } from '../../src/ui/settings.mjs';

/**
 * main.mjs is the browser entry point and is otherwise verified in a real
 * browser during deploy (per the project's own convention — see sync-cycle.mjs
 * vs. main.mjs). openSettings is the one exception: it is the escape-hatch
 * restore path, and a review round found a real ordering bug in it (R1), so
 * it is worth pinning against fake GM/window/document globals the same way
 * backup.mjs and config.mjs are already tested against a fake GM.
 *
 * These used to script `window.prompt` answers ('2', then '1'). They now click
 * the panel that replaced those dialogs — same behaviour, real gestures. The
 * fake window still carries prompt/alert/confirm, but only so a test can prove
 * none of them was reached.
 */

export const list = (id, name, games = []) => ({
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

/** Drain the microtask queue so the panel's async work has finished. */
export const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

/**
 * Open the settings panel and hand back everything a test needs to drive it.
 *
 * openSettings does not resolve until the panel CLOSES, so its promise is held
 * rather than awaited — exactly as the chip's own contextmenu handler holds it.
 */
export async function openPanel(storage) {
  const dom = installFakeDocument();
  const fake = installFakeWindow({ localStorage: storage });
  const closed = openSettings();
  await settle();
  return {
    dom,
    fake,
    closed,
    get panel() {
      return dom.panel;
    },
    node: (name) => find(dom.panel, name),
    nodes: (name) => findAll(dom.panel, name),
    async click(name) {
      const node = find(dom.panel, name);
      assert.ok(node, `no such control: ${name}`);
      node.dispatch('click');
      await settle();
    },
    /**
     * Close anything still open before restoring the globals.
     *
     * openSettings keeps module-level state for the one panel that may exist at
     * a time. A test that walks away from an open panel would leave that set,
     * and the NEXT test's openSettings would helpfully close it instead of
     * opening its own — every later test in the file failing for a reason that
     * has nothing to do with what it is testing.
     */
    teardown() {
      find(dom.panel, 'close')?.dispatch('click');
      uninstallFakeWindow();
      uninstallFakeDocument();
    },
  };
}

/** Every assertion that "no browser dialog was used" shares this. */
export const assertNoDialogs = (fake) => {
  assert.deepEqual(fake.prompts, [], 'window.prompt must be gone from the settings path');
  assert.deepEqual(fake.confirms, [], 'window.confirm must be gone from the settings path');
  assert.deepEqual(fake.alerts, [], `window.alert must be gone: ${fake.alerts.join(' | ')}`);
};
