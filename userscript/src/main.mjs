/**
 * PSNP++ - Main Entry Point
 * =========================
 *
 * Entry point: wires the cycle to page events and the status chip.
 *
 * Triggers are page load, a debounced local change, tab focus, and the chip
 * itself. There is no idle polling loop.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { createTreeLog } from './logging/treelog.mjs';
import { currentDevice } from './logging/device.mjs';
import {
  withBackupLog,
  shouldLogStartup,
  shouldLogCycle,
  logCycle,
  logOutcome,
  outcomeFault,
  claimDailyLog,
} from './logging/sync-log.mjs';
import { createSyncClient, gmRequest } from './sync/sync-client.mjs';
import { loadConfig } from './storage/config.mjs';
import { saveDailyBackup } from './storage/backup.mjs';
import { loadBase, saveBase } from './storage/base.mjs';
import { watchLists } from './storage/lists-bridge.mjs';
import { migrateGmStorage } from './storage/migrate.mjs';
import { installStorageGuard, describeStorageFailure } from './storage/storage-guard.mjs';
import { runSyncCycle } from './sync/sync-cycle.mjs';
import {
  checkPsnpPlusCompat,
  describeIncompatibility,
  readPsnpPlusVersion,
  recordPsnpPlusVersion,
} from './sync/compat.mjs';
import { createIndicator } from './ui/indicator.mjs';
import { describeFailure } from './ui/panel-text.mjs';
import { describeSyncResult, createIndicatorPainter, decorateDetail } from './ui/chip-text.mjs';
import { openSettings, confirmAdoptions, handleSyncNowClick } from './ui/settings.mjs';
import {
  checkForUpdate,
  currentScriptVersion,
  loadUpdateState,
  saveUpdateState,
  UPDATE_META_URL,
  UPDATE_INSTALL_URL,
} from './ui/update-check.mjs';
import { LAST_SYNC_KEY } from './constants/storage-keys.mjs';

// =============================================================================
// Constants
// =============================================================================

const CHANGE_DEBOUNCE_MS = 3000;

// =============================================================================
// Startup
// =============================================================================

/** Boot the script: migrate old storage, mount the chip, and start syncing. */
export async function start() {
  // Before anything reads GM storage. An install that predates the PSNP++
  // rename has its endpoint, key, base and backups under the old psnpsync.*
  // names; without this the first read after the update finds nothing and the
  // device presents as brand new.
  //
  // Caught rather than allowed to propagate: start() is called
  // fire-and-forget, so a throw here would abort start() entirely and the chip
  // would never be created — leaving the user with no visible sync, no
  // settings menu, and no restore menu. Continuing is safe because the
  // migration only ever deletes an old name after the new one is written, so a
  // failure part-way leaves every value readable under at least one name; the
  // worst case is a device that asks for its key again and re-derives its base
  // from one ordinary merge, the same cost a genuinely new device pays.
  try {
    await migrateGmStorage();
  } catch (error) {
    console.error('[psnppp] GM storage migration failed:', error);
  }

  // `let`, and the handlers below read it rather than close over a value: they
  // only ever run after createIndicator has returned, and the panel needs the
  // chip element to anchor itself to now that the chip can be anywhere.
  // eslint-disable-next-line prefer-const -- the closure below reads it before createIndicator returns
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
      window.open(UPDATE_INSTALL_URL, '_blank', 'noopener');
    },
  });
  document.body.appendChild(indicator.element);

  // Fire-and-forget: the chip's default corner is a perfectly good corner, so a
  // storage failure here must cost the user a remembered position, never the
  // status widget itself. restorePosition already swallows and reports its own
  // errors; the catch is belt and braces for the promise itself.
  indicator.restorePosition().catch((error) => {
    console.error('[psnppp] could not restore the chip position:', error);
  });

  // Every repaint in sync() goes through this, never indicator.setState
  // directly — that is what keeps the reload offer alive across the quiet
  // cycle our own write provokes.
  const paint = createIndicatorPainter(indicator.setState);

  // A no-op until the first config load. The catch below logs through this, so
  // a throw BEFORE the first assignment — loadConfig itself failing — would
  // otherwise ReferenceError inside the handler and replace the real failure
  // with a logger bug, which is the exact inversion this whole module avoids.
  // Declared before the storage guard for the same reason: its handler logs
  // through this too.
  let treeLog = () => {};
  let lastFaultLogged = null;

  // Watch every localStorage write, PSNP+'s included.
  //
  // Installed here, after `paint` exists and before the first sync, so a failure
  // has somewhere to be reported to. It does not change what happens after a
  // failed write — it still throws, exactly as it does today — it makes the
  // failure VISIBLE. Without it, a full quota means PSNP+ keeps its in-memory
  // copy, the page goes on showing the change, and the next cycle syncs the old
  // bytes under a settled chip: a green light over lost data.
  installStorageGuard(window.localStorage, {
    onFailure: (failure) => {
      const message = describeStorageFailure(failure);
      console.error(`[psnppp] ${message}`, failure.error);
      // Its own try/catch: this runs inside someone else's throwing write, and
      // a repaint that failed must not replace their error with ours.
      try {
        paint('storage', message);
        // ❌: the page is showing a change that is not in storage. Deduped on
        // the key, because a full quota fails every write that follows.
        if (lastFaultLogged !== `storage:${failure.key}`) {
          lastFaultLogged = `storage:${failure.key}`;
          treeLog(
            'Storage Write Failed',
            [
              ['Key', failure.key],
              ['Bytes', failure.bytes],
              ['Error', message],
            ],
            '❌',
          );
        }
      } catch (error) {
        console.error('[psnppp] could not report the storage failure:', error);
      }
    },
  });

  let running = false;
  let pending = false;
  let timer = null;

  // sync() must never reject: the indicator calls it fire-and-forget
  // (onSyncNow/onSettings above, and the watchLists/visibilitychange callbacks
  // below all do `void sync()`), so an uncaught rejection here becomes an
  // unhandled promise rejection and the chip can stick on "Syncing…" forever.
  // The try/catch/finally below guarantees a terminal indicator state and
  // clears `running` no matter what throws — including a collision thrown by
  // applyAdoptions inside runSyncCycle, which is allowed to propagate here on
  // purpose so a single bad cycle fails loudly (visible "Offline" state, retried
  // on the next trigger) rather than being swallowed and silently skipped.
  async function sync() {
    if (running) {
      // A trigger arrived mid-cycle — the client allows up to a 15s timeout,
      // longer than the 3s debounce below, so this is not rare. Remember it and
      // run once more after the current cycle finishes instead of dropping it:
      // watchLists's poll only fires on a storage *change*, so a dropped
      // request would otherwise stay unsynced until the next reload, focus, or
      // manual click.
      pending = true;
      return;
    }
    running = true;
    try {
      const config = await loadConfig();
      // Rebound each cycle: the endpoint or key can change from the settings
      // panel between one sync and the next, and a logger closed over the old
      // pair would post to the previous server or 401 forever.
      treeLog = createTreeLog({ endpoint: config.endpoint, key: config.key, device: currentDevice() });
      if (!config.key) {
        paint('unconfigured', 'Click to set up sync (or right-click for settings)');
        return;
      }

      // Once per page load, not once per cycle: syncs fire on focus and on
      // every debounced edit, and a startup line per cycle would drown the
      // events worth reading.
      // Gated on STORAGE, not an in-memory flag. psnprofiles.com is a classic
      // multi-page site: every navigation is a fresh page load and a fresh
      // module, so a per-load flag would post this 100+ times a day and bury
      // the events worth reading under identical noise.
      if (await shouldLogStartup()) {
        treeLog(
          'Script Started',
          [
            ['Version', currentScriptVersion() ?? 'unknown'],
            ['PSNP+ Version', readPsnpPlusVersion(window.localStorage) ?? 'unknown'],
            ['Endpoint', config.endpoint],
          ],
          '🚀',
        );
      }
      // Before anything is read for a merge, pushed, or written back: does
      // PSNP+ still save its lists in a shape this build understands? An
      // incompatibility FAILS CLOSED — the cycle never starts, so there is no
      // push and no write to localStorage, and the user's lists sit exactly
      // where PSNP+ left them. Acting on a shape we do not understand is the
      // one outcome worse than not syncing at all.
      //
      // Placed after the key check because an unconfigured install is not
      // syncing anyway, and before paint('syncing') so the chip never claims to
      // be doing work it has already decided not to do. checkPsnpPlusCompat is
      // specified never to throw; it is not wrapped again here because the
      // whole body of sync() is already inside the try that owns that promise.
      const compat = checkPsnpPlusCompat(window.localStorage);
      void recordPsnpPlusVersion(compat.version);

      if (!compat.ok) {
        paint('incompatible', decorateDetail(describeIncompatibility(compat), config.endpoint));
        // ⚠️ marks a fault, per the emoji set the server routes on. A halt is
        // the loudest ordinary event there is: syncing has stopped and the user
        // will not necessarily notice a chip colour change.
        // Deduped on the reason, not merely rate-limited. Cycles fire on load,
        // on every tab focus and on every debounced edit, so a PSNP+ update
        // that breaks compat would otherwise emit ⚠️ forever, on every device,
        // for as long as the user browses. A CHANGING reason still reports.
        if (lastFaultLogged !== `halt:${compat.code}`) {
          lastFaultLogged = `halt:${compat.code}`;
          treeLog(
            'Sync Halted',
            [
              ['Reason', compat.reason ?? compat.code ?? 'unknown'],
              ['Code', compat.code ?? 'none'],
              ['PSNP+ Version', compat.version ?? 'unknown'],
            ],
            '⚠️',
          );
        }
        return;
      }

      paint('syncing');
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
        now: Date.now(),
      });
      const { state, detail } = describeSyncResult(result);
      paint(state, decorateDetail(detail, config.endpoint));
      if (result.status === 'synced') {
        // For the panel's stats row. A failed write only costs that row a stale time.
        GM.setValue(LAST_SYNC_KEY, JSON.stringify({ at: Date.now(), revision: result.revision })).catch((error) =>
          console.error('[psnppp] could not note the sync time:', error),
        );
      }
      // A clean cycle clears the latch, so the NEXT occurrence of the same
      // fault is reported rather than suppressed for the life of the page. A
      // cycle that did not sync is a fault of its own, deduped the same way as
      // the halt and the failure below: cycles fire on every load and focus.
      const fault = outcomeFault(result);
      if (fault == null) {
        lastFaultLogged = null;
      } else if (lastFaultLogged !== fault) {
        lastFaultLogged = fault;
        try {
          // A halt repeats on every page load until the user acts, so it is
          // posted once a day; a conflict clears itself and keeps the page latch.
          const daily = fault.startsWith('corrupt') ? await claimDailyLog(fault, Date.now(), GM) : true;
          if (daily) logOutcome(treeLog, result);
        } catch (error) {
          console.error('[psnppp] could not post the outcome log:', error);
        }
      }

      if (shouldLogCycle(result)) {
        // Only cycles that WROTE are logged. Syncs fire on every load, focus
        // and debounced edit, and logging the quiet ones would post to Discord
        // every couple of minutes while the user simply browses.
        //
        // Its own try/catch: the log is a nicety and the sync is the product,
        // so a failed post must never repaint a successful sync as "Offline".
        // INSIDE the guard, not beside it — this runs after a cycle that has
        // already written to localStorage, and anything thrown out here reaches
        // the outer catch and tells that lie.
        try {
          logCycle(treeLog, result);
        } catch (error) {
          console.error('[psnppp] could not post the sync log:', error);
        }
      }
    } catch (error) {
      // Network or server trouble must never block the page or lose local edits;
      // the next load or focus retries. String(), not error.message: a thrown
      // non-Error (e.g. `throw null`) must not itself make sync() reject.
      paint('offline', describeFailure(error, 'Sync failed'));
      // Its own try, and that is not paranoia: this runs INSIDE the catch, so
      // anything thrown here escapes past sync()'s handler as an unhandled
      // rejection — the logger destroying the report of the failure it exists
      // to report. `error.message` is a property read on an object we did not
      // construct and can be a getter that throws.
      try {
        // Same dedupe as the halt above: a sidecar that is down produces one
        // failure per load and per focus, indefinitely.
        const reason = String(error && error.message ? error.message : error);
        if (lastFaultLogged !== `fail:${reason}`) {
          lastFaultLogged = `fail:${reason}`;
          treeLog(
            'Sync Failed',
            [
              ['Error', reason],
              ['Type', error && error.name ? error.name : typeof error],
            ],
            '❌',
          );
        }
      } catch {
        /* the paint above already told the user */
      }
    } finally {
      running = false;
      if (pending) {
        pending = false;
        void sync();
      }
    }
  }

  // Known, accepted quirk: onChange fires synchronously from the patched
  // setItem, but the debounce below means the actual writeSyncable() call (and
  // the sync it triggers) lands ~3s later — outside watchLists's own absorb
  // window. That delayed write reads as a fresh external change and wakes a
  // second sync cycle. This terminates rather than looping: the second cycle's
  // fingerprint comparison finds storage already equal to the merged result
  // (changed === false) and writes nothing. Net cost is one extra network
  // round-trip per user edit — bounded, not free, and not worth "fixing" by
  // e.g. reaching into watchLists's absorb state from here.

  watchLists(window.localStorage, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void sync();
    }, CHANGE_DEBOUNCE_MS);
  });

  window.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void sync();
  });

  // checkForUpdate is specified to never throw or reject — every one of its
  // own failure modes (a dead endpoint, an HTML body, a malformed @version)
  // resolves to {available:false}. This try/catch is defense in depth only,
  // so that even a bug in it could never chain into the sync path above: this
  // runs strictly AFTER the first sync settles, entirely through `paint`
  // (never indicator.setState), and touches no sync-cycle state.
  async function checkUpdateAndPaint() {
    const currentVersion = currentScriptVersion();
    // No GM_info -> no honest baseline to compare a fetched version against.
    // Silently skip rather than risk offering an update against a guess.
    if (!currentVersion) return;
    try {
      const { available, latest } = await checkForUpdate({
        currentVersion,
        metaUrl: UPDATE_META_URL,
        loadState: loadUpdateState,
        saveState: saveUpdateState,
      });
      if (available) {
        paint('update', `Version ${latest} is available`);
        treeLog(
          'Update Available',
          [
            ['Installed', currentScriptVersion() ?? 'unknown'],
            ['Latest', latest],
          ],
          '🆙',
        );
      }
    } catch (error) {
      console.error('[psnppp] update check failed:', error);
    }
  }

  // Only THIS first call chains into the update check — watchLists, the
  // focus listener and the chip's own click all call sync() directly. The
  // check is throttled to once per 30 minutes internally anyway, but this
  // keeps it to at most once per page load instead of racing every trigger.
  void sync().then(() => {
    void checkUpdateAndPaint();
  });
}

// Auto-start only in a real browser. Guarded so this module can be imported
// under Node's test runner (to exercise openSettings against fake GM/window
// globals, the same way sync-cycle.mjs runs against fake storage and a fake
// server) without a `document` global — nothing above this line touches
// `document` at module-eval time, only inside functions that run when called.
//
// WARNING: this guard is what starts the userscript. esbuild emits the
// `typeof document` check verbatim into the IIFE bundle, and `document` exists
// at `@run-at document-start`, so it is true in the browser today — but adding
// `define: { document: ... }` to build.mjs would fold it to a constant and
// could silently disable the entire script with no build or test failure.
if (typeof document !== 'undefined') {
  // start() itself is not expected to reject (its own failure modes are inside
  // sync(), which cannot), but both call sites are fire-and-forget from an
  // event callback, so a `.catch()` is cheap insurance against an unhandled
  // rejection.
  const onStartError = (error) => console.error('[psnppp] start() failed:', error);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      start().catch(onStartError);
    });
  } else {
    start().catch(onStartError);
  }
}
