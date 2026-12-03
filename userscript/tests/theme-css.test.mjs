import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * NOTHING IN THIS FILE MAY IMPORT theme.mjs AT THE TOP LEVEL.
 *
 * The stylesheet is one long template literal, so a backtick anywhere inside it
 * — including inside a CSS comment — TERMINATES the string and turns the rest of
 * the file into syntax errors. It has happened four times, always in a comment
 * quoting a property name, and every time the whole suite went red at once with
 * an error pointing at the CSS rather than at the habit that caused it.
 *
 * A static import would be evaluated before any test runs, so the parse failure
 * would take this file down with everything else and the diagnosis would be no
 * better than before. Reading the source as TEXT is what makes the message
 * specific, and the one test that does need the module imports it dynamically,
 * inside the test, where a failure is reported as that test failing.
 */

// The sheet is split by job across these files; each holds one template literal.
const SHEETS = [
  ['../src/ui/theme-css-chip.mjs', 'export const CHIP_CSS = `'],
  ['../src/ui/theme-css-panel.mjs', 'export const PANEL_CSS = `'],
  ['../src/ui/theme-css-extras.mjs', 'export const EXTRAS_CSS = `'],
];

test('the CSS literal is not closed early by a stray backtick', () => {
  for (const [path, opener] of SHEETS) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    const open = source.indexOf(opener);
    assert.ok(open !== -1, `the CSS literal in ${path} must be findable`);

    const body = source.slice(open + opener.length);
    const close = body.indexOf('`');
    assert.ok(close !== -1, `the CSS literal in ${path} must be closed at all`);

    // The first backtick after the opener has to be the INTENDED closer, which
    // is the last thing in the file.
    assert.equal(
      body.slice(close),
      '`;\n',
      `a stray backtick closed the CSS literal in ${path} early — ` +
        'CSS comments must not quote property names with backticks',
    );
  }
});

test('the stylesheet exports as one non-trivial string covering every surface', async () => {
  // Dynamic, and inside the test, for the reason in the file note above.
  const { CSS } = await import('../src/ui/theme.mjs');
  assert.equal(typeof CSS, 'string');
  assert.ok(CSS.length > 2000, 'a truncated sheet is a broken sheet');
  for (const marker of ['psnppp-indicator', 'psnppp-panel', 'psnppp-rail', 'psnppp-label']) {
    assert.ok(CSS.includes(marker), `${marker} rules must be present`);
  }
});
