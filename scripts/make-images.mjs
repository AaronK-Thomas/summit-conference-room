/**
 * Makes the raster images in public/ from the supplied Summit logos (src/assets/brand/), so they
 * can be remade when the brand changes: `npm run images`. Uses sharp (installed with Astro) and the
 * Playwright browser the tests use.
 *
 * - og-image.png (1200×630): the picture shown when a link to the site is shared: the white logo on
 *   Navy with the brand's headline in Julius Sans One, as on the brand guide's cover.
 * - apple-touch-icon.png (180×180) and logo.png (512×512): the mountain mark on white, with room
 *   around it (iOS and Google round the corners themselves). logo.png is the logo in the structured data.
 * - icon-192.png and favicon.ico (32×32): the mark alone, on a clear background, for browser tabs.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { chromium } from '@playwright/test';

const root = new URL('..', import.meta.url);
const path = (p) => fileURLToPath(new URL(p, root));
const out = (name) => path(`public/${name}`);

const mark = await readFile(path('src/assets/brand/mountain.png'));

/** The mark, `inset` of the way in from each side, on `background` (or clear). */
const icon = async (size, inset, background) => {
  const inner = Math.round(size * (1 - 2 * inset));
  const fitted = await sharp(mark).resize(inner, inner, { fit: 'contain', background: '#0000' }).toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: background ?? '#0000' } })
    .composite([{ input: fitted, gravity: 'centre' }])
    .png()
    .toBuffer();
};

/** An .ico file holding one PNG image (supported by every current browser). */
const ico = (png) => {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(32, 6); // width
  header.writeUInt8(32, 7); // height
  header.writeUInt16LE(1, 10); // colour planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18); // image data offset
  return Buffer.concat([header, png]);
};

const b64 = async (p) => (await readFile(path(p))).toString('base64');
const logo = await b64('src/assets/brand/logo-horizontal-white.png');
const julius = await b64('node_modules/@fontsource/julius-sans-one/files/julius-sans-one-latin-400-normal.woff2');
const ogHtml = `<!doctype html><html><head><style>
  @font-face{font-family:Julius;src:url(data:font/woff2;base64,${julius}) format('woff2')}
  *{margin:0;box-sizing:border-box}
  body{width:1200px;height:630px;background:#0e3a5a;padding:90px 96px;display:grid;align-content:space-between;overflow:hidden}
  img{width:560px;height:auto}
  .rule{width:64px;height:5px;background:#a8b8a1;margin-bottom:28px}
  h1{font:400 64px/1.15 Julius,sans-serif;color:#fff;letter-spacing:.01em}
</style></head><body>
  <img src="data:image/png;base64,${logo}" alt="">
  <div><div class="rule"></div><h1>Make room for what’s next.</h1></div>
</body></html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  await page.setContent(ogHtml);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await document.querySelector('img').decode();
  });
  await writeFile(out('og-image.png'), await page.screenshot({ type: 'png' }));
} finally {
  await browser.close();
}
await writeFile(out('apple-touch-icon.png'), await icon(180, 0.12, '#ffffff'));
await writeFile(out('logo.png'), await icon(512, 0.12, '#ffffff'));
await writeFile(out('icon-192.png'), await icon(192, 0.02));
await writeFile(out('favicon.ico'), ico(await icon(32, 0.02)));
console.log('✓ Wrote og-image.png, apple-touch-icon.png, logo.png, icon-192.png and favicon.ico to public/.');
