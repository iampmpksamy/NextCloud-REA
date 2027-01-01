import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { call } from './machine';
import type { Person } from './test-server';
import { PROGRAM } from './device';

export interface FolderState {
  id: string;
  state: 'new' | 'working' | 'inStep' | 'attention' | 'offline' | 'paused' | 'stopped' | 'signedOut';
  why: string | null;
  later: number;
  user: string;
  place: string;
  keyRemembered: boolean;
  problems: Array<{ path: string; text: string; missing: boolean }>;
  passing: { path: string; sending: boolean; done: number; total: number } | null;
  recent: Array<{ what: string; path: string }>;
  pausedUntil: string | null;
}
export interface WindowState {
  folders: FolderState[];
  signIn: { step: string; code: string; why?: string; name?: string; places?: Array<{ kind: string; id: string; name: string; own: boolean; by?: string }> } | null;
  theme: string;
  startsAlone: boolean;
  uploadLimit: number;
  spareMetered: boolean;
  metered: boolean;
}

/** Everything behind the window of the desktop app, without the window. */
export class Behind {
  private child!: ChildProcess;
  private count = 0;
  private readonly waiting = new Map<number, [(v: unknown) => void, (e: Error) => void]>();
  readonly opened: string[] = [];
  readonly told: string[] = [];
  /** Called when a page should ask for the state again. */
  onChanged: () => void = () => undefined;

  private constructor(readonly dir: string, private readonly env: Record<string, string>) {}

  static async start(env: Record<string, string> = {}): Promise<Behind> {
    const b = new Behind(await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-window-')), env);
    b.begin();
    return b;
  }

  path(...names: string[]): string {
    return path.join(this.dir, ...names);
  }

  begin(): void {
    this.child = spawn(path.join(path.dirname(PROGRAM), 'dainas-desktop-talk'), [this.path('config')], {
      env: { PATH: process.env['PATH']!, HOME: this.dir, ...this.env }
    });
    let rest = '';
    this.child.stderr!.on('data', (d: Buffer) => process.stderr.write(d));
    this.child.stdin!.on('error', () => undefined);
    this.child.stdout!.on('data', (d: Buffer) => {
      const lines = (rest + String(d)).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        const said = JSON.parse(line) as { n?: number; ok?: unknown; error?: string; opened?: string; told?: string; changed?: boolean };
        if (said.n !== undefined) {
          const [done, wrong] = this.waiting.get(said.n)!;
          this.waiting.delete(said.n);
          if (said.error === undefined) done(said.ok);
          else wrong(new Error(said.error));
        } else if (said.opened !== undefined) this.opened.push(said.opened);
        else if (said.told !== undefined) this.told.push(said.told);
        else this.onChanged();
      }
    });
  }

  call<T = unknown>(name: string, args: object = {}): Promise<T> {
    const n = (this.count += 1);
    return new Promise<T>((done, wrong) => {
      this.waiting.set(n, [done as (v: unknown) => void, wrong]);
      this.child.stdin!.write(`${JSON.stringify({ n, name, args })}\n`);
    });
  }

  state(): Promise<WindowState> {
    return this.call<WindowState>('state');
  }

  /** `kill`: as by a power cut. */
  async stop(kill = false): Promise<void> {
    const gone = new Promise((done) => this.child.once('close', done));
    if (kill) this.child.kill('SIGKILL');
    else this.child.stdin!.end();
    await gone;
  }

  async until(what: (s: WindowState) => boolean, ms = 20_000): Promise<WindowState> {
    const end = Date.now() + ms;
    for (;;) {
      const s = await this.state();
      if (what(s)) return s;
      if (Date.now() > end) throw new Error(`It did not come to that: ${JSON.stringify(s, null, 1)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** The code from the window is approved in the browser. */
  async signIn(address: string, person: Person): Promise<WindowState> {
    await this.call('sign_in', { address });
    const { signIn } = await this.state();
    await call(person, 'post', `/devices/login/${signIn!.code}/approve`).expect(204);
    return this.until((s) => s.signIn?.step === 'choose');
  }

  async tree(folder: string, below = ''): Promise<Record<string, string>> {
    const all: Record<string, string> = {};
    for (const e of await fs.readdir(path.join(folder, below), { withFileTypes: true })) {
      const name = path.join(below, e.name);
      if (name === '.dainas-sync') continue;
      if (e.isDirectory()) Object.assign(all, { [`${name}/`]: '' }, await this.tree(folder, name));
      else all[name] = await fs.readFile(path.join(folder, name), 'utf8');
    }
    return all;
  }

  async remove(): Promise<void> {
    this.child.kill('SIGKILL');
    await fs.rm(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
