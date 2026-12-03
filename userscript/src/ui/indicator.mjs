/**
 * PSNP++ - Status Indicator
 * =========================
 *
 * A small draggable status chip.
 *
 * Deliberately does not splice itself into PSNP+'s DOM: PSNP+ re-renders its
 * list panel freely, and anything injected inside it would be destroyed. A
 * fixed-position element owned entirely by this script survives that.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { makeIcon, setIcon } from './icons.mjs';
import { POSITION_KEY } from '../constants/storage-keys.mjs';
import { installStyles, INDICATOR_ID, DOCK_SNAP_MS } from './theme.mjs';
import { STATES, CLICK_HINT } from './chip-states.mjs';
import {
  EDGE_MARGIN,
  DRAG_THRESHOLD_PX,
  RESIZE_SETTLE_MS,
  FALLBACK_SIZE,
  finiteOr,
  clampAxis,
  clampToViewport,
  isUsablePosition,
  isDockSide,
  sideFor,
  dockedLeft,
} from './chip-geometry.mjs';

// =============================================================================
// Position Storage
// =============================================================================

const readPosition = async () => {
  const stored = await GM.getValue(POSITION_KEY, null);
  if (typeof stored === 'string') {
    try {
      return JSON.parse(stored);
    } catch {
      // A garbled saved position falls back to the default dock.
      return null;
    }
  }
  return stored;
};

const writePosition = async (position) => GM.setValue(POSITION_KEY, position);

// =============================================================================
// Indicator
// =============================================================================

/**
 * The status chip.
 *
 * `loadPosition` / `savePosition` are injected rather than reached for, so the
 * drag can be exercised in node against a Map the same way backup.mjs is. They
 * default to GM storage, which is per-device by nature — exactly the scope this
 * wants, since "where the chip sits" is a property of the screen it sits on and
 * must never travel with the synced data.
 */
export function createIndicator({
  onSyncNow,
  onSettings,
  onReload,
  onUpdate,
  loadPosition = readPosition,
  savePosition = writePosition,
  onPositionError = (error) => console.error('[psnppp] chip position:', error),
} = {}) {
  installStyles(document);

  const element = document.createElement('div');
  element.id = INDICATOR_ID;
  element.setAttribute('role', 'button');
  // Reachable by keyboard, but never focused BY us — this is someone else's
  // page and stealing focus from it would be unforgivable in a status widget.
  element.setAttribute('tabindex', '0');

  const rail = document.createElement('span');
  rail.className = 'psnppp-rail';
  rail.setAttribute('aria-hidden', 'true');
  element.appendChild(rail);

  // The gold icon for the state, before the word (2026-12-03).
  const icon = makeIcon(document, STATES.idle.icon);
  element.appendChild(icon);

  const label = document.createElement('span');
  label.className = 'psnppp-label';
  element.appendChild(label);

  const sheen = document.createElement('span');
  sheen.className = 'psnppp-sheen';
  sheen.setAttribute('aria-hidden', 'true');
  element.appendChild(sheen);

  // The whole STATES entry, not copies of its fields: `action` and `tier` were
  // two hand-maintained caches of the same object, and the click dispatch read
  // one while the class composer read the other.
  //
  // Read at click time, not bound at wire-up time, so a state change is enough
  // to change what the chip does.
  let current = STATES.idle;
  let panelOpen = false;
  // True only for the CSS transition's duration, right after a drop. See
  // snapToNearestSide — kept in this same composer for the reason documented
  // on paintClasses itself: a second place that rebuilds className is a second
  // place that can erase this the moment anything else repaints the chip.
  let snapping = false;
  // The sheen, tracked like every other class input rather than read back out
  // of `element.className`. Three call sites used to re-derive it with
  // `.includes('psnppp-pop')` — a substring test against a live DOM string,
  // which is both a read of state we already own and a match that any future
  // class merely STARTING with `psnppp-pop` would satisfy.
  let popping = false;

  /**
   * The chip's class list, composed in ONE place.
   *
   * setState and setPanelOpen each used to rebuild `className` from scratch and
   * so erased each other's work: a background sync landing while the panel was
   * open dropped `psnppp-open` and faded the chip to .55 underneath its own
   * panel, and opening the panel wiped a running `psnppp-pop`.
   */
  const paintClasses = (pop = popping) => {
    popping = pop;
    element.className = [
      `psnppp-tier-${current.tier}`,
      popping ? 'psnppp-pop' : '',
      panelOpen ? 'psnppp-open' : '',
      snapping ? 'psnppp-dock-snap' : '',
    ]
      .filter(Boolean)
      .join(' ');
  };

  const viewport = () => ({
    width: globalThis.window?.innerWidth ?? 0,
    height: globalThis.window?.innerHeight ?? 0,
  });

  const rectOf = () => (typeof element.getBoundingClientRect === 'function' ? element.getBoundingClientRect() : null);

  const measure = () => {
    const rect = rectOf();
    return {
      width: rect?.width || element.offsetWidth || FALLBACK_SIZE.width,
      height: rect?.height || element.offsetHeight || FALLBACK_SIZE.height,
    };
  };

  /** null until the chip has been placed by hand; the CSS corner until then. */
  let position = null;
  // The default corner IS the right edge (see theme.mjs's `right: EDGE_INSET_PX`),
  // so this starts 'right' rather than null: getSide() has an honest answer for
  // the panel to open against even before the chip has ever been dragged.
  let dockSide = 'right';

  function apply(next) {
    position = next;
    element.style.left = `${next.left}px`;
    element.style.top = `${next.top}px`;
    // The stylesheet parks the chip with right/bottom, and PSNP+ parks its menu
    // with top/left. Either way both must be released, or the element is
    // anchored on opposing sides and left/top do nothing.
    element.style.right = 'auto';
    element.style.bottom = 'auto';
  }

  const place = (candidate, size = measure()) => apply(clampToViewport(candidate, size, viewport()));

  /**
   * Pin the chip flush against `side`, `top` pixels down, clamped onto screen.
   *
   * The one place `left` is ever computed for a docked chip — restorePosition,
   * handleResize and the post-drop snap all funnel through this, so "docked
   * right" means the same `left` everywhere rather than three independent
   * copies of dockedLeft's call that could drift apart.
   */
  function applyDocked(side, top, size = measure()) {
    dockSide = isDockSide(side) ? side : 'right';
    const view = viewport();
    apply({
      left: dockedLeft(dockSide, finiteOr(size?.width, FALLBACK_SIZE.width), view.width),
      top: clampAxis(top, finiteOr(size?.height, FALLBACK_SIZE.height), view.height, EDGE_MARGIN),
    });
    return position;
  }

  const persist = () => {
    if (position == null) return;
    // The call itself is inside the try: savePosition is injected, so a
    // SYNCHRONOUS throw from it would escape into the pointerup and resize
    // listeners rather than into `.catch`.
    try {
      Promise.resolve(savePosition({ ...position, side: dockSide })).catch(onPositionError);
    } catch (error) {
      onPositionError(error);
    }
  };

  /**
   * Restore the saved position, re-docked.
   *
   * A saved `side` is trusted outright; its absence means a position saved by
   * a build from before docking existed, and the nearest edge to that raw
   * `left` is derived once so the device migrates onto the new scheme instead
   * of sitting at a bespoke, no-longer-supported free position forever.
   *
   * Returned rather than awaited internally so a test can wait for it; start()
   * fires it and forgets, because a chip in its default corner is a perfectly
   * good chip and a storage failure must not cost the user their status widget.
   */
  async function restorePosition() {
    try {
      const stored = await loadPosition();
      if (!isUsablePosition(stored)) return null;
      const size = measure();
      const side = isDockSide(stored.side)
        ? stored.side
        : sideFor(stored.left, finiteOr(size.width, FALLBACK_SIZE.width), viewport().width);
      const corrected = applyDocked(side, stored.top, size);
      // Written back rather than only applied: if the clamp (or the dock
      // itself) moved it, the stored value is a position this device cannot
      // reach as-is, and leaving it there means every future load pays the
      // same correction.
      if (corrected.left !== stored.left || corrected.top !== stored.top || side !== stored.side) {
        persist();
      }
      return corrected;
    } catch (error) {
      onPositionError(error);
      return null;
    }
  }

  /**
   * Re-apply the dock after the window changes size. Only meaningful once
   * placed — an un-dragged chip is still sitting in the CSS corner, which is
   * already responsive on its own.
   *
   * `dockSide` is reused, never recomputed: the whole point is that a chip
   * docked right on a wide monitor is STILL docked right on a narrow one, not
   * whichever edge its old absolute `left` happens to be nearer today.
   */
  function handleResize() {
    if (position == null) return;
    const before = position;
    applyDocked(dockSide, position.top);
    if (position.left !== before.left || position.top !== before.top) persist();
  }

  /**
   * Resize fires in a continuous stream while a window is being dragged by its
   * corner — tens of events a second, each one measuring the chip and
   * writing to its style. Coalesced to one re-dock after the stream settles.
   *
   * A trailing timer rather than a leading one: the useful moment is the size
   * the window ENDS at, not the first size it passed through.
   */
  let resizeTimer = null;
  const onResize = () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      handleResize();
    }, RESIZE_SETTLE_MS);
  };

  globalThis.window?.addEventListener?.('resize', onResize);

  let drag = null;
  // Read and cleared by the click handler. A drag that ends over the chip fires
  // a click too, and a chip in the `reload` state would reload the page the
  // instant you finished moving it.
  //
  // Cleared again at the START of every gesture. A drag whose pointerup lands
  // somewhere without a click listener leaves the flag armed with nothing to
  // consume it, and it then spends itself on the next real press — one dead
  // click on Sync after moving the chip.
  let suppressClick = false;

  /** DRAG_THRESHOLD_PX below is what separates a click from a drag. */
  const onPointerDown = (event) => {
    // Left button / touch / pen only. `button` is undefined on synthetic events
    // in the tests, which is treated as the primary button.
    if ((event.button ?? 0) !== 0) return;
    // A new press is a clean slate: whatever the last gesture armed, it did not
    // get consumed, and it must not be spent on this one.
    suppressClick = false;
    const size = measure();
    // Never placed by hand: derive the current corner from the live rect so the
    // first drag does not teleport the chip to the top-left.
    const rect = rectOf();
    const start = position ?? clampToViewport({ left: rect?.left ?? 0, top: rect?.top ?? 0 }, size, viewport());
    drag = {
      pointerId: event.pointerId,
      originX: event.clientX ?? 0,
      originY: event.clientY ?? 0,
      startLeft: start.left,
      startTop: start.top,
      // Measured once here and reused for the whole gesture. The chip cannot
      // change size while it is being dragged, and re-measuring per move forced
      // a synchronous layout at pointer frequency (120Hz+) on a page we do not
      // own — write, read, write, every single move event.
      size,
      moved: false,
    };
    // Capture is NOT taken here. See takeCapture, below.
  };

  /**
   * Take pointer capture, once the gesture is genuinely a drag.
   *
   * Deliberately not on pointerdown. A captured pointer has its compatibility
   * mouse events retargeted to the CAPTURE TARGET, and `click` is dispatched at
   * the common ancestor of the retargeted mousedown/mouseup — which is a good
   * way to lose a click to an element that has no listener for it. Held off
   * until past DRAG_THRESHOLD_PX, a plain click never involves capture at all
   * and lands where it was aimed; a real drag still gets what capture is for,
   * tracking off the edge of the chip without a listener on the host document,
   * because by then the click is being suppressed anyway.
   *
   * Best-effort: it throws for a pointer id the browser no longer considers
   * active, and that must not abort a drag that is otherwise fine.
   */
  const takeCapture = (pointerId) => {
    try {
      element.setPointerCapture?.(pointerId);
    } catch {
      /* capture is an optimisation, not a requirement */
    }
  };

  const onPointerMove = (event) => {
    if (drag == null || (event.pointerId != null && event.pointerId !== drag.pointerId)) return;
    const dx = (event.clientX ?? 0) - drag.originX;
    const dy = (event.clientY ?? 0) - drag.originY;
    if (!drag.moved && Math.abs(dx) < DRAG_THRESHOLD_PX && Math.abs(dy) < DRAG_THRESHOLD_PX) return;
    // The threshold has just been crossed for the first time: this is a drag,
    // not a click, so it is now safe to capture.
    if (!drag.moved) takeCapture(drag.pointerId);
    drag.moved = true;
    place({ left: drag.startLeft + dx, top: drag.startTop + dy }, drag.size);
  };

  // Set by snapToNearestSide, cleared once the transition class has done its
  // job. Held here rather than inside the function so a second drop before the
  // first snap finishes cancels the earlier timer instead of two timers racing
  // to remove a class only one of them still owns.
  let snapTimer = null;

  /**
   * Lock the just-dropped chip onto whichever edge is nearer, keeping the
   * vertical spot it was dropped at.
   *
   * Animated via a CSS class (theme.mjs's `.psnppp-dock-snap`), not a JS
   * tween — the same division of labour the sheen pop already uses: this
   * function only ever toggles the class, and `prefers-reduced-motion` is the
   * stylesheet's decision alone, so there is exactly one place that has to
   * agree with the OS setting instead of a class toggle here and a matching
   * matchMedia check that could drift from it.
   */
  function snapToNearestSide(size) {
    const side = sideFor(position?.left ?? 0, finiteOr(size?.width, FALLBACK_SIZE.width), viewport().width);
    snapping = true;
    paintClasses();
    applyDocked(side, position?.top ?? 0, size);
    persist();
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => {
      snapping = false;
      paintClasses();
    }, DOCK_SNAP_MS);
  }

  /**
   * End the gesture. State is cleared BEFORE the capture is released, because
   * releasePointerCapture throws NotFoundError for a pointer the browser has
   * already forgotten — and a throw between the two used to leave `drag` set,
   * so the chip went on following the cursor with no button held down.
   */
  const endDrag = (event, { commit = true } = {}) => {
    if (drag == null || (event?.pointerId != null && event.pointerId !== drag.pointerId)) return;
    const { moved, pointerId, size } = drag;
    drag = null;
    try {
      element.releasePointerCapture?.(pointerId);
    } catch {
      /* already released, or never captured */
    }
    if (!commit || !moved) return;
    suppressClick = true;
    snapToNearestSide(size);
  };

  const onPointerUp = endDrag;
  const onPointerCancel = (event) => endDrag(event, { commit: false });

  /** Right-click opens the settings. */
  const onContextMenu = (event) => {
    event.preventDefault?.();
    onSettings();
  };

  // Every listener the chip installs on itself, in one list, so binding and
  // unbinding cannot fall out of step.
  const SURFACE_EVENTS = [
    ['pointerdown', onPointerDown],
    ['pointermove', onPointerMove],
    ['pointerup', onPointerUp],
    ['pointercancel', onPointerCancel],
    ['contextmenu', onContextMenu],
  ];

  const bindDrag = (target) => {
    for (const [type, handler] of SURFACE_EVENTS) target.addEventListener?.(type, handler);
  };
  const unbindDrag = (target) => {
    for (const [type, handler] of SURFACE_EVENTS) target.removeEventListener?.(type, handler);
  };

  bindDrag(element);

  /**
   * What the chip's primary action does right now.
   *
   * One function, called from both the pointer and the keyboard path. Written
   * out twice, a ninth state's action added to one and not the other would be a
   * keyboard-only regression that nothing announces.
   */
  const activate = () => {
    if (current.action === 'reload') onReload();
    else if (current.action === 'update') onUpdate();
    else onSyncNow();
  };

  element.addEventListener('click', () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    activate();
  });

  // Enter/Space on a focused chip do what a click does. The chip announces
  // itself as a button, so it has to behave like one.
  element.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
    event.preventDefault?.();
    activate();
  });

  function setState(state, detail = '') {
    // Both arguments are normalised to strings first, so this function is total
    // for ANY input rather than only for strings: Object.hasOwn coerces its key
    // (an object with a throwing toString would throw here), and `detail` goes
    // straight into a template literal (a Symbol would throw there).
    const name = typeof state === 'string' ? state : '';
    const text = typeof detail === 'string' ? detail : '';

    // Own-property lookup, not `STATES[name] ?? STATES.idle`. Every key on
    // Object.prototype ('constructor', 'toString', '__proto__', ...) resolves
    // truthy through the prototype chain, so `??` never fires for them and
    // `style` ends up as a function with no tier/label/action — which made this
    // THROW on `hint[0]`. setState must never throw for any input: it runs
    // inside a page we do not own.
    const style = Object.hasOwn(STATES, name) ? STATES[name] : STATES.idle;

    // The sheen fires on ARRIVAL, not on every repaint. Sync cycles run on
    // every load, focus and edit, and a chip that flashed on each of them
    // would be an ambient tic rather than the one-off it is meant to be.
    const arrived = style.tier !== current.tier;
    const pop = style.pops && arrived;
    current = style;

    if (pop) {
      // Restart the one-shot animation: the class has to leave and return, and
      // the layout read between the two is what makes the browser notice.
      // Confined to the pop, because that read is a forced synchronous layout
      // of the host document and every quiet sync used to pay for it.
      paintClasses(false);
      void element.offsetWidth;
    }
    paintClasses(pop);

    label.textContent = style.label;
    setIcon(icon, style.icon);
    // Turns while a sync is in flight; theme.mjs stills it under reduced motion.
    icon.className = style === STATES.syncing ? 'psnppp-ic psnppp-spin' : 'psnppp-ic';
    const hint = CLICK_HINT[style.action] ?? CLICK_HINT.sync;
    const title = text ? `PSNP++ — ${text}\n${hint[0].toUpperCase()}${hint.slice(1)}` : `PSNP++ — ${hint}`;
    element.title = title;
    // Screen readers do not read `title` on a div reliably, and the label alone
    // ("Offline") does not carry the reason the chip is offline.
    element.setAttribute('aria-label', title.replace(/\n/g, ' '));
  }

  /** Lets the panel mark the chip as open so it stops receding underneath it. */
  function setPanelOpen(open) {
    panelOpen = Boolean(open);
    paintClasses();
  }

  setState('idle');

  return {
    element,
    setState,
    setPanelOpen,
    restorePosition,
    handleResize,
    /**
     * Release every listener and timer this installed.
     *
     * Nothing in the userscript calls this — the chip lives as long as the page
     * does. It exists because the resize listener is on `window`, which outlives
     * the chip: a test that builds a chip per case was leaving one behind on
     * every one of them, all still firing, all still measuring detached
     * elements. A widget that cannot be taken down is a leak waiting for a
     * caller.
     */
    destroy() {
      try {
        globalThis.window?.removeEventListener?.('resize', onResize);
        unbindDrag(element);
        clearTimeout(resizeTimer);
        clearTimeout(snapTimer);
      } catch (error) {
        onPositionError(error);
      }
    },
    /** Where the chip is, or null while it still sits in its default corner. */
    getPosition: () => (position == null ? null : { ...position }),
    /**
     * Which edge the chip is docked to — 'left' or 'right', always. Defaults
     * to 'right' before the first drag or restore, matching the CSS corner
     * the chip actually sits in until then, so the panel always has a real
     * side to open away from instead of a third "unknown" case to handle.
     */
    getSide: () => dockSide,
  };
}
