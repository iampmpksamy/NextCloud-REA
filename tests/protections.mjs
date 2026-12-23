// Switches one protection off at a time, in a copy, and expects a test to notice.
// Usage: TEST_DATABASE_URL=… node tests/protections.mjs [name…]   Needs npm run build:packages before.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CASES } from './protections.cases.mjs';

const root = path.resolve(import.meta.dirname, '..');
const wanted = process.argv.slice(2);
const cases = CASES.filter(([name]) => !wanted.length || wanted.includes(name));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-protections-'));
const run = promisify(execFile);
let missed = 0;

async function check([name, file, from, to, test], i) {
  const dir = path.join(work, String(i));
  fs.mkdirSync(dir);
  for (const entry of ['apps', 'packages', 'tests', 'infrastructure', 'package.json', 'tsconfig.base.json', 'vitest.config.ts']) {
    fs.cpSync(path.join(root, entry), path.join(dir, entry), { recursive: true, filter: (p) => !/[\\/](node_modules|dist|\.angular)$/.test(p) });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
  const target = path.join(dir, file);
  const code = fs.readFileSync(target, 'utf8');
  if (!code.includes(from)) throw new Error(`${name}: the code has changed, adapt tests/protections.mjs`);
  fs.writeFileSync(target, code.replace(from, () => to));
  const out = await run('npx', ['vitest', 'run', test], { cwd: dir, timeout: 120_000, maxBuffer: 64e6 }).then((r) => r.stdout, (err) => String(err.stdout));
  // Some tests must still pass: a file that does not even start proves nothing
  const plain = out.replace(/\u001b\[[0-9;]*m/g, '');
  const noticed = /Tests\s+\d+ failed \| \d+ passed/.test(plain);
  if (!noticed) missed += 1;
  console.log(`${noticed ? 'NOTICED' : 'MISSED '} ${name}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

try {
  const queue = cases.map((c, i) => [c, i]);
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await check(...next);
  }));
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`${cases.length - missed} of ${cases.length} noticed`);
process.exit(missed ? 1 : 0);
