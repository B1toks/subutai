/**
 * Puts the link preview together (public/og-image.png, 1200 x 630) from the
 * design manual's own pieces: the board of the poster and the horizontal
 * logo, negative. Nothing is redrawn.
 *
 *   node scripts/og/build-og.mjs <path to a playwright package>
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.argv[2] ?? 'playwright');
const at = (p) => new URL(`../../${p}`, import.meta.url);
const data = (p, type) => `data:${type};base64,${readFileSync(at(p)).toString('base64')}`;

// The logo file without its black plate and margin, so it can sit on #111.
const logo = readFileSync(at('scripts/og/logo-horizontal-negative.svg'), 'utf8').replace(/<rect[^>]*\/>/, '');

const html = `<style>
@font-face { font-family: Display; src: url(${data('src/assets/fonts/subutai-display-bold.woff2', 'font/woff2')}); }
@font-face { font-family: Lora; font-style: italic; src: url(${data('src/assets/fonts/lora-latin-wght-italic.woff2', 'font/woff2')}); }
body { margin: 0; width: 1200px; height: 630px; background: #111; color: #fff; position: relative; overflow: hidden; }
img { position: absolute; right: 0; top: 0; width: 630px; height: 630px; }
svg { position: absolute; left: 56px; top: 196px; width: 458px; height: auto; }
p { position: absolute; left: 60px; margin: 0; }
.line { top: 352px; font: italic 27px/1.4 Lora; }
.site { bottom: 56px; font: 22px/1 Display; color: #f2b705; }
</style>
${logo}
<p class="line">Chess when the rules start to move</p>
<p class="site">subutai.honchar.dev</p>
<img src="${data('scripts/og/poster-board.png', 'image/png')}">`;

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.evaluate(() => {
  const svg = document.querySelector('svg');
  const boxes = [...svg.querySelectorAll('path')].map((p) => p.getBBox());
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.width));
  const b = Math.max(...boxes.map((b) => b.y + b.height));
  svg.removeAttribute('width');
  svg.removeAttribute('height');
  svg.setAttribute('viewBox', `${x} ${y} ${r - x} ${b - y}`);
});
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: fileURLToPath(at('public/og-image.png')) });
await browser.close();
