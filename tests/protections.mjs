// Switches one protection off at a time, in a copy, and expects a test to notice.
// Run the tests themselves first: one that fails anyway makes every case of its file look noticed.
// Usage: TEST_DATABASE_URL=… node tests/protections.mjs [name…]   Needs npm run build:packages and build:services before, and the mail server of tests/helpers/dovecot.sh.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CASES } from './protections.cases.mjs';

const root = path.resolve(import.meta.dirname, '..');
const wanted = process.argv.slice(2);
const cases = CASES.filter(([name]) => !wanted.length || wanted.includes(name));
// Before anything runs. Found twice, the wrong one of the two could be switched off
const wrong = CASES.flatMap(([name, file, from]) => {
  const found = fs.readFileSync(path.join(root, file), 'utf8').split(from).length - 1;
  return found === 1 ? [] : [`${name}: found ${found} times in ${file}`];
});
if (wrong.length) throw new Error(`The code has changed, adapt tests/protections.cases.mjs:\n${wrong.join('\n')}`);
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-protections-'));
const run = promisify(execFile);
// Generous: a small machine needs two minutes for the longest file. Running out of time says nothing about the test.
const LIMIT = 600_000;
/** The part in Rust is built again for each case, one after the other, and then copied beside the test. */
let building = Promise.resolve();
let missed = 0;
let late = 0;

async function check([name, file, from, to, test], i) {
  const dir = path.join(work, String(i));
  fs.mkdirSync(dir);
  for (const entry of ['apps', 'crates', 'packages', 'tests', 'infrastructure', 'package.json', 'tsconfig.base.json', 'vitest.config.ts']) {
    fs.cpSync(path.join(root, entry), path.join(dir, entry), { recursive: true, filter: (p) => !/[\\/](node_modules|dist|target|\.angular)$/.test(p) });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
  const target = path.join(dir, file);
  const code = fs.readFileSync(target, 'utf8');
  fs.writeFileSync(target, code.replace(from, () => to));
  const program = path.join('crates/target/debug/dainas-server');
  const rust = file.startsWith('crates/');
  if (rust) {
    building = building.then(async () => {
      // Otherwise cargo takes it for the one that it has built for the case before
      fs.utimesSync(target, new Date(), new Date());
      await run('cargo', ['build', '--locked', '--manifest-path', path.join(dir, 'crates/Cargo.toml'), '-p', 'dainas-server'], { env: { ...process.env, CARGO_TARGET_DIR: path.join(root, 'crates/target/protections') }, maxBuffer: 64e6 });
      fs.mkdirSync(path.dirname(path.join(dir, program)), { recursive: true });
      fs.copyFileSync(path.join(root, 'crates/target/protections/debug/dainas-server'), path.join(dir, program));
    });
    await building;
  } else if (fs.existsSync(path.join(root, program))) {
    fs.mkdirSync(path.dirname(path.join(dir, program)), { recursive: true });
    fs.symlinkSync(path.join(root, program), path.join(dir, program));
  }
  let ended = true;
  // Without npx in between, so that the limit stops the tests themselves
  const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
  const out = await run(process.execPath, [vitest, 'run', test], { cwd: dir, timeout: LIMIT, maxBuffer: 64e6 }).then((r) => r.stdout, (err) => {
    if (err.killed) ended = false;
    return String(err.stdout);
  });
  // Some tests must still pass: a file that does not even start proves nothing
  const plain = out.replace(/\u001b\[[0-9;]*m/g, '');
  const noticed = ended && /Tests\s+\d+ failed \| \d+ passed/.test(plain);
  if (!ended) late += 1;
  else if (!noticed) missed += 1;
  console.log(`${!ended ? 'NO TIME' : noticed ? 'NOTICED' : 'MISSED '} ${name}`);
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
console.log(`${cases.length - missed - late} of ${cases.length} noticed${late ? `, ${late} stopped after ${LIMIT / 1000} s without a result` : ''}`);
process.exit(missed || late ? 1 : 0);
