// Runs every check of the plan on this checkout and writes commit, date, commands and results.
// Usage, in a fresh clone: TEST_DATABASE_URL=… node scripts/evidence.mjs docs/evidence/0.3.0.md
import { exec, execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const out = process.argv[2];
if (!out || !process.env.TEST_DATABASE_URL) throw new Error('Usage: TEST_DATABASE_URL=… node scripts/evidence.mjs <file>');
const text = (command) => execSync(command, { encoding: 'utf8' }).trim();
if (text('git status --porcelain')) throw new Error('This checkout has changes. Evidence counts only for a commit.');

const test = (file, name = '') => `npx vitest run ${file}${name ? ` -t "${name}"` : ''}`;
/** The commands of one group run at the same time. */
const GROUPS = [
  [['Clean installation', 'npm ci --ignore-scripts']],
  [['Build', 'npm run build']],
  [
    ['Type check', 'npm run typecheck'], ['Lint', 'npm run lint'], ['Unit tests', 'npm run test:unit'],
    ['Security tests', 'npm run test:security'], ['Rust tests', 'npm run test:rust'], ['Known problems in delivered libraries', 'npm audit --omit=dev']
  ],
  [['Server and database tests', 'npm run test:server']],
  [['Sync program: two and three computers, ended at bad moments', 'npm run test:sync']],
  [['Desktop app: everything behind the window, and its pages', 'npm run test:desktop']],
  [['Browser tests, and content policy without violations', 'npm run test:e2e']],
  [
    ['Contrast of both themes', test('tests/unit/token-contrast.test.ts')],
    ['Two accounts on every route', test('tests/server/routes.test.ts')],
    ['Upgrade refused for old databases', test('tests/server/accounts.test.ts', 'an old database')]
  ],
  [['Protections switched off one by one', 'npm run test:protections']],
  [
    ['Real containers: empty machine, crashes, restart', 'STACK_SUBNET=10.213.78.0/28 node tests/stack/crash.mjs crash'],
    ['Real containers: instructions for bad days', 'STACK_SUBNET=10.213.80.0/28 node tests/stack/crash.mjs rescue'],
    ['Real containers: machine lost, restored from the backup', 'STACK_SUBNET=10.213.81.0/28 node tests/stack/crash.mjs backup'],
    ['Real containers: killed while a copy replaces the server', 'STACK_SUBNET=10.213.82.0/28 node tests/stack/crash.mjs replace'],
    ['Real containers: the backup disk fills up', 'STACK_SUBNET=10.213.83.0/28 node tests/stack/crash.mjs full']
  ],
  [
    ['Real containers: all files out, without the server', 'STACK_SUBNET=10.213.84.0/28 node tests/stack/crash.mjs out'],
    ['Real containers: updated from 0.2.0, back, and again', 'STACK_SUBNET=10.213.85.0/28 node tests/stack/crash.mjs upgrade'],
    ['Real containers: 2 GB, interrupted at every part', 'STACK_SUBNET=10.213.86.0/28 node tests/stack/crash.mjs uploads']
  ]
];
const LAST = /Tests\s+.*(passed|failed)|test result: ok\. [1-9]\d* passed|\d+ of \d+ noticed|found \d+ vulnerabilities|All passed|\d+ failed|added \d+ packages/;

const rows = [];
let bad = 0;
for (const group of GROUPS) {
  const done = await Promise.all(
    group.map(
      ([what, command]) =>
        new Promise((resolve) => {
          const from = Date.now();
          exec(command, { maxBuffer: 256e6 }, (err, stdout, stderr) => {
            const lines = `${stdout}\n${stderr}`.replace(/\u001b\[[0-9;]*m/g, '').split('\n').map((l) => l.trim());
            const checks = lines.filter((l) => l.startsWith('PASS ')).length;
            const line = (lines.filter((l) => LAST.test(l) && !/ 0 passed; 0 failed/.test(l)).at(-1) ?? 'finished without errors').replace(/\s+/g, ' ');
            if (err) {
              const log = `${os.tmpdir()}/evidence-${rows.length}-${Date.now()}.log`;
              fs.writeFileSync(log, lines.join('\n'));
              console.error(`Everything it said: ${log}`);
            }
            resolve({ what, command, code: err?.code ?? 0, line: checks ? `${line}, ${checks} checks` : line, seconds: Math.round((Date.now() - from) / 1000) });
          });
        })
    )
  );
  for (const r of done) {
    if (r.code) bad += 1;
    console.log(`${r.code ? 'FAIL' : 'PASS'} ${r.what}: ${r.line}`);
    rows.push(`| ${r.what} | \`${r.command.replace(/\|/g, '\\|')}\` | ${r.code ? 'FAIL' : 'PASS'} | ${r.line.replace(/\|/g, '/')} | ${r.seconds} s |`);
  }
}
fs.mkdirSync(new URL('../docs/evidence/', import.meta.url), { recursive: true });
fs.writeFileSync(
  out,
  `# Evidence

Written by \`scripts/evidence.mjs\`, not by hand.

- Commit: \`${text('git rev-parse HEAD')}\`
- Date: ${new Date().toISOString()}
- System: ${os.type()} ${os.release()}, ${os.arch()}, Node ${process.version}, Docker ${text('docker version --format "{{.Server.Version}}"')}

| Check | Command | Result | Last line | Time |
|---|---|---|---|---:|
${rows.join('\n')}
`
);
console.log(bad ? `${bad} FAILED: this is no evidence for a release` : 'All checks passed');
process.exit(bad ? 1 : 0);
