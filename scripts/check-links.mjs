// Every internal link, asset and #fragment in the built site resolves. Run after `npm run build`.
import { findBrokenLinks } from './lib/checks.mjs';

const { pages, checked, problems } = await findBrokenLinks(process.argv[2] ?? 'dist');

if (problems.length) {
  console.error(`✗ ${problems.length} broken link(s) out of ${checked}:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`✓ ${checked} internal links and assets across ${pages} pages all resolve.`);
