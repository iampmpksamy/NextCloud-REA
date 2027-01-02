// The end of the text of a release: where the source of each download is. The licence asks for exactly that version.
// Usage: node scripts/release-sources.mjs <tag, such as v0.4.0> <file>...      Writes to the standard output
import path from 'node:path';

const [tag, ...files] = process.argv.slice(2);
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '') || !files.length) throw new Error('Usage: node scripts/release-sources.mjs <tag> <file>...');
const source = `[source of ${tag}](https://github.com/iampmpksamy/NextCloud-REA/tree/${tag})`;
console.log(`\n## Source of each download\n\n| Download | Source |\n|---|---|\n${files.map((f) => `| \`${path.basename(f)}\` | ${source} |`).join('\n')}`);
