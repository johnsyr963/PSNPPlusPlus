/**
 * PSNP++ - Chip States
 * ====================
 *
 * The states the status chip can be in: label, tier, click action and icon of each, and the hint a
 * tooltip adds per action.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

// =============================================================================
// States
// =============================================================================

/**
 * `action` is what a LEFT-CLICK does from that state, and it is the whole
 * reason the chip tracks its own state.
 *
 * PSNP+ renders its list view from localStorage at render time and this script
 * writes behind it, so a cycle that changed something leaves the drawn page
 * showing stale lists. Forcing a re-render would mean reaching into PSNP+'s
 * internals, which breaks on their next update — so the reload stays the
 * user's, and the chip that tells them to reload is the thing that does it.
 * Running another sync from there is a guaranteed no-op: the merge already
 * settled, so the second cycle writes nothing and the page stays just as stale.
 *
 * There is deliberately no auto-reload. The user may be mid-scroll or mid-edit,
 * and yanking the page out from under them is worse than the friction.
 *
 * `tier` is the trophy tier the state wears (see theme.mjs). It replaced a raw
 * hex `color` per state, which is what let the chip drift into stock Bootstrap
 * greens and reds. Reading it as a ladder: `locked` is settled and recedes,
 * `bronze` is the entry tier nothing has been earned from yet, `silver` is work
 * in progress, `gold` is an offer worth taking, `platinum` is the completed set
 * waiting to be claimed, `fault` is the one tier that is not a metal at all.
 *
 * `pops` is whether arriving in this state fires the sheen — the signature. It
 * is true for exactly the states that need the user to do something, which is
 * the only reason to spend a flourish. Settled and in-flight states never pop.
 */
export const STATES = {
  idle:         { label: 'Sync',         tier: 'locked',   action: 'sync',   pops: false, icon: 'syncing' },
  syncing:      { label: 'Syncing',      tier: 'silver',   action: 'sync',   pops: false, icon: 'syncing' },
  synced:       { label: 'Synced',       tier: 'locked',   action: 'sync',   pops: false, icon: 'synced' },
  reload:       { label: 'Reload page',  tier: 'platinum', action: 'reload', pops: true,  icon: 'reload' },
  offline:      { label: 'Offline',      tier: 'fault',    action: 'sync',   pops: true,  icon: 'offline' },
  conflict:     { label: 'Conflict',     tier: 'fault',    action: 'sync',   pops: true,  icon: 'conflict' },
  unconfigured: { label: 'Set up sync',  tier: 'bronze',   action: 'sync',   pops: true,  icon: 'key' },
  // This device's lists are gone or unreadable, so the cycle refused to run
  // (sync-cycle.mjs). Its own state so the chip shows the halt, not a conflict.
  halted:       { label: 'Sync halted',  tier: 'fault',    action: 'sync',   pops: true,  icon: 'halted' },
  // A userscript cannot silently self-install — that would be a security hole
  // — so this is an offer, not an update. The click opens the install page in
  // a NEW tab (see onUpdate below); it deliberately does not navigate the
  // current psnprofiles.com tab away.
  update:       { label: 'Update ready', tier: 'gold',     action: 'update', pops: true,  icon: 'update' },
  // PSNP+ saves its lists in a shape this build does not understand, so the
  // sync cycle never runs at all (see compat.mjs). `sync` stays the action: the
  // check re-runs at the top of every cycle, so a click is the way back the
  // moment PSNP++ is updated — and a click that cannot make things worse is the
  // right thing to leave under a chip that has just refused to touch anything.
  incompatible: { label: 'Sync paused',  tier: 'fault',    action: 'sync',   pops: true,  icon: 'incompatible' },
  // A localStorage write threw — almost always a full quota (see
  // storage-guard.mjs). The page is now showing a change that is NOT in storage,
  // and storage is what the sync cycle reads, so this is the one state that says
  // the data itself is untrustworthy rather than reporting on data we trust.
  // `sync` stays the action: a cycle re-reads storage and re-reports, which is
  // the only useful thing a click can do about a quota this script cannot free.
  storage:      { label: 'Save failed',  tier: 'fault',    action: 'sync',   pops: true,  icon: 'warning' }
};


// =============================================================================
// Click Hints
// =============================================================================

/** What clicking the chip does in each state, shown as its tooltip hint. */
export const CLICK_HINT = {
  sync: 'click to sync now, right-click for settings.',
  reload: 'click to reload the page, right-click for settings.',
  update: 'click to install the update, right-click for settings.'
};
