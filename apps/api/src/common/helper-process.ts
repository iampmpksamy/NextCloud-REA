import { type ChildProcess, fork } from 'node:child_process';

/** Memory in KiB. A file of some hundred kilobytes can ask for any amount, faster than anybody could watch it. */
const MOST_MEMORY = 600_000;
const FLAGS = ['--no-warnings', '--max-old-space-size=400'];
const START =
  process.platform === 'linux'
    ? { execPath: '/bin/sh', execArgv: ['-c', `ulimit -c 0 && ulimit -d ${MOST_MEMORY} && exec "$0" "$@"`, process.execPath, ...FLAGS] }
    : { execArgv: FLAGS };
const IDLE_MS = 60_000;
const START_MS = 20_000;

export type Answer<T> = T | { error: string };
interface Helper {
  child: ChildProcess;
  idle?: ReturnType<typeof setTimeout>;
}
/** The program itself does not run on this machine. The file that was asked about is not the reason. */
export class NotStarted extends Error {}

/**
 * Processes that read files of strangers: without settings and passwords, and with little memory. Each works on one
 * file at a time. What hangs or falls over is ended, and nobody else notices.
 */
export class HelperProcesses<T extends object> {
  private readonly resting: Helper[] = [];
  readonly all = new Set<ChildProcess>();
  stopped = false;

  constructor(
    /** Tests change these two. */
    public program: string,
    public withinMs: number
  ) {}

  /** An `error` comes from the program and is about the file. Anything else that goes wrong is thrown. */
  async ask(file: string): Promise<Answer<T>> {
    const helper = this.resting.pop() ?? (await this.start());
    clearTimeout(helper.idle);
    const answer = this.next(helper.child, this.withinMs);
    helper.child.send({ file }, () => undefined); // If this fails, the process has ended, and `answer` says so
    const given = await answer; // Without an answer the process is gone
    helper.idle = setTimeout(() => {
      this.resting.splice(this.resting.indexOf(helper), 1);
      helper.child.kill('SIGKILL');
    }, IDLE_MS);
    helper.idle.unref();
    this.resting.push(helper);
    return given as Answer<T>;
  }

  private async start(): Promise<Helper> {
    // Nothing of the settings of the server, above all not the password of the database. What it prints when it falls
    // over is long, and strangers could fill the log with it.
    const child = fork(this.program, [], { env: {}, ...START, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    this.all.add(child);
    child.once('exit', () => {
      this.all.delete(child);
      const i = this.resting.findIndex((h) => h.child === child);
      if (i >= 0) clearTimeout(this.resting.splice(i, 1)[0]!.idle);
    });
    child.on('error', () => undefined); // Told by `next`
    try {
      await this.next(child, START_MS);
      return { child };
    } catch (err) {
      throw new NotStarted(err instanceof Error ? err.message : 'unknown error');
    }
  }

  /** The next message. Too late, or ended without one: an error, and the process is gone. */
  private next(child: ChildProcess, withinMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const done = (act: () => void) => {
        clearTimeout(timer);
        child.off('message', onMessage).off('exit', onEnd).off('error', onEnd);
        act();
      };
      const onMessage = (message: unknown) => done(() => resolve(message));
      const onEnd = () => done(() => reject(new Error('The process that reads it has ended.')));
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        done(() => reject(new Error('It took too long.')));
      }, withinMs);
      child.on('message', onMessage).on('exit', onEnd).on('error', onEnd);
      if (this.stopped || child.exitCode !== null || child.signalCode !== null) onEnd();
    });
  }

  stop(): void {
    this.stopped = true;
    for (const { idle } of this.resting) clearTimeout(idle);
    for (const child of this.all) child.kill('SIGKILL');
  }
}
