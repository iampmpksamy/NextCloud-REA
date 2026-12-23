import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

it('the list of protections still fits the code', async () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const { CASES } = (await import(path.join(root, 'tests/protections.cases.mjs'))) as { CASES: Array<[string, string, string, string, string]> };
  const lost = CASES.filter(([, file, from]) => fs.readFileSync(path.join(root, file), 'utf8').split(from).length < 2).map(([name]) => name);
  expect(lost).toEqual([]);
  for (const [, , from, to, test] of CASES) {
    expect(to).not.toBe(from);
    expect(fs.existsSync(path.join(root, test))).toBe(true);
  }
});
