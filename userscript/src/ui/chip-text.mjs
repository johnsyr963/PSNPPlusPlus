/**
 * PSNP++ - Chip Text
 * ==================
 *
 * What the status chip says about a finished cycle: the one-line delta, the state and tooltip a result maps to,
 * the painter that keeps the reload and update offers alive, and the insecure-endpoint warning.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { isAllowedEndpoint } from '../storage/config.mjs';

// =============================================================================
// Helpers
// =============================================================================

const countOf = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

// =============================================================================
// Describing Results
// =============================================================================

/**
 * A cycle's delta as one short human phrase, e.g. "+3 games, -1 list linked".
 *
 * Zero counters are omitted rather than printed as "0 games": the whole value
 * of this line is that everything in it actually happened. When nothing
 * countable moved but the cycle still wrote — a rename, or a reorder, neither
 * of which the five counters track — it falls back to a vague-but-true phrase
 * instead of an inventory of zeros.
 *
 * Exported so the settings history can render entries with the same words the
 * tooltip used at the time, rather than a second dialect of the same data.
 */
export function describeDelta(delta) {
  if (delta == null) return 'lists updated';
  const parts = [];
  if (delta.gamesAdded > 0) parts.push(`+${countOf(delta.gamesAdded, 'game')}`);
  if (delta.gamesRemoved > 0) parts.push(`-${countOf(delta.gamesRemoved, 'game')}`);
  if (delta.listsAdded > 0) parts.push(`+${countOf(delta.listsAdded, 'list')}`);
  if (delta.listsRemoved > 0) parts.push(`-${countOf(delta.listsRemoved, 'list')}`);
  if (delta.listsLinked > 0) parts.push(`${countOf(delta.listsLinked, 'list')} linked`);
  return parts.length > 0 ? parts.join(', ') : 'lists updated';
}

/**
 * Maps a finished sync cycle to the indicator's state + tooltip detail.
 *
 * PSNP+ renders its list view from localStorage at render time, and this
 * script writes to localStorage behind it — an already-drawn page keeps
 * showing stale data until reload, by design (we do not reach into PSNP+'s
 * internals to force a re-render). `changed` is runSyncCycle's own truthful
 * report of whether the cycle actually wrote, so a sync that changed
 * something gets a state that says so; a sync that changed nothing (the
 * common case) keeps the plain "Synced" text unchanged.
 *
 * Note this only decides what a SINGLE cycle reports. Keeping the reload offer
 * alive across the quiet cycle that follows is createIndicatorPainter's job.
 *
 * Pure and exported so this mapping is pinned directly, without needing a
 * real sync cycle or a DOM.
 */
export function describeSyncResult(result) {
  if (result.status === 'synced') {
    return result.changed
      ? {
          state: 'reload',
          detail:
            `Revision ${result.revision} — ${describeDelta(result.delta)} — ` +
            'reload the page to see your updated lists',
        }
      : { state: 'synced', detail: `Revision ${result.revision}` };
  }
  if (result.status === 'corrupt' && result.reason === 'missing') {
    return {
      state: 'halted',
      detail:
        'This device has no saved lists any more (cleared?) — nothing was synced. ' +
        'Right-click, open Backups and restore the Server copy.',
    };
  }
  if (result.status === 'corrupt') {
    return {
      state: 'halted',
      detail: 'Your PSNP+ list data looks unreadable — nothing was synced. ' + 'Right-click to restore a backup.',
    };
  }
  return { state: 'conflict', detail: 'Could not settle — try again' };
}

// =============================================================================
// Painter
// =============================================================================

/**
 * Wraps `indicator.setState` so that `reload` and `update` are each STICKY
 * until something more important than a quiet cycle displaces them.
 *
 * `reload` is an affordance, not a status. Writing to localStorage goes through
 * the setItem patch this script installs, so our own write wakes watchLists,
 * which debounces 3s and runs a second cycle — one that correctly finds nothing
 * to do and reports `changed === false`. Letting that repaint the chip 'synced'
 * took the reload offer away about three seconds after making it, while PSNP+'s
 * drawn list was still stale. Executed end-to-end: the chip went
 * `reload -> synced` and the click silently reverted from "reload" to "sync".
 *
 * `update` is the same shape of problem: the update check runs once after the
 * first sync and every 30 minutes after, but every OTHER sync cycle in
 * between — on every load, focus and edit — would otherwise paint over the
 * offer with a plain 'synced' within seconds of it appearing.
 *
 * PRIORITY, when both are pending: reload wins. `reload` means a merge
 * already wrote real data to this device that PSNP+'s already-drawn page is
 * not showing yet — a correctness issue for the data on screen right now.
 * `update` is a discretionary offer for next time, and clicking it opens the
 * install page in a NEW tab (a userscript cannot self-install), so it does
 * nothing to get the stale page to reload. Showing 'update' instead would
 * make it easy to click "install" and forget the reload entirely, leaving
 * PSNP+ showing stale lists with no visible reminder. So: `update` is
 * recorded the instant it arrives (nothing is lost) but stays hidden behind a
 * pending `reload` until the page actually reloads and this whole closure is
 * destroyed — at which point the next session's check can offer it again.
 *
 * Only 'synced' and 'syncing' are ever suppressed by either sticky flag —
 * errors ('offline', 'conflict') always show through, exactly as before this
 * state existed. Neither flag is ever cleared by this function; the only
 * thing that should clear either is a page load.
 */
export function createIndicatorPainter(setState) {
  let awaitingReload = false;
  let reloadDetail = '';
  let updateAvailable = false;
  let updateDetail = '';
  // Sticky, and never cleared. A write that failed is not undone by a later one
  // succeeding: the change the user made in between is gone either way, and a
  // chip that quietly went green again would be the silent-failure this whole
  // guard exists to end. It clears on reload, like everything else here.
  let saveFailed = false;
  let storageDetail = '';
  return (state, detail = '') => {
    if (state === 'reload') {
      awaitingReload = true;
      reloadDetail = detail;
    }
    if (state === 'update') {
      updateAvailable = true;
      updateDetail = detail;
    }
    if (state === 'storage') {
      saveFailed = true;
      storageDetail = detail;
    }
    // FIRST of the three, and the only one that outranks `reload`.
    //
    // A failed write means the page is showing a change that is not in storage,
    // and storage is what the sync cycle reads. Every other state below is a
    // report about data we trust; this one says the data is wrong. Reloading on
    // top of it would DISCARD the unsaved change and replace the warning with a
    // settled chip, so `reload` must not be able to paint over it.
    if (saveFailed && state !== 'storage') {
      setState('storage', storageDetail);
      return;
    }
    if (awaitingReload && (state === 'synced' || state === 'syncing' || state === 'update')) {
      setState('reload', reloadDetail);
      return;
    }
    if (updateAvailable && (state === 'synced' || state === 'syncing')) {
      setState('update', updateDetail);
      return;
    }
    setState(state, detail);
  };
}

// =============================================================================
// Endpoint Warning
// =============================================================================

// Names the panel, not the numbered prompt menu it replaced: "choose 1" was an
// instruction for a dialog that no longer exists, and this tooltip is the only
// place a grandfathered http endpoint is ever mentioned.
const INSECURE_ENDPOINT_WARNING =
  'WARNING: this endpoint is not https, so your sync key is sent unencrypted. ' +
  'Right-click the chip and change it on the Sync tab.';

/**
 * Prefix a chip detail with a warning when the endpoint is not https.
 *
 * `isAllowedEndpoint` is enforced when an endpoint is SAVED, which does nothing
 * for one that was already stored before the check existed — that install keeps
 * sending `X-Sync-Key` in cleartext on every cycle, silently and forever.
 *
 * Warn, do not block. Refusing to sync would break a working setup to punish a
 * setting the user cannot see, and the fix is two clicks away in the menu this
 * message names.
 */
export function decorateDetail(detail, endpoint) {
  // The warning first, sync state after. A prefix rather than a separate chip
  // state because it is not about the sync: an insecure endpoint is true
  // whether the last cycle succeeded or failed, and spending a chip state on it
  // would hide whichever of the two came second.
  const lines = [];
  if (!isAllowedEndpoint(endpoint)) lines.push(INSECURE_ENDPOINT_WARNING);
  if (detail) lines.push(detail);
  return lines.join('\n');
}

/** Does this delta describe anything at all? */
export function deltaIsEmpty(d) {
  if (d == null) return true;
  return !(d.gamesAdded || d.gamesRemoved || d.listsAdded || d.listsRemoved || d.listsLinked);
}
