/**
 * PSNP++ - Settings Flow
 * ======================
 *
 * Opening the settings panel and everything it does on the page's behalf: reading its data, saving credentials,
 * restoring a backup or the server copy, the first-run adoption prompt, and the chip's left-click.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { createTreeLog, sendTreeWithin } from '../logging/treelog.mjs';
import { currentDevice } from '../logging/device.mjs';
import { countGames, restoreLogRows } from '../logging/sync-log.mjs';
import { createSyncClient, gmRequest } from '../sync/sync-client.mjs';
import { loadConfig, applyConfig, DEFAULT_ENDPOINT } from '../storage/config.mjs';
import { saveBackup, listBackups, restoreBackup } from '../storage/backup.mjs';
import { restoreServerCopy, SERVER_COPY_ID } from '../storage/server-copy.mjs';
import { writeSyncable, readSyncable } from '../storage/lists-bridge.mjs';
import { createSettingsPanel } from './panel.mjs';
import { describeFailure } from './panel-text.mjs';
import { currentScriptVersion } from './update-check.mjs';
import { LAST_SYNC_KEY } from '../constants/storage-keys.mjs';

// =============================================================================
// Constants
// =============================================================================

/**
 * How long a restore waits for its own log line before reloading the page.
 * The reload cancels any request still in flight, so the line is awaited —
 * but bounded, so a slow server can delay the reload by this much and no more.
 */
const RESTORE_LOG_WAIT_MS = 1500;

// =============================================================================
// Adoption Prompt
// =============================================================================

/** Ask the user to approve the planned list adoptions; resolves true to go ahead. */
export async function confirmAdoptions(adoptions) {
  const names = adoptions.map((a) => `• ${a.name}`).join('\n');
  return window.confirm(
    'PSNP++ found lists on the server with the same names as lists on this ' +
      `device:\n\n${names}\n\nLink them so they stay in sync? ` +
      'Choose Cancel to keep them separate.',
  );
}

// =============================================================================
// Panel State
// =============================================================================

/**
 * The one panel that may be open at a time, so a second right-click closes the
 * panel instead of stacking another copy of it on the page.
 */
let activePanel = null;

/**
 * Held in `activePanel` from the moment openSettings commits to building a
 * panel until the real one exists, so an overlapping call cannot slip through
 * the guard while storage is being read. Closing it is a no-op by design —
 * there is nothing on screen yet.
 */
const PENDING_PANEL = { close() {} };

// =============================================================================
// Restoring
// =============================================================================

/**
 * The Backups tab's server row: write the server's lists over this device's.
 *
 * The answer to "Sync Halted (Lists Gone)". server-copy.mjs keeps whatever is
 * here first; this adds the log line and the reload, the same as a backup restore.
 */
async function restoreFromServer(config) {
  try {
    const client = createSyncClient({ ...config, request: gmRequest });
    const { revision, lists } = await restoreServerCopy({
      storage: window.localStorage,
      client,
      saveBackup,
      setValue: (key, value) => GM.setValue(key, value),
    });
    await sendTreeWithin(
      {
        endpoint: config.endpoint,
        key: config.key,
        device: currentDevice(),
        title: 'Server Copy Restored',
        items: [
          ['Revision', revision],
          ['Lists', lists.length],
          ['Games', countGames(lists)],
        ],
        emoji: '♻️',
      },
      RESTORE_LOG_WAIT_MS,
    );
    window.location.reload();
    return { ok: true, message: 'Server copy restored. Reloading.' };
  } catch (error) {
    console.error('[psnppp] could not restore the server copy:', error);
    const message = describeFailure(error, 'Could not restore the server copy');
    createTreeLog({ endpoint: config.endpoint, key: config.key, device: currentDevice() })(
      'Server Copy Restore Failed',
      [['Error', message]],
      '❌',
    );
    return { ok: false, message };
  }
}

// =============================================================================
// Opening
// =============================================================================

/**
 * Settings: re-enter credentials, review recent syncs, or roll back to a
 * pre-merge snapshot.
 *
 * Restore exists because the merge writes to the only copy of these lists on the
 * device. It is the escape hatch if a merge ever gets it wrong.
 *
 * Resolves when the panel CLOSES, which is what preserves the caller's existing
 * `await openSettings(); void sync();` shape from the days when this was a
 * blocking `window.prompt`.
 *
 * The whole body is wrapped in try/catch, and every failure inside it is routed
 * to a visible message: the only callers are the chip's `contextmenu` handler
 * and handleSyncNowClick, neither of which catches. An error swallowed here
 * would be a silent no-op on the one path that exists specifically for
 * recovery — the worst possible failure mode for an escape hatch. The panel's
 * message region is where those land now; `window.alert` survives ONLY as the
 * last resort for a panel that could not be built at all, because a failure
 * with nowhere to be displayed still has to be displayed.
 */
export async function openSettings({ chip = null } = {}) {
  let panel = null;
  let mounted = false;
  try {
    if (activePanel) {
      // Cleared BEFORE closing: a throw out of close() would otherwise strand
      // the reference and leave every later right-click toggling a panel that
      // is no longer on the page.
      const open = activePanel;
      activePanel = null;
      open.close();
      return;
    }
    // Claimed synchronously, before the first await. The guard above used to be
    // read three awaited storage reads before `activePanel` was assigned, so a
    // left-click and a right-click landing in that window both built a panel and
    // appended it — the exact stacking this guard exists to prevent, with the
    // first panel orphaned on the page and its promise pending forever.
    activePanel = PENDING_PANEL;

    // Read together, and independently. Sharing one try meant an unreadable
    // backup index also skipped loadConfig, so the form rendered the DEFAULT
    // endpoint over the user's real one — and saving would have committed it.
    const [backups, config, loadError] = await loadPanelData();
    const stats = await loadStats(window.localStorage, (key, fallback) => GM.getValue(key, fallback));

    await new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        activePanel = null;
        // resolve() must be beyond the reach of anything that can throw, or
        // `await openSettings()` hangs forever on a panel that already closed.
        try {
          chip?.setPanelOpen?.(false);
        } catch (error) {
          console.error('[psnppp] could not un-mark the chip:', error);
        }
        resolve();
      };

      panel = createSettingsPanel({
        // Without this the version pill never renders on a real install: the
        // panel defaults it to null and only the tests were passing one.
        version: currentScriptVersion(),
        anchor: chip?.element ?? null,
        side: chip?.getSide?.() ?? 'right',
        config,
        backups,
        // Only with a key: without one there is no server to read from.
        serverCopy: Boolean(config.key),
        stats,
        onSave: async ({ endpoint, key }) => {
          try {
            return await applyConfig({ endpoint, key });
          } catch (error) {
            console.error('[psnppp] could not save settings:', error);
            return { ok: false, message: describeFailure(error, 'Could not save your settings') };
          }
        },
        onRestore: async (id) => {
          if (id === SERVER_COPY_ID) return restoreFromServer(config);
          try {
            // Read the chosen snapshot into memory BEFORE taking the next
            // backup. backup.mjs caps storage at MAX_BACKUPS and evicts the
            // oldest on the save past it — and the oldest slot is exactly what a
            // "restore" tends to target once they are all full (it's usually the
            // evict the very entry being restored and turn it into a
            // `restoreBackup` failure, on the one slot most worth restoring.
            const restored = await restoreBackup(id);

            // This restore is itself a destructive write to the same storage
            // every other write in this file backs up first — it is the escape
            // hatch, and an escape hatch that can destroy the current lists
            // with no way back is not one. Now safe to take regardless of what
            // it evicts: `restored` is already in hand.
            const { syncable: currentLists } = readSyncable(window.localStorage);
            // `protect`: at three slots this very save is what would evict the
            // entry being restored, and a restore that destroys its own source
            // is the worst possible behaviour for the escape hatch.
            await saveBackup(currentLists, Date.now(), { protect: id });

            writeSyncable(window.localStorage, restored);
            // A restore rewrites the only copy of the lists on this device, and
            // it used to do so in silence. Awaited, bounded: the reload below
            // would cancel a fire-and-forget post before it left the page.
            await sendTreeWithin(
              {
                endpoint: config.endpoint,
                key: config.key,
                device: currentDevice(),
                title: 'Backup Restored',
                items: restoreLogRows(id, restored),
                emoji: '♻️',
              },
              RESTORE_LOG_WAIT_MS,
            );
            window.location.reload();
            return { ok: true, message: 'Backup restored. Reloading.' };
          } catch (error) {
            console.error('[psnppp] could not restore a backup:', error);
            const message = describeFailure(error, 'Could not restore that backup');
            // Fire-and-forget is fine here: nothing reloads after a failure.
            createTreeLog({ endpoint: config.endpoint, key: config.key, device: currentDevice() })(
              'Backup Restore Failed',
              [
                ['Backup', id],
                ['Error', message],
              ],
              '❌',
            );
            return { ok: false, message };
          }
        },
        onClose: finish,
      });

      activePanel = panel;
      chip?.setPanelOpen?.(true);
      document.body.appendChild(panel.element);
      panel.reposition();
      // Only now can the panel carry a message. `panel` being non-null is not
      // the same as the panel being ON SCREEN, and writing an error into a
      // detached node is indistinguishable from swallowing it.
      mounted = true;
      if (loadError) panel.showMessage(loadError, { error: true });
    });
  } catch (error) {
    console.error('[psnppp] settings failed:', error);
    if (mounted && panel) {
      panel.showMessage(describeFailure(error, 'Settings failed'), { error: true });
      return;
    }
    activePanel = null;
    chip?.setPanelOpen?.(false);
    // Nothing on screen can carry the message, so fall back to the dialog this
    // panel replaced rather than let the failure disappear.
    window.alert(`PSNP++ — ${describeFailure(error, 'settings failed')}`);
  }
}

// =============================================================================
// Panel Data
// =============================================================================

/**
 * Everything the panel needs, read concurrently, with each read's failure
 * confined to its own value.
 *
 * Never rejects: a failure is reported as the fourth element so the panel can
 * still open. Opening IS the recovery path — refusing to appear because the
 * backup index is unreadable takes away the credential form too, and re-entering
 * credentials is a plausible fix for exactly that.
 */
async function loadPanelData() {
  const [backups, config] = await Promise.allSettled([listBackups(), loadConfig()]);
  const failures = [backups, config]
    .filter((result) => result.status === 'rejected')
    .map((result) => describeFailure(result.reason, 'Could not read your saved settings'));
  const settings = config.status === 'fulfilled' ? config.value : { endpoint: DEFAULT_ENDPOINT, key: '' };

  // The server's history is the only part of this that touches the network, so
  // it is fetched separately and its failure is reported IN PLACE rather than
  // as a panel-wide error. A sidecar that is down must not stop someone opening
  // the panel — the local snapshots and the settings form are exactly what they
  // would be reaching for.
  return [backups.status === 'fulfilled' ? backups.value : [], settings, failures[0] ?? ''];
}

// =============================================================================
// Sync Now
// =============================================================================

/**
 * What a left-click on the chip does.
 *
 * A left-click used to always run sync(), which — with no key configured —
 * immediately bails out to the same 'unconfigured' label the chip already
 * showed, so the click looked like it did nothing (the only feedback was a
 * tooltip that required hovering to notice). So: no key -> open the settings
 * flow directly; a key -> sync, exactly as before.
 *
 * Dependency-injected rather than reaching into closure state, so it can be
 * pinned by a test without a DOM — the same reason openSettings/loadBase are
 * already exported for testing.
 */
export async function handleSyncNowClick({ loadConfig, openSettings, sync }) {
  const config = await loadConfig();
  if (!config.key) {
    await openSettings();
    return;
  }
  await sync();
}

// =============================================================================
// Stats
// =============================================================================

/**
 * The Sync tab's stats row for this device: {syncedAt, revision, lists, games}.
 *
 * Read locally only, so opening the panel never waits on the network. Never
 * throws: a part that cannot be read becomes a dash, and the panel still opens.
 */
export async function loadStats(storage, getValue) {
  let last = {};
  try {
    last = JSON.parse(await getValue(LAST_SYNC_KEY, 'null')) ?? {};
  } catch (error) {
    console.error('[psnppp] could not read the last sync time:', error);
  }
  let lists = [];
  try {
    lists = readSyncable(storage).syncable;
  } catch (error) {
    console.error('[psnppp] could not count the lists:', error);
  }
  return {
    syncedAt: Number.isFinite(last.at) ? last.at : null,
    revision: Number.isFinite(last.revision) ? last.revision : null,
    lists: lists.length,
    games: countGames(lists),
  };
}
