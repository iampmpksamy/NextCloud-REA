import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { APP_VERSION } from '../../apps/api/src/config';

const read = (file: string) => fs.readFileSync(file, 'utf8');
const inside = (folder: string, file: string) => fs.readdirSync(folder).map((f) => `${folder}/${f}/${file}`).filter((f) => fs.existsSync(f));

it('every part says the same version', () => {
  const json = ['package.json', 'apps/desktop/shell/tauri.conf.json', ...inside('apps', 'package.json'), ...inside('packages', 'package.json')];
  for (const file of json) expect(JSON.parse(read(file)).version, file).toBe(APP_VERSION);
  for (const file of ['apps/desktop/shell/Cargo.toml', ...inside('crates', 'Cargo.toml')]) expect(/^version = "(.*)"/m.exec(read(file))?.[1], file).toBe(APP_VERSION);
  const lock = JSON.parse(read('package-lock.json'));
  expect([lock.version, lock.packages[''].version]).toEqual([APP_VERSION, APP_VERSION]);
});

it('the package that people download holds everything that its settings and guides name', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'release-'));
  try {
    execFileSync('node', ['scripts/make-release.mjs', out, '9.9.9'], { stdio: 'ignore' });
    const dir = path.join(out, '6dainas-cloud-9.9.9');
    const guides = fs.readdirSync(path.join(dir, 'docs')).map((f) => `docs/${f}`);
    const composed = fs.readdirSync(path.join(dir, 'infrastructure/docker')).map((f) => `infrastructure/docker/${f}`);
    for (const file of ['README.txt', '.env.example', 'docker-compose.yml', ...guides, ...composed]) {
      const text = read(path.join(dir, file));
      for (const [name] of text.matchAll(/(?<![\w/.-])(?:infrastructure|docs|scripts|licenses)\/[\w./-]*\.(?:yml|md|sh|txt)/g)) expect(fs.existsSync(path.join(dir, name)), `${name}, named in ${file}`).toBe(true);
      for (const [, link] of text.matchAll(/\]\((?!https?:|#)([^)#]+)/g)) expect(fs.existsSync(path.join(dir, path.dirname(file), link!)), `${link}, linked in ${file}`).toBe(true);
      expect(text, file).not.toMatch(/--build|compose build/);
    }
    expect(composed).toContain('infrastructure/docker/office.yml');
    expect(composed).toContain('infrastructure/docker/calls.yml');
  } finally {
    fs.rmSync(out, { recursive: true });
  }
});
