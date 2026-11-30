/**
 * Measures the brand fonts against Arial, for the fallback faces' size-adjust and ascent/descent
 * overrides in src/layouts/Base.astro. Re-run it if a brand font or its weights change:
 * `node scripts/measure-fonts.mjs`. Prints, per font, the width of an English sample in the brand
 * font as a percentage of the same sample in its Arial fallback, and the font's own ascent and
 * descent as percentages of its size.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const nm = (p) => fileURLToPath(new URL(`../node_modules/${p}`, import.meta.url));
const b64 = async (p) => (await readFile(nm(p))).toString('base64');
const fonts = [
  { family: 'Barlow', weight: 400, data: await b64('@fontsource/barlow/files/barlow-latin-400-normal.woff2'), fallback: '400 100px Arial' },
  { family: 'Barlow Condensed', weight: 600, data: await b64('@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2'), fallback: '700 100px Arial' },
  { family: 'Julius Sans One', weight: 400, data: await b64('@fontsource/julius-sans-one/files/julius-sans-one-latin-400-normal.woff2'), fallback: '400 100px Arial' },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const result = await page.evaluate(async (fonts) => {
    const sample = 'The quick brown fox jumps over the lazy dog. Book the room for a morning, an afternoon or the full day.';
    const ctx = document.createElement('canvas').getContext('2d');
    const out = {};
    for (const f of fonts) {
      const face = new FontFace(f.family, `url(data:font/woff2;base64,${f.data})`, { weight: String(f.weight) });
      await face.load();
      document.fonts.add(face);
      ctx.font = `${f.weight} 100px '${f.family}'`;
      const own = ctx.measureText(sample).width;
      const m = ctx.measureText('Hg');
      ctx.font = f.fallback;
      const arial = ctx.measureText(sample).width;
      out[f.family] = { size: +((100 * own) / arial).toFixed(2), ascent: Math.round(m.fontBoundingBoxAscent), descent: Math.round(m.fontBoundingBoxDescent) };
    }
    return out;
  }, fonts);
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}
