/**
 * PSNP++ - Sync Log
 * =================
 *
 * The Discord trees a sync cycle, a backup, a restore or a halt posts: what is worth a line, the rows each one
 * carries, and the once-a-day latches that keep a repeating fault from drowning the log.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { DEFAULT_MAX_ATTEMPTS } from '../sync/sync-cycle.mjs';
import { easternDay } from '../storage/backup.mjs';
import { describeDelta, deltaIsEmpty } from '../ui/chip-text.mjs';
import { HALT_LOG_KEY, STARTUP_LOG_KEY } from '../constants/storage-keys.mjs';

// =============================================================================
// Constants
// =============================================================================

/** One "Script Started" per this window, not one per page view. */
const STARTUP_LOG_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Turn one cycle's delta into the trees the log should carry.
 *
 * Split into up to four so a busy cycle reads as short trees rather than one
 * long one — the server batches them into a single message anyway, and a tree
 * per kind of change survives truncation far better than one that lists
 * everything.
 *
 * Named games are already bounded by the delta (20 per kind); `Count` carries
 * the exact number regardless, so a big first sync still tells the truth
 * about scale without reproducing the library.
 */
const gameRows = (named) => (named ?? []).map((g) => ['Game', `${g.title} (${g.list})`]);

// =============================================================================
// Cycle Logging
// =============================================================================

/**
 * Is there anything about this cycle worth a log line?
 *
 * Exported and named rather than inlined at the call site because the FIRST
 * version of this was `result.changed` alone, and that silently excluded the
 * single most obvious event — you adding a game. `changed` means the cycle
 * wrote to localStorage, which only happens on the receiving end; a local edit
 * is pushed up and writes nothing. Being a function means a test can hold it
 * to that.
 */
export function shouldLogCycle(result) {
  if (result == null || result.status !== 'synced') return false;
  return result.changed === true || !deltaIsEmpty(result.localDelta);
}

/** Log one finished sync cycle. */
export function logCycle(log, result) {
  // TWO deltas, because they answer different questions and only one of them
  // is about the person reading the log.
  //
  //   localDelta — what YOU did on this device since it last settled.
  //   delta      — what the cycle WROTE locally, i.e. what arrived from
  //                another device.
  //
  // The first version of this logged only `delta`, gated on `changed`, and so
  // said nothing at all when you added a game: your edit is PUSHED, it writes
  // nothing locally, `changed` stays false, and the edit is already on both
  // sides of `delta` so even a forced log would have reported zero. Adding a
  // game is the single most obvious thing to log and it was the one case that
  // could not appear.
  const local = result.localDelta ?? {};
  const received = result.delta ?? {};

  log(
    'Sync Completed',
    [
      ['Revision', result.revision],
      ['You changed', deltaIsEmpty(local) ? 'nothing' : describeDelta(local)],
      ['Received', deltaIsEmpty(received) ? 'nothing' : describeDelta(received)],
    ],
    '🔄',
  );

  if (local.gamesAdded > 0) {
    log('Games Added', [['Count', local.gamesAdded], ...gameRows(local.addedGames)], '➕');
  }
  if (local.gamesRemoved > 0) {
    log('Games Removed', [['Count', local.gamesRemoved], ...gameRows(local.removedGames)], '➖');
  }
  if (local.listsAdded > 0 || local.listsRemoved > 0) {
    log(
      'Lists Changed',
      [
        ['Added', local.listsAdded ?? 0],
        ['Removed', local.listsRemoved ?? 0],
      ],
      '📋',
    );
  }
  if (result.activeListRepair) {
    // ⚠️ on purpose. Nothing is broken now — we fixed it — but this is the
    // mechanism behind "the add-to-list button keeps disappearing", and it is
    // worth seeing every time it happens rather than only when someone thinks
    // to look.
    log(
      'Active List Repaired',
      [
        ['Reason', 'our write removed the list PSNP+ had bookmarked'],
        ['Was', result.activeListRepair.from],
        ['Now', result.activeListRepair.to],
      ],
      '⚠️',
    );
  }
  if (!deltaIsEmpty(received)) {
    log(
      'Received From Another Device',
      [
        ['Summary', describeDelta(received)],
        ...gameRows(received.addedGames),
        ...gameRows(received.removedGames).map(([, v]) => ['Removed', v]),
      ],
      '📥',
    );
  }
}

/** Games across a set of lists, for the backup and restore lines. */
export function countGames(lists) {
  return (lists ?? []).reduce((n, list) => n + (Array.isArray(list?.games) ? list.games.length : 0), 0);
}

/**
 * The rows a restore reports: which snapshot, when it was taken, what it held.
 *
 * The backup id carries its own timestamp (`psnppp.backup.<ms>`, see
 * backup.mjs), so "when" is read from the id rather than looked up again.
 */
export function restoreLogRows(id, restored) {
  const at = Number(String(id).split('.').pop());
  const taken = Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : 'unknown';
  return [
    ['Backup', id],
    ['Taken', taken],
    ['Lists', Array.isArray(restored) ? restored.length : 0],
    ['Games', countGames(restored)],
  ];
}

// =============================================================================
// Outcome Logging
// =============================================================================

/**
 * Which fault, if any, a finished cycle is — the key the dedupe latch uses.
 *
 * Null for a cycle that synced, so the latch clears and the NEXT occurrence
 * of a fault is reported rather than suppressed for the life of the page.
 */
export function outcomeFault(result) {
  if (result?.status === 'conflict') return 'conflict';
  // Per cause, so a device that goes from one halt to the other reports both.
  if (result?.status === 'corrupt') return `corrupt:${result.reason === 'missing' ? 'missing' : 'unreadable'}`;
  return null;
}

/**
 * The trees for a cycle that did NOT sync.
 *
 * Both were silent before: the chip turned red and nothing said so anywhere
 * else. A conflict is every attempt rejected by the server — another device
 * writing faster than this one can re-merge — and unreadable lists are the
 * one halt that stops the user's own data from being touched.
 */
export function logOutcome(log, result) {
  if (result?.status === 'conflict') {
    log(
      'Sync Conflicted',
      [
        ['Revision', result.revision],
        ['Attempts', DEFAULT_MAX_ATTEMPTS],
        ['Reason', 'another device kept writing while this one merged'],
      ],
      '⚠️',
    );
    return;
  }
  if (result?.status === 'corrupt' && result.reason === 'missing') {
    log(
      'Sync Halted (Lists Gone)',
      [
        ['Revision', result.revision],
        [
          'Reason',
          'this device has no saved lists, but it had lists at its last sync (PSNP+ Clear, or site data wiped)',
        ],
        ['Next', 'right-click the chip, Backups, restore the Server copy'],
      ],
      '❌',
    );
    return;
  }
  if (result?.status === 'corrupt') {
    log(
      'Sync Halted (Unreadable Lists)',
      [
        ['Revision', result.revision],
        ['Reason', 'the saved lists did not parse'],
        ['Next', 'right-click the chip and restore a backup'],
      ],
      '❌',
    );
  }
}

// =============================================================================
// Daily And Startup Logs
// =============================================================================

/**
 * Should this halt be logged? Once per cause per Eastern day per device.
 *
 * The page latch alone let every page load post the same ❌ again (2026-12-03: three
 * identical trees in a row). A storage failure answers yes,
 * because a halt that is never reported is worse than one reported twice.
 */
export async function claimDailyLog(fault, now, { getValue, setValue }) {
  const stamp = `${fault}@${easternDay(now)}`;
  try {
    if ((await getValue(HALT_LOG_KEY, null)) === stamp) return false;
    await setValue(HALT_LOG_KEY, stamp);
  } catch (error) {
    console.error('[psnppp] could not read the halt log latch:', error);
  }
  return true;
}

/**
 * Wrap the backup writer so every snapshot actually taken is logged.
 *
 * `save` is saveDailyBackup, which returns null when today's slot is already
 * spent and an id when it wrote one; only the write is worth a line. The
 * reason is the one the cycle gave: `force` is set when the merge would remove
 * something on this device, which is the case a backup exists for.
 */
export function withBackupLog(save, log) {
  return async (lists, now, options = {}) => {
    const id = await save(lists, now, options);
    if (id != null) {
      log(
        'Backup Taken',
        [
          ['Reason', options.force ? 'the merge removes something on this device' : 'first merge of the day'],
          ['Lists', Array.isArray(lists) ? lists.length : 0],
          ['Games', countGames(lists)],
        ],
        '💾',
      );
    }
    return id;
  };
}

/**
 * Has it been long enough since the last "Script Started" to log another?
 *
 * Stored rather than remembered, because every navigation on psnprofiles.com
 * is a new page and a new module instance. Never throws: a storage failure
 * degrades to not logging the line, which is the harmless direction.
 */
export async function shouldLogStartup() {
  try {
    const last = Number(await GM.getValue(STARTUP_LOG_KEY, 0)) || 0;
    if (Date.now() - last < STARTUP_LOG_INTERVAL_MS) return false;
    await GM.setValue(STARTUP_LOG_KEY, Date.now());
    return true;
  } catch {
    // If the throttle cannot be read or written, skip the line: a missing row beats a repeated one.
    return false;
  }
}
