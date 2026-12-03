/**
 * PSNP++ - Icon And Backup Styles
 * ===============================
 *
 * The stylesheet's gold icon, backup list and narrow-viewport rules, which sit
 * after the panel rules in the cascade.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { TOKENS, INDICATOR_ID, PANEL_ID, EDGE_INSET_PX, TYPE } from './theme-tokens.mjs';

const t = TOKENS;

export const EXTRAS_CSS = `/* ---- the owner's gold icons (2026-12-03) --------------------------------
   img elements, so the page's own img rules are cleared here at id
   specificity: a site stylesheet that sets max-width, height:auto, borders or
   lazy-load opacity on every img would otherwise resize or hide these. */
#${INDICATOR_ID} .psnppp-ic,
#${PANEL_ID} .psnppp-ic {
  display: inline-block;
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  min-width: 0;
  max-width: none;
  opacity: 1;
  vertical-align: middle;
  object-fit: contain;
  image-rendering: auto;
}

#${INDICATOR_ID} .psnppp-ic { align-self: center; margin-left: 7px; }

#${INDICATOR_ID} .psnppp-spin { animation: psnppp-spin 1.1s linear infinite; }

@keyframes psnppp-spin { to { transform: rotate(360deg); } }

#${PANEL_ID} .psnppp-tab {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

#${PANEL_ID} .psnppp-tab .psnppp-ic { opacity: .5; transition: opacity .15s ease; }
#${PANEL_ID} .psnppp-tab[aria-selected="true"] .psnppp-ic,
#${PANEL_ID} .psnppp-tab:hover .psnppp-ic { opacity: 1; }

#${PANEL_ID} .psnppp-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

#${PANEL_ID} .psnppp-btn .psnppp-ic { width: 12px; height: 12px; }

#${PANEL_ID} .psnppp-stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  margin-bottom: 12px;
}

#${PANEL_ID} .psnppp-stat {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 7px 4px 6px;
  background: ${t.sunken};
  border: 1px solid ${t.hairline};
  border-radius: 3px;
}

#${PANEL_ID} .psnppp-stat .psnppp-ic { width: 18px; height: 18px; margin-bottom: 2px; }

#${PANEL_ID} .psnppp-stat b {
  font-family: ${TYPE.data};
  font-size: 13px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: ${t.bright};
}

#${PANEL_ID} .psnppp-stat span {
  font-family: ${TYPE.display};
  font-size: 8px;
  font-weight: 700;
  letter-spacing: .12em;
  text-transform: uppercase;
  color: ${t.quiet};
}

#${PANEL_ID} .psnppp-row .psnppp-rowic { width: 22px; height: 22px; }

/* Shrinks before the button wraps: a long meta line used to push Restore onto
   a line of its own. The confirm still wraps under, as it is 100% wide. */
#${PANEL_ID} .psnppp-row > .psnppp-rowmain { flex: 1 1 0; }

/* The way back after a halt, so it leads the list and wears the one gold edge. */
#${PANEL_ID} .psnppp-row-server {
  padding: 7px 8px;
  margin-bottom: 4px;
  border: 1px solid ${t.bronzeDim};
  border-radius: 3px;
  background: linear-gradient(90deg, rgba(240, 193, 23, .08), transparent);
}

#${PANEL_ID} .psnppp-row-server + .psnppp-row { border-top: 0; }

#${PANEL_ID} .psnppp-empty {
  display: flex;
  align-items: center;
  gap: 8px;
}

#${PANEL_ID} .psnppp-empty .psnppp-ic { width: 22px; height: 22px; }

/* The quality floor, not announced anywhere in the UI: a widget that animates
   through a vestibular disorder is a bug, and every transition above is
   decoration over an instant state change. */
@media (prefers-reduced-motion: reduce) {
  #${INDICATOR_ID},
  #${INDICATOR_ID} .psnppp-rail,
  #${INDICATOR_ID} .psnppp-label {
    transition: none;
  }
  #${INDICATOR_ID}.psnppp-pop .psnppp-sheen { animation: none; }
  #${INDICATOR_ID} .psnppp-spin { animation: none; }
  /* Same id+class specificity as the rule that turns the snap on, so this
     wins on being LATER in the sheet rather than needing !important — the
     same reasoning theme.mjs already documents for every other selector here. */
  #${INDICATOR_ID}.psnppp-dock-snap { transition: none; }
}

/* Narrow viewports: the plate keeps its metal and loses its width. */
@media (max-width: 420px) {
  #${INDICATOR_ID} .psnppp-label { padding: 6px 8px 6px 6px; max-width: 46vw; }
  #${PANEL_ID} { width: calc(100vw - ${EDGE_INSET_PX * 2}px); }
}
`;
