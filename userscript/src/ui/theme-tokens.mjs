/**
 * PSNP++ - Theme Tokens
 * =====================
 *
 * The palette, tiers, ids, layout numbers and type stacks shared by the stylesheet
 * and the positioning code, so a value changed here moves both together.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

// =============================================================================
// Palette
// =============================================================================

/**
 * The palette, as four named groups.
 *
 * `bronze`, `gold` and `fault` are PSNP+'s own hex values, verbatim, so the two
 * widgets read as siblings rather than as strangers sharing a page. `plate` is
 * one step darker than PSNP+'s #292b2d for the same reason in reverse — close
 * enough to belong, different enough to tell apart at a glance.
 */
export const TOKENS = {
  plate: '#1b1d1f',
  sunken: '#141618',
  control: '#24272a',
  hairline: '#26292b',
  edge: '#33373a',
  quiet: '#646464',
  engrave: '#8a8d91',
  data: '#cfd2d5',
  bright: '#e0e0e0',
  bronze: '#dd8301',
  bronzeDim: '#a77b34',
  silver: '#c3c6cc',
  gold: '#f0c117',
  platinum: '#a9d6ea',
  fault: '#ba4b47',
  faultDim: '#5c3230',
  // The same red as `fault`, in the form rgba() needs. Written out because a
  // hand-converted `rgba(186, 75, 71, …)` elsewhere in the sheet would keep the
  // old colour after `fault` changed, with nothing to catch it.
  faultRgb: '186, 75, 71',
};

// =============================================================================
// Tiers
// =============================================================================

/**
 * The metal each state can wear, and the colour of that metal.
 *
 * The single source of truth: the `.psnppp-tier-*` rules are GENERATED from
 * this below, and indicator.mjs's STATES table names these keys. A tier added
 * here and forgotten in the CSS used to be a silently unstyled chip.
 *
 * `locked` maps to no metal at all — it is the settled look, and it is the one
 * entry whose colour is the plate's own edge.
 */
export const TIERS = {
  locked: TOKENS.edge,
  bronze: TOKENS.bronze,
  silver: TOKENS.silver,
  gold: TOKENS.gold,
  platinum: TOKENS.platinum,
  fault: TOKENS.fault,
};

/** The settled tier: no metal, and the only one that lets the chip recede. */
export const LOCKED_TIER = 'locked';

// =============================================================================
// Layout
// =============================================================================

export const INDICATOR_ID = 'psnppp-indicator';
export const PANEL_ID = 'psnppp-panel';

/**
 * Layout numbers that BOTH the stylesheet and the positioning code need.
 *
 * They live here, and the CSS below interpolates them, because the alternative
 * is a literal in the sheet and a copy of it in JS: widen the panel in CSS
 * alone and panel.mjs keeps clamping against the old width, so the panel hangs
 * off the edge of the screen with nothing to catch it.
 */
export const PANEL_WIDTH_PX = 300;
export const EDGE_INSET_PX = 12;
export const CHIP_FALLBACK_SIZE = { width: 120, height: 26 };
/**
 * How long the post-drop snap to an edge takes. Shared with indicator.mjs,
 * which uses the same number for the timeout that lifts the transition class
 * back off — a mismatch there would either cut the animation short or leave
 * the chip laggily tracking the next drag through a stale transition.
 */
export const DOCK_SNAP_MS = 220;
export const Z_LAYER = 99999;
export const PLATE_SHADOW = '0 1px 4px rgba(0, 0, 0, .45)';

// =============================================================================
// Type
// =============================================================================

/**
 * Type, in three roles, none of them loaded over the network.
 *
 * A userscript that pulls a webfont into someone else's page costs them a
 * request and adds a CSP surface for a decoration — so the personality has to
 * come from the treatment, not the family.
 *
 * DISPLAY is how trophy plates are actually engraved: small, heavy, uppercase,
 * widely tracked. DATA is monospace with tabular figures, because revisions,
 * list counts and timestamps are columns of numbers, and because PSNP+ itself
 * reaches for `font-family: monospace` for the same job. BODY is a plain system
 * sans, deliberately unremarkable, so the engraved caps stay the widget's voice.
 */
export const TYPE = {
  display: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  data: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  body: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
};
