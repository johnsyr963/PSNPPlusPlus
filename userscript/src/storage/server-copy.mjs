/**
 * PSNP++ - Server Copy
 * ====================
 *
 * The way back when this device's lists are gone. PSNP+'s Clear button or a
 * wipe of psnprofiles.com's site data leaves nothing for a local backup to
 * beat, and the sync halts so the empty device cannot delete every list on the
 * server; the server still holds them, so this writes them back. Whatever is
 * on the device first goes somewhere safe: readable lists into a backup,
 * unreadable bytes into their own GM value.
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

import { fromDoc } from '../sync/doc.mjs';
import { readSyncable, writeSyncable } from './lists-bridge.mjs';
import { LISTS_KEY, UNREADABLE_KEY } from '../constants/storage-keys.mjs';

/** The id the Backups tab's server row restores under. */
export const SERVER_COPY_ID = 'server';

/** Where unreadable list bytes are kept before the server copy replaces them. */

/** Does the raw value parse to an array, so a backup can hold what it reads as? */
function parsesToArray(raw) {
  try {
    return Array.isArray(JSON.parse(raw));
  } catch {
    // Not JSON at all: the caller keeps the bytes instead.
    return false;
  }
}

/**
 * Replace this device's lists with the server's. Resolves to {revision, lists}.
 *
 * Nothing here touches base: once storage equals the server, the next cycle's
 * three-way merge finds the same change on both sides and settles on the
 * server's document. A server holding no lists is refused, since writing
 * nothing over something is never what this button is for.
 */
export async function restoreServerCopy({ storage, client, saveBackup, setValue, now = Date.now() }) {
  const { revision, doc } = await client.getState();
  const lists = fromDoc(doc);
  if (lists.length === 0) throw new Error('The server has no lists to restore');

  const raw = storage.getItem(LISTS_KEY);
  if (raw != null) {
    if (parsesToArray(raw)) {
      await saveBackup(readSyncable(storage).syncable, now);
    } else {
      await setValue(UNREADABLE_KEY, raw);
    }
  }
  writeSyncable(storage, lists);
  return { revision, lists };
}
