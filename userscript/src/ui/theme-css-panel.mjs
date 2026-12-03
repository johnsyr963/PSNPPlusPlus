/**
 * PSNP++ - Panel Styles
 * =====================
 *
 * The stylesheet for the settings panel: frame, tabs, rows, buttons and footer.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { TOKENS, INDICATOR_ID, PANEL_ID, PANEL_WIDTH_PX, EDGE_INSET_PX, Z_LAYER, TYPE } from './theme-tokens.mjs';

const t = TOKENS;

export const PANEL_CSS = `/* ---- the panel --------------------------------------------------------- */

#${PANEL_ID} {
  position: fixed;
  z-index: ${Z_LAYER};
  width: ${PANEL_WIDTH_PX}px;
  max-width: calc(100vw - ${EDGE_INSET_PX * 2}px);
  max-height: calc(100vh - ${EDGE_INSET_PX * 2}px);
  overflow: auto;
  background: ${t.plate};
  border: 1px solid ${t.edge};
  border-radius: 3px;
  box-shadow: 0 6px 22px rgba(0, 0, 0, .55);
  color: ${t.engrave};
  font-family: ${TYPE.body};
  font-size: 12px;
  line-height: 1.45;
}

#${PANEL_ID} .psnppp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 10px;
  border-bottom: 1px solid ${t.edge};
}

/* The mark, drawn rather than fetched.
   Same geometry and tokens as scripts/icon.html, built from two boxes per
   glyph: no image request, so nothing to 404 and nothing for psnprofiles.com's
   CSP to refuse, and it stays crisp at any zoom.

   Each plus is ONE element: the box is the vertical stroke, its ::before is the
   crossbar. Sized in fractional pixels because the crossbar has to sit centred
   on the arm — round it and the cross lands half a pixel off and reads as a
   smear rather than a glyph. */
#${PANEL_ID} .psnppp-mark {
  position: relative;
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
}

/* Only the PANEL's mark gets a plate of its own. The chip already IS a plate,
   and nesting one inside the other is a box in a box: it reads as a stray
   button sitting inside the status pill rather than as a wordmark. */
#${PANEL_ID} .psnppp-mark {
  border-radius: 4px;
  background:
    radial-gradient(120% 100% at 22% 8%, rgba(255,255,255,.07), rgba(255,255,255,0) 55%),
    linear-gradient(158deg, ${t.control} 0%, ${t.plate} 48%, ${t.sunken} 100%);
  box-shadow:
    inset 0 0 0 1px rgba(169,214,234,.16),
    inset 0 1px 0 rgba(255,255,255,.05);
}

/* Proportions taken from scripts/icon.html rather than guessed, so the mark and
   the installed icon are the same drawing at two sizes:
     glyph pair : plate  = 0.62   (11.2px of 18)
     stroke     : arm    = 0.34   (1.8px of 5.2)
     gap        : glyph  = 0.18   (0.9px)
   The first version filled 89% of the plate and the arms ran almost to the
   edge — it read as crowded rather than as a mark with air around it. */
#${PANEL_ID} .psnppp-mark i {
  position: absolute;
  top: 6.4px;
  width: 1.8px;
  height: 5.2px;
  border-radius: 1px;
  background: linear-gradient(180deg, #ffdf72 0%, ${t.gold} 46%, #c8960b 100%);
}
#${PANEL_ID} .psnppp-mark i::before {
  content: '';
  position: absolute;
  left: -1.7px;
  top: 1.7px;
  width: 5.2px;
  height: 1.8px;
  border-radius: 1px;
  background: inherit;
}
#${PANEL_ID} .psnppp-mark i:first-child,
#${INDICATOR_ID} .psnppp-mark i:first-child { left: 5.1px; }
#${PANEL_ID} .psnppp-mark i:last-child,
#${INDICATOR_ID} .psnppp-mark i:last-child { right: 5.1px; }

/* The chip is inline-flex with align-items:stretch, and an item with a definite
   height does not stretch — so without this the mark pins to the top edge and
   sits 6px above the label's optical centre. The margin gives it the same 8px
   inset the label already has. */
/* No mark on the chip. It is 26px of someone else's page and the rail already
   identifies it; a logo in there read as clutter at every size tried. The panel
   carries the branding, where there is room for it. */


#${PANEL_ID} .psnppp-brand {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

/* The version sits with the wordmark rather than in the footer: it is the first
   thing anyone needs when reporting that something is wrong. */
#${PANEL_ID} .psnppp-version {
  font-family: ${TYPE.display};
  font-size: 9px;
  letter-spacing: .08em;
  color: ${t.quiet};
  padding: 1px 5px;
  border: 1px solid ${t.hairline};
  border-radius: 999px;
  white-space: nowrap;
}

/* Footer: two quiet links, weighted below everything actionable above them. */
#${PANEL_ID} .psnppp-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-top: 1px solid ${t.edge};
  background: linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,.18) 100%);
}

#${PANEL_ID} .psnppp-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border: 1px solid ${t.hairline};
  border-radius: 5px;
  background: ${t.control};
  font-family: ${TYPE.display};
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .1em;
  text-transform: uppercase;
  transition: color 120ms ease, border-color 120ms ease, background 120ms ease;
  /* The sheet's only two !important declarations. See the header: specificity
     cannot beat an author !important, and "a { color: #06c !important }" is an
     ordinary thing for a site to ship. Blue underlined links in a graphite
     footer read as broken, not as different. */
  color: ${t.engrave} !important;
  text-decoration: none !important;
}
#${PANEL_ID} .psnppp-link:hover {
  color: ${t.bright} !important;
  border-color: ${t.edge};
  background: ${t.plate};
}
#${PANEL_ID} .psnppp-link svg { width: 11px; height: 11px; fill: currentColor; display: block; }
#${PANEL_ID} .psnppp-foot .psnppp-spacer { flex: 1 1 auto; }

#${PANEL_ID} .psnppp-title {
  font-family: ${TYPE.display};
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .14em;
  text-transform: uppercase;
  color: ${t.engrave};
}

#${PANEL_ID} .psnppp-tabs {
  display: flex;
  gap: 0;
  border-bottom: 1px solid ${t.edge};
}

#${PANEL_ID} .psnppp-tab {
  flex: 1 1 0;
  padding: 8px 4px;
  background: transparent;
  border: 0;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  font-family: ${TYPE.display};
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .12em;
  text-transform: uppercase;
  text-align: center;
  color: ${t.quiet};
}

#${PANEL_ID} .psnppp-tab:hover { color: ${t.engrave}; }

/* Deliberately NOT gold. Gold is spent once in this panel, on Save — the one
   control that writes anything. A gold tab underline competed with it and made
   "which tab am I on" look as urgent as "this is the button that commits". */
#${PANEL_ID} .psnppp-tab[aria-selected="true"] {
  color: ${t.bright};
  border-bottom-color: ${t.bright};
}

#${PANEL_ID} .psnppp-pane { padding: 10px; }

#${PANEL_ID} .psnppp-field { margin-bottom: 10px; }

#${PANEL_ID} .psnppp-fieldlabel {
  display: block;
  margin-bottom: 4px;
  font-family: ${TYPE.display};
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .12em;
  text-transform: uppercase;
  color: ${t.quiet};
}

#${PANEL_ID} .psnppp-input {
  display: block;
  width: 100%;
  padding: 6px 7px;
  background: ${t.sunken};
  border: 1px solid ${t.edge};
  border-radius: 2px;
  font-family: ${TYPE.data};
  font-size: 11px;
  line-height: 1.4;
  color: ${t.bright};
}

#${PANEL_ID} .psnppp-input:focus-visible {
  outline: 2px solid ${t.platinum};
  outline-offset: 1px;
}

#${PANEL_ID} .psnppp-hint {
  margin-top: 4px;
  font-size: 11px;
  color: ${t.quiet};
}

#${PANEL_ID} .psnppp-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 7px 0;
  border-top: 1px solid ${t.hairline};
}

#${PANEL_ID} .psnppp-row:first-child { border-top: 0; }

#${PANEL_ID} .psnppp-rowmain {
  flex: 1 1 auto;
  min-width: 0;
  font-family: ${TYPE.data};
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: ${t.data};
  overflow-wrap: anywhere;
}

#${PANEL_ID} .psnppp-rowmeta {
  display: block;
  font-size: 10px;
  color: ${t.quiet};
}

#${PANEL_ID} .psnppp-empty {
  padding: 4px 0 2px;
  color: ${t.quiet};
}

#${PANEL_ID} .psnppp-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  padding-top: 2px;
}

#${PANEL_ID} .psnppp-btn {
  padding: 5px 10px;
  background: ${t.control};
  border: 1px solid ${t.edge};
  border-radius: 2px;
  cursor: pointer;
  font-family: ${TYPE.display};
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .1em;
  text-transform: uppercase;
  color: ${t.engrave};
}

#${PANEL_ID} .psnppp-btn:hover { border-color: ${t.quiet}; color: ${t.bright}; }

#${PANEL_ID} .psnppp-btn:focus-visible {
  outline: 2px solid ${t.platinum};
  outline-offset: 1px;
}

#${PANEL_ID} .psnppp-btn-key { color: ${t.gold}; border-color: ${t.bronzeDim}; }
#${PANEL_ID} .psnppp-btn-key:hover { color: ${t.gold}; border-color: ${t.gold}; }

#${PANEL_ID} .psnppp-btn-danger { color: ${t.fault}; border-color: ${t.faultDim}; }
#${PANEL_ID} .psnppp-btn-danger:hover { color: ${t.fault}; border-color: ${t.fault}; }

#${PANEL_ID} .psnppp-close {
  padding: 2px 6px;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 2px;
  cursor: pointer;
  font-family: ${TYPE.body};
  font-size: 14px;
  line-height: 1;
  color: ${t.quiet};
}

#${PANEL_ID} .psnppp-close:hover { color: ${t.bright}; }

#${PANEL_ID} .psnppp-close:focus-visible {
  outline: 2px solid ${t.platinum};
  outline-offset: 1px;
}

#${PANEL_ID} .psnppp-message {
  padding: 8px 10px;
  border-top: 1px solid ${t.edge};
  font-size: 11px;
  color: ${t.engrave};
  overflow-wrap: anywhere;
}

#${PANEL_ID} .psnppp-message-error {
  color: ${t.fault};
  background: rgba(${t.faultRgb}, .08);
}

/* Full width, under the row it belongs to. Sitting beside the timestamp
   squeezed both into two ragged columns and put "Replace lists" — the only
   destructive control in the widget — where it read as an afterthought. */
#${PANEL_ID} .psnppp-confirm {
  flex: 1 0 100%;
  padding: 4px 0 2px;
  color: ${t.engrave};
}

#${PANEL_ID} .psnppp-confirm .psnppp-actions { padding-top: 6px; }

`;
