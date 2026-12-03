/**
 * PSNP++ - Icons
 * ==============
 *
 * The gold icons as img elements for the chip and the panel. An icon
 * is decoration beside a word that already says the same thing, so a page
 * that refuses data: images loses only the picture: the img hides itself and
 * the label stays.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { ICON_DATA } from './icon-data.mjs';

/** Is there an icon by this name? */
export function hasIcon(name) {
  return Object.hasOwn(ICON_DATA, name);
}

/** Point an existing icon at another picture; an unknown name hides it. */
export function setIcon(img, name) {
  if (!hasIcon(name)) {
    img.style.display = 'none';
    return;
  }
  img.style.display = '';
  img.setAttribute('src', ICON_DATA[name]);
}

/** A decorative img for `name`, class `className`, hidden if it cannot load. */
export function makeIcon(doc, name, className = 'psnppp-ic') {
  const img = doc.createElement('img');
  img.className = className;
  img.setAttribute('alt', '');
  img.setAttribute('aria-hidden', 'true');
  img.setAttribute('draggable', 'false');
  img.setAttribute('data-icon', name);
  img.addEventListener?.('error', () => {
    img.style.display = 'none';
  });
  setIcon(img, name);
  return img;
}
