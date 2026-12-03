import test from 'node:test';
import assert from 'node:assert/strict';
import { ICON_DATA } from '../src/ui/icon-data.mjs';
import { makeIcon, setIcon, hasIcon } from '../src/ui/icons.mjs';
import { createIndicator } from '../src/ui/indicator.mjs';
import { createSettingsPanel } from '../src/ui/panel.mjs';
import { sinceLabel } from '../src/ui/panel-text.mjs';
import {
  installFakeDocument,
  uninstallFakeDocument,
  installFakeWindow,
  uninstallFakeWindow,
  find,
  findAll,
} from './fake-dom.mjs';

const withDom = (fn) => {
  installFakeDocument();
  installFakeWindow({ width: 1280, height: 800 });
  try {
    return fn();
  } finally {
    uninstallFakeWindow();
    uninstallFakeDocument();
  }
};

/** Every img under `node`, depth first. */
const imgs = (node) => [
  ...(node.tagName?.toLowerCase() === 'img' ? [node] : []),
  ...(node.children ?? []).flatMap(imgs),
];

test('every icon the chip and panel name is in the bundle, as a PNG data URL', () => {
  for (const name of [
    'synced',
    'syncing',
    'reload',
    'offline',
    'halted',
    'conflict',
    'incompatible',
    'update',
    'key',
    'warning',
    'sync-tab',
    'backups-tab',
    'server-copy',
    'daily-backup',
    'restore',
    'save',
    'empty',
    'revision',
    'last-sync',
    'lists',
    'games',
  ]) {
    assert.ok(hasIcon(name), `missing ${name}`);
    assert.match(ICON_DATA[name], /^data:image\/png;base64,/);
  }
});

test('an icon is decoration: empty alt, hidden from screen readers, and an unknown name hides it', () =>
  withDom(() => {
    const img = makeIcon(globalThis.document, 'synced');
    assert.equal(img.getAttribute('alt'), '');
    assert.equal(img.getAttribute('aria-hidden'), 'true');
    assert.equal(img.getAttribute('src'), ICON_DATA.synced);
    setIcon(img, 'constructor');
    assert.equal(img.style.display, 'none');
  }));

test('the chip shows the icon for each state, and a halt has its own', () =>
  withDom(() => {
    const chip = createIndicator({
      onSync() {},
      onReload() {},
      onSettings() {},
      onUpdate() {},
      savePosition: async () => {},
      loadPosition: async () => null,
      onPositionError() {},
    });
    const icon = () => imgs(chip.element)[0];
    const expected = {
      synced: 'synced',
      syncing: 'syncing',
      reload: 'reload',
      offline: 'offline',
      conflict: 'conflict',
      halted: 'halted',
      unconfigured: 'key',
      update: 'update',
      incompatible: 'incompatible',
      storage: 'warning',
      idle: 'syncing',
    };
    for (const [state, name] of Object.entries(expected)) {
      chip.setState(state);
      assert.equal(icon().getAttribute('src'), ICON_DATA[name], state);
    }
    chip.setState('halted');
    assert.match(chip.element.textContent, /Sync halted/i);
    assert.match(chip.element.className, /psnppp-tier-fault/);
  }));

test('the tabs, rows and buttons carry their icons', () =>
  withDom(() => {
    const panel = createSettingsPanel({
      serverCopy: true,
      backups: [{ id: 'b1', at: 1000, listCount: 2 }],
    });
    const named = (name) => imgs(panel.element).filter((img) => img.getAttribute('data-icon') === name);
    assert.equal(named('sync-tab').length, 1);
    assert.equal(named('backups-tab').length, 1);
    assert.equal(named('server-copy').length, 1);
    assert.equal(named('daily-backup').length, 1);
    assert.equal(named('save').length, 1);
    const rows = findAll(panel.element, 'backup-row');
    assert.equal(imgs(rows[0])[0].getAttribute('data-icon'), 'server-copy', 'each row leads with its icon');
    assert.ok(find(panel.element, 'tab-backups').textContent.match(/Backups/i), 'tabs keep their words');
  }));

test('no backups still says so, with the empty icon', () =>
  withDom(() => {
    const panel = createSettingsPanel({});
    const empty = find(panel.element, 'backups-empty');
    assert.equal(imgs(empty)[0].getAttribute('data-icon'), 'empty');
  }));

test('the Sync tab opens on a stats row: last sync, revision, lists and games', () =>
  withDom(() => {
    const now = Date.parse('2026-12-03T12:00:00Z');
    const panel = createSettingsPanel({
      now,
      stats: { syncedAt: now - 5 * 60_000, revision: 305, lists: 6, games: 148 },
    });
    const stats = findAll(panel.element, 'stat');
    assert.deepEqual(
      stats.map((s) => imgs(s)[0].getAttribute('data-icon')),
      ['last-sync', 'revision', 'lists', 'games'],
    );
    assert.deepEqual(
      stats.map((s) => find(s, 'stat-value').textContent),
      ['5m', '305', '6', '148'],
    );
  }));

test('a device that never synced shows a dash, not a made-up time', () =>
  withDom(() => {
    const panel = createSettingsPanel({ stats: { syncedAt: null, revision: null, lists: 2, games: 9 } });
    const values = findAll(panel.element, 'stat-value').map((v) => v.textContent);
    assert.deepEqual(values, ['—', '—', '2', '9']);
  }));

test('no stats, no row: the panel still opens without them', () =>
  withDom(() => {
    const panel = createSettingsPanel({});
    assert.equal(findAll(panel.element, 'stat').length, 0);
  }));

test('sinceLabel is short and never negative', () => {
  const now = 10_000_000_000;
  assert.equal(sinceLabel(now - 20_000, now), 'now');
  assert.equal(sinceLabel(now - 5 * 60_000, now), '5m');
  assert.equal(sinceLabel(now - 3 * 3600_000, now), '3h');
  assert.equal(sinceLabel(now - 50 * 3600_000, now), '2d');
  assert.equal(sinceLabel(now + 60_000, now), 'now', 'a clock behind the stamp');
  assert.equal(sinceLabel(null, now), '—');
});
