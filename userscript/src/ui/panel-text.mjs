/**
 * PSNP++ - Panel Text
 * ===================
 *
 * The small text helpers the settings panel and its callers share: a failure as a sentence, a stamp, a count
 * and the stats row's "how long ago".
 *
 * Author:  Trippixn
 * Website: trippixn.com/psnppp
 * Server:  discord.gg/syria
 */

/**
 * Anything a caught value can be turned into for a person to read.
 *
 * Total by construction. `String(error?.message ?? error)` renders `throw null`
 * as the word "null" and `throw undefined` as "undefined" — and an object whose
 * `message` getter throws makes the coercion fault INSIDE the catch block that
 * was meant to contain it.
 */
export function describeFailure(error, fallback) {
  try {
    const text = typeof error?.message === 'string' && error.message
      ? error.message
      : String(error);
    return text && text !== 'null' && text !== 'undefined' && text !== '[object Object]'
      ? `${fallback}: ${text}`
      : `${fallback}.`;
  } catch {
    // A hostile error object (a throwing getter) still gets a plain message.
    return `${fallback}.`;
  }
}

/** A timestamp as a local date and time, or "unknown time" when it cannot be read. */
export const stamp = at => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? 'unknown time' : date.toLocaleString();
};

/** A count with its noun, pluralised. */
export const countOf = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * How long ago `at` was, in the stats row's few characters: now, 5m, 3h, 2d.
 * A missing stamp is a dash; a clock that runs behind the stamp reads "now".
 */
export function sinceLabel(at, now = Date.now()) {
  if (at == null || !Number.isFinite(Number(at))) return '—';
  const minutes = Math.floor(Math.max(0, now - Number(at)) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}
