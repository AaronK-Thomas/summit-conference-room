/**
 * Copies the supplied Summit logo PNGs into src/assets/brand/, trimmed to the logo itself (the
 * originals carry wide empty margins). Run once when the designer sends new files:
 *
 *   node scripts/crop-logos.mjs "<folder holding the 'Summit by Rise Brand Logos' files>"
 *
 * PNG, not the supplied .svg files: those only wrap the same PNGs (plan, decision 2026-11-12).
 * Astro then serves each at the sizes a page needs, as WebP.
 */
import { join } from 'node:path';
import sharp from 'sharp';

const from = process.argv[2];
if (!from) throw new Error('Pass the folder holding the supplied logo folders.');
const out = (name) => new URL(`../src/assets/brand/${name}`, import.meta.url).pathname;

const files = {
  'logo-horizontal.png': 'SUMMIT Logo_Horizontal PNG/Horizontal_Full Color.png',
  'logo-horizontal-white.png': 'SUMMIT Logo_Horizontal PNG/Horizontal_Reverse White.png',
  'logo-stacked-white.png': 'SUMMIT Logo_Stacked PNG/Stacked_Reverse White.png',
  'mountain.png': 'Mountain Mark Files/Summit Mountain Color.png',
  'mountain-white.png': 'Mountain Mark Files/Summit Mountain Reverse.png',
};
for (const [name, src] of Object.entries(files)) {
  const info = await sharp(join(from, src)).trim({ threshold: 1 }).png({ compressionLevel: 9 }).toFile(out(name));
  console.log(`${name}: ${info.width}×${info.height}`);
}
