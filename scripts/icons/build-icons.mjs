/**
 * Renders the site and app icons from the design manual's own file, symbol 09
 * (negative): src/assets/logo/symbol-negative.svg. Nothing is redrawn here.
 *
 *   node scripts/icons/build-icons.mjs <path to a playwright package>
 *
 * App icons use the file as it is: its margin already keeps the symbol inside
 * the circle a maskable icon may be cropped to. The tab icon has no pixels to
 * spare, so there the same artwork is shown with a smaller margin.
 */
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.argv[2] ?? 'playwright');
const out = new URL('../../public/', import.meta.url);

const app = readFileSync(new URL('../../src/assets/logo/symbol-negative.svg', import.meta.url), 'utf8');
const tab = app.replace(/viewBox="[^"]*" width="900" height="900"/, 'viewBox="380 380 740 740"');
if (tab === app) throw new Error('symbol-negative.svg: unexpected header');

writeFileSync(new URL('favicon.svg', out), tab);

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
for (const [name, size, markup] of [
  ['favicon.png', 64, tab],
  ['apple-touch-icon.png', 180, app],
  ['pwa-192.png', 192, app],
  ['pwa-512.png', 512, app],
]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${markup}`);
  await page.screenshot({ path: fileURLToPath(new URL(name, out)) });
}
await browser.close();
