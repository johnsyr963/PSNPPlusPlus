/**
 * PSNP++ - Storage Keys
 * =====================
 *
 * Every GM and localStorage key this script reads or writes, in one place.
 *
 * The text of each key is on users' devices already, so none of it may change:
 * a renamed key reads as "nothing stored" on every install.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

// =============================================================================
// PSNP+ Keys
// =============================================================================

/** localStorage: PSNP+'s own lists, the one thing this script syncs. */
export const LISTS_KEY = 'psnpp-lists';

/** localStorage: PSNP+'s private state, where it records its version and the active list. */
export const SCRIPT_STATE_KEY = 'psnpp-scriptstate';

// =============================================================================
// PSNP++ Keys
// =============================================================================

/** GM key prefix of every value this script owns, and the one it had before the rename. */
export const KEY_PREFIX = 'psnppp.';
export const OLD_KEY_PREFIX = 'psnpsync.';

export const ENDPOINT_KEY = 'psnppp.endpoint';
export const SECRET_KEY = 'psnppp.key';
export const BASE_KEY = 'psnppp.base';
export const BACKUP_INDEX_KEY = 'psnppp.backups';
/** A backup's id is this prefix plus its timestamp in ms. */
export const BACKUP_ID_PREFIX = 'psnppp.backup.';
export const POSITION_KEY = 'psnppp.chipPosition';
export const UNREADABLE_KEY = 'psnppp.unreadableLists';
export const LAST_SYNC_KEY = 'psnppp.lastSync';
export const HALT_LOG_KEY = 'psnppp.haltLogged';
export const STARTUP_LOG_KEY = 'psnppp.lastStartupLog';
export const PSNP_PLUS_VERSION_KEY = 'psnppp.psnpPlusVersion';
export const UPDATE_STATE_KEY = 'psnppp.updateCheck';

// =============================================================================
// Retired Keys
// =============================================================================

/** Retired with the panel's Log tab (2026-08-10); migrate.mjs still reaps it. */
export const RETIRED_HISTORY_KEY = 'psnppp.history';
