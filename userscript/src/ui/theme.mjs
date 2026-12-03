/**
 * PSNP++ - Theme
 * ==============
 *
 * The whole visual language of the widget: four trophy metals over graphite,
 * one engraved type treatment, and one scoped stylesheet.
 *
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { CHIP_CSS } from './theme-css-chip.mjs';
import { PANEL_CSS } from './theme-css-panel.mjs';
import { EXTRAS_CSS } from './theme-css-extras.mjs';

// =============================================================================
// Design Notes
// =============================================================================

/*
 * WHY THESE COLOURS. This script lives on psnprofiles.com, beside PSNP+, whose
 * own palette is greys plus gold and bronze (#e0e0e0 / #646464 / #292b2d /
 * #f0c117 / #E2AA51 / #DD8301 / #a77b34) with #ba4b47 for errors — a trophy
 * palette. The chip used to ignore all of it and paint itself in stock
 * Bootstrap (#198754 / #6c757d / #dc3545), which said nothing about trophies,
 * nothing about sync, and could have come off any admin dashboard.
 *
 * So the states are a TIER LADDER, the way everything else in this hobby is
 * ranked: bronze is the entry tier (nothing earned yet — sync is not set up),
 * silver is work in progress, gold is an offer worth taking, platinum is the
 * completed set. Settled states are LOCKED: on PSNProfiles an unearned trophy
 * is a dim grey silhouette, so a chip with nothing to say is an unlit engraved
 * plate. The metal only exists while the chip needs the user, which is what
 * makes it mean anything.
 *
 * SCOPING. Every selector below starts at #${INDICATOR_ID} or #${PANEL_ID}, and
 * every rule targets a .psnppp-* class rather than a bare element. We are a
 * guest on a page we do not own: nothing here may reach out of the widget, and
 * page styles must not reach in. Class selectors (0,2,0) are used instead of
 * element selectors so an ordinary `.form input` on the host page cannot win a
 * specificity tie against us.
 *
 * There are exactly TWO `!important` declarations, both on .psnppp-link, and
 * they are there because specificity cannot save us from an author
 * `!important`: a page rule as ordinary as `a { color: #06c !important }` beats
 * any selector we can write. Links are the most globally-styled element on the
 * web, and those two properties are the difference between "our design" and
 * "obviously broken" — a blue underlined TRIPPIXN.COM in a graphite footer
 * reads as a bug. Nothing else here gets one; if a third is ever tempting,
 * that is a sign the widget is fighting the page rather than sitting on it.
 */

export * from './theme-tokens.mjs';

// =============================================================================
// Stylesheet
// =============================================================================

const STYLE_ID = 'psnppp-style';

/** Documents that already carry the stylesheet. Keyed weakly so tests can't leak. */
const styled = new WeakSet();

export const CSS = CHIP_CSS + PANEL_CSS + EXTRAS_CSS;

// =============================================================================
// Installing
// =============================================================================

/**
 * Put the stylesheet in the document, once.
 *
 * Tolerant of a document that has no head (a `@run-at document-start` race, or
 * the minimal fakes the tests build): it degrades to no styles rather than
 * throwing out of createIndicator, which would leave the user with no chip at
 * all — the same reasoning as start()'s migration try/catch.
 */
export function installStyles(doc) {
  if (!doc || styled.has(doc)) return null;
  // The WeakSet is module state, so a second evaluation of this module — the
  // bundle imported twice, or an old and a new version of the script both
  // enabled — starts with an empty one and would append a second full copy of
  // the sheet. Ask the document, which is the authority.
  if (doc.getElementById?.(STYLE_ID)) {
    styled.add(doc);
    return null;
  }
  const host = doc.head ?? doc.documentElement ?? doc.body;
  if (!host || typeof host.appendChild !== 'function') return null;
  if (typeof doc.createElement !== 'function') return null;

  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  host.appendChild(style);
  styled.add(doc);
  return style;
}
