/**
 * PSNP++ - Chip Geometry
 * ======================
 *
 * Where the status chip may sit: clamping onto the viewport, docking to a side, and the drag and resize timings
 * that go with it. Pure, so it runs in node.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { CHIP_FALLBACK_SIZE, EDGE_INSET_PX } from './theme.mjs';

// =============================================================================
// Constants
// =============================================================================

/** Kept clear of the viewport edges so the chip is always grabbable. */
export const EDGE_MARGIN = 8;

/**
 * Anything below this is a click with a shaky hand, not a drag.
 *
 * Without it, the pointerup at the end of a 1px "drag" would both save a new
 * position and swallow the click — so a plain click on a chip in the `reload`
 * state would silently fail to reload the page, which is the one state where
 * the click is the whole point.
 */
export const DRAG_THRESHOLD_PX = 4;

/** How long the resize stream must be quiet before the chip is re-docked. */
export const RESIZE_SETTLE_MS = 120;

/** Used only when the element cannot be measured yet (never rendered). */
export const FALLBACK_SIZE = CHIP_FALLBACK_SIZE;

/** The value when it is a finite number, else the fallback. */
export const finiteOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);

// =============================================================================
// Clamping
// =============================================================================

/**
 * Clamp one axis so a box of `size` stays inside `view`, `margin` from each end.
 *
 * Exported because the panel needs exactly this for its horizontal placement,
 * and a second hand-written copy of the expression is how the two drift.
 *
 * The Math.max against the margin matters when the box is bigger than the
 * viewport: the "furthest allowed" edge would otherwise be a negative number,
 * and clamping to it would push the box off the top-left instead of pinning it
 * to the corner it can still be reached from.
 */
export function clampAxis(value, size, view, margin = EDGE_MARGIN) {
  const furthest = Math.max(margin, finiteOr(view, 0) - Math.max(0, finiteOr(size, 0)) - margin);
  return Math.min(Math.max(finiteOr(value, margin), margin), furthest);
}

/**
 * Force a position inside the viewport.
 *
 * This is the guarantee that the chip can never end up unreachable, and it runs
 * in three places: while dragging, when a saved position is restored, and on
 * every resize. The resize case is the one that actually bites — a position
 * saved at the right-hand edge of a 3440px monitor is several thousand pixels
 * off-screen when the same profile syncs to a laptop, and there is no way to
 * drag back something you cannot see.
 *
 * Pure, and exported, so the arithmetic is pinned without a DOM.
 *
 * Non-finite inputs (a corrupted GM value, a NaN from a missing measurement)
 * collapse to the margin rather than propagating NaN into element.style, which
 * browsers ignore — leaving the chip wherever it happened to be with a saved
 * position that can never be corrected.
 */
export function clampToViewport(position, size, viewport, margin = EDGE_MARGIN) {
  return {
    left: clampAxis(position?.left,
      finiteOr(size?.width, FALLBACK_SIZE.width), viewport?.width, margin),
    top: clampAxis(position?.top,
      finiteOr(size?.height, FALLBACK_SIZE.height), viewport?.height, margin)
  };
}

/** A stored position is only usable if both numbers survived the round trip. */
export function isUsablePosition(position) {
  return position != null
    && typeof position === 'object'
    && Number.isFinite(position.left)
    && Number.isFinite(position.top);
}

// =============================================================================
// Docking
// =============================================================================

/** Either dock side, or nothing else — used to sanitise anything read back from storage. */
export function isDockSide(value) {
  return value === 'left' || value === 'right';
}

/**
 * Which side — left or right — a box at `left` (of `width`, in a viewport of
 * `viewWidth`) is nearer to.
 *
 * Distance-based rather than a raw midpoint comparison so it reads the same
 * way clampAxis does, but the two are equivalent: `left < view - left - width`
 * reduces to `left + width/2 < view/2` — the box's own centre against the
 * viewport's. Ties go left, arbitrarily but deterministically.
 */
export function sideFor(left, width, viewWidth) {
  const view = finiteOr(viewWidth, 0);
  const distLeft = Math.max(0, finiteOr(left, 0));
  const distRight = view - distLeft - Math.max(0, finiteOr(width, 0));
  return distRight < distLeft ? 'right' : 'left';
}

/**
 * The `left` that docks a box of `width` flush against `side`, `inset` from
 * the edge.
 *
 * Built entirely out of clampAxis — the same "never off-screen, pin to the
 * reachable corner if the box is too big" guarantee the chip's own drag
 * clamp already relies on — rather than a second copy of its furthest-edge
 * arithmetic. `view` and `-view` are values guaranteed to overshoot each
 * extreme (a viewport cannot be negative), so clampAxis pulls them back to
 * exactly the far or near edge.
 */
export function dockedLeft(side, width, viewWidth, inset = EDGE_INSET_PX) {
  const view = finiteOr(viewWidth, 0);
  return side === 'right'
    ? clampAxis(view, width, view, inset)
    : clampAxis(-view, width, view, inset);
}
