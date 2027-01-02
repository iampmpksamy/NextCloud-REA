import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { CloudApiError, isTemporary, PAUSED, UploadError, UploadMemory } from '@dainas/cloud-sdk';
import type { FileItem, UnfinishedUpload } from '@dainas/shared-types';
import { CloudStateService } from './cloud-state.service';

export interface Transfer {
  id: number;
  name: string;
  size: number;
  sent: number;
  /** checking: what is on the server already is compared. finishing: the server compares the whole file. */
  state: 'waiting' | 'checking' | 'sending' | 'finishing' | 'paused' | 'done' | 'failed' | 'skipped';
  message?: string;
  /** Until it is there, if the speed stays as it is. */
  secondsLeft?: number;
  /** Another try cannot help. */
  final?: boolean;
  /** Where it went. */
  link?: string;
}
export type Choice = 'replace' | 'both' | 'skip';
export interface Question {
  existing: FileItem;
  /** `forAll`: the same for all others that are still to come. */
  answer: (choice: Choice, forAll?: boolean) => void;
}

/** A folder, or the top folder of a space. No space: the personal one. */
export interface Place {
  spaceId: string | null;
  folderId: string | null;
  /** Not into the folder: new content for this one file. */
  file?: { id: string; versionId: string };
  /** The page that shows it. */
  link?: string;
}

/** What the page needs to go on, beside what it shows. */
interface Job {
  run: (signal: AbortSignal) => Promise<void>;
  memory: UploadMemory;
  abort: AbortController;
  /** The attempt before has to end first. */
  last: Promise<void>;
  /** Tried again by itself after the server was away. Once, or a broken file would go round for ever. */
  again: boolean;
  /** How often the server went away since the last progress. More than an accident: perhaps because of this file. */
  outages: number;
}

const PARALLEL_UPLOADS = 2;
const MOST_SHOWN = 100;
const MOVING: Array<Transfer['state']> = ['waiting', 'checking', 'sending', 'finishing'];
const OPEN: Array<Transfer['state']> = [...MOVING, 'paused'];
/** The speed is that of the last half minute, and nothing is said before three seconds. */
const LOOK_BACK_MS = 30_000;
const SAY_AFTER_MS = 3000;
const LOOK_EVERY_MS = 5000;
const MOST_OUTAGES = 5;
const LATER = 'dainas_uploads_later';
/** Begun in this tab. Others that are moving right now are probably sent by another tab. */
const HERE = 'dainas_uploads_here';
const noted = (key: string) => (sessionStorage.getItem(key) ?? '').split(' ').filter(Boolean);
const note = (key: string, ids: string[]) => sessionStorage.setItem(key, [...new Set([...noted(key), ...ids])].slice(-500).join(' '));

/** Files with the folders they lie in, seen from where they were chosen. */
export interface Tree {
  files: Array<{ file: File; folders: string[] }>;
  /** Also those without any file. */
  folders: string[][];
}

export function pickedFolder(files: File[]): Tree {
  return { files: files.map((file) => ({ file, folders: file.webkitRelativePath.split('/').slice(0, -1) })), folders: [] };
}

/** Everything that was dropped, with all folders inside. The entries have to be taken before anything is awaited. */
export async function droppedFiles(data: DataTransfer): Promise<Tree> {
  const tree: Tree = { files: [], folders: [] };
  const entries = [...data.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry() ?? i.getAsFile());
  const walk = async (entry: FileSystemEntry, folders: string[]): Promise<void> => {
    if (entry.isFile) {
      tree.files.push({ file: await new Promise<File>((done, wrong) => (entry as FileSystemFileEntry).file(done, wrong)), folders });
      return;
    }
    const path = [...folders, entry.name];
    tree.folders.push(path);
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // Browsers give at most a hundred at a time
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((done, wrong) => reader.readEntries(done, wrong));
      if (!some.length) break;
      for (const e of some) await walk(e, path);
    }
  };
  for (const e of entries) {
    if (e instanceof File) tree.files.push({ file: e, folders: [] });
    else if (e) await walk(e, []);
  }
  return tree;
}

/** What was chosen together. "The same for all others" holds only for these, not for what comes later into another folder. */
interface Batch {
  always: Choice | null;
}

/** The version that should be replaced is not the newest any more. */
class Outdated extends UploadError {}

const sameFile = (u: UnfinishedUpload, file: File) => u.name === file.name && u.size === file.size && u.modifiedAt !== null && Date.parse(u.modifiedAt) === file.lastModified;

/** Uploads belong to the app, not to a page: they go on while the person looks at something else. */
@Injectable({ providedIn: 'root' })
export class TransfersService {
  private readonly state = inject(CloudStateService);

  readonly transfers = signal<Transfer[]>([]);
  /** Also paused ones: they would be lost with the page. */
  readonly busy = computed(() => this.transfers().some((t) => OPEN.includes(t.state)));
  readonly paused = computed(() => this.transfers().filter((t) => t.state === 'paused').length);
  readonly moving = computed(() => this.transfers().filter((t) => MOVING.includes(t.state)).length);
  /** Of earlier visits. The browser has lost the files, so the person has to choose them again. */
  readonly unfinished = signal<UnfinishedUpload[]>([]);
  readonly failed = computed(() => this.transfers().filter((t) => t.state === 'failed' && !t.final).length);
  /** The server does not answer. Nothing fails, everything waits. */
  readonly away = signal(false);
  readonly question = signal<Question | null>(null);
  /** The folder that got a new file last. A new object each time, so that pages notice. */
  readonly arrived = signal<Place | null>(null);

  /** What the list shows: with thousands of files not all of them, and first what matters. */
  readonly shown = computed(() => {
    const order = { failed: 0, checking: 1, sending: 1, finishing: 1, paused: 2, waiting: 3, skipped: 4, done: 5 };
    const all = this.transfers();
    return all.length <= MOST_SHOWN ? all : [...all].sort((a, b) => order[a.state] - order[b.state]).slice(0, MOST_SHOWN);
  });
  readonly finished = computed(() => this.transfers().filter((t) => !OPEN.includes(t.state)).length);
  private questions: Promise<unknown> = Promise.resolve();
  private readonly queue: number[] = [];
  private readonly jobs = new Map<number, Job>();
  private running = 0;
  /** Something arrived, so the used storage has changed. */
  private stored = false;
  private counter = 0;

  constructor() {
    window.addEventListener('beforeunload', (event) => {
      if (this.busy()) event.preventDefault(); // The browser asks whether to leave
    });
    let owner: string | undefined;
    effect(() => {
      const now = this.state.accountChanged() ? undefined : this.state.user()?.id;
      if (now === owner) return;
      owner = now;
      untracked(() => {
        this.stopAll();
        if (now) void this.lookForUnfinished();
      });
    });
    window.addEventListener('online', () => {
      this.back?.();
    });
  }

  private enqueue(id: number, run: Job['run'], memory = new UploadMemory()): void {
    this.jobs.set(id, { run, memory, abort: new AbortController(), last: Promise.resolve(), again: false, outages: 0 });
    this.queue.push(id);
  }

  private start(): void {
    while (!this.away() && this.running < PARALLEL_UPLOADS && this.queue.length) void this.work();
  }

  add(files: File[], place: Place, done?: (stored: FileItem | null) => void): void {
    this.addTree({ files: files.map((file) => ({ file, folders: [] })), folders: [] }, place, done);
  }

  /** Makes the folders that are missing, and goes on in those that are there. `done` gets the file, or nothing if it was left out or failed. */
  addTree(tree: Tree, place: Place, done?: (stored: FileItem | null) => void, memory?: UploadMemory): void {
    const batch: Batch = { always: null };
    const made = new Map<string, Promise<Place>>();
    const folder = (path: string[]): Promise<Place> => {
      if (!path.length) return Promise.resolve(place);
      const key = path.join('/');
      let there = made.get(key);
      if (!there) {
        there = folder(path.slice(0, -1)).then((parent) => this.openOrCreate(parent, path.at(-1)!));
        made.set(key, there);
        there.catch(() => made.delete(key)); // So that another try really tries
      }
      return there;
    };
    const inFiles = new Set(tree.files.map((f) => f.folders.join('/')));
    const empty = tree.folders.filter((f) => !inFiles.has(f.join('/')));
    const added: Transfer[] = [];
    const add = (name: string, size: number, run: (id: number, signal: AbortSignal) => Promise<void>, memory?: UploadMemory) => {
      const id = (this.counter += 1);
      added.push({ id, name, size, sent: 0, state: 'waiting' });
      this.enqueue(id, (signal) => run(id, signal), memory);
    };
    for (const path of empty) {
      add(`${path.join('/')}/`, 0, async (id, signal) => {
        await folder(path).then(() => this.set(id, { state: 'done' }), (err: unknown) => this.fail(id, err, signal));
      });
    }
    for (const { file, folders } of tree.files) {
      add([...folders, file.name].join('/'), file.size, (id, signal) => this.send(file, id, signal, batch, () => folder(folders)).then(done), memory);
    }
    this.transfers.update((all) => [...all, ...added]);
    this.start();
  }

  private async openOrCreate(parent: Place, name: string): Promise<Place> {
    const inside = (id: string): Place => ({ spaceId: parent.spaceId, folderId: id, ...(parent.link ? { link: parent.link } : {}) });
    try {
      const { id } = await this.state.client.createFolder({ ...(parent.spaceId ? { spaceId: parent.spaceId } : {}), parentId: parent.folderId, name });
      this.arrived.set({ ...parent });
      return inside(id);
    } catch (err) {
      const existing = err instanceof CloudApiError && err.code === 'NAME_TAKEN' ? (err.details?.['existing'] as FileItem | undefined) : undefined;
      if (existing?.kind === 'folder') return inside(existing.id);
      throw err;
    }
  }

  // ── Pausing and going on ──

  pause(id: number): void {
    this.pauseThese((t) => t.id === id);
  }

  pauseAll(): void {
    this.pauseThese(() => true);
  }

  private pauseThese(which: (t: Transfer) => boolean): void {
    const those = this.change((t) => (which(t) && ['waiting', 'checking', 'sending'].includes(t.state) ? { state: 'paused', secondsLeft: undefined } : null));
    for (const id of those) this.jobs.get(id)?.abort.abort(PAUSED);
  }

  /** Also another try after an error: it goes on from what the server has. */
  resume(id: number): void {
    this.resumeThese((t) => t.id === id);
  }

  resumeAll(): void {
    this.resumeThese((t) => t.state === 'paused');
  }

  retryAll(): void {
    this.resumeThese((t) => t.state === 'failed');
  }

  private resumeThese(which: (t: Transfer) => boolean): void {
    const those = this.change((t) => (which(t) && !t.final && ['paused', 'failed'].includes(t.state) ? { state: 'waiting', message: undefined } : null));
    const queued = new Set(this.queue);
    for (const id of those) {
      const job = this.jobs.get(id)!;
      job.abort = new AbortController();
      job.again = false;
      job.outages = 0;
      if (!queued.has(id)) this.queue.push(id);
    }
    this.start();
  }

  /** Takes it away from the server too. What is finished stays, and what the server is just saving cannot be stopped. */
  cancel(id: number): void {
    this.cancelThese((t) => t.id === id);
  }

  private cancelThese(which: (t: Transfer) => boolean): void {
    const those = this.change((t) => (which(t) && !['done', 'skipped', 'finishing'].includes(t.state) ? { state: 'skipped', message: undefined, secondsLeft: undefined } : null));
    for (const id of those) {
      const job = this.jobs.get(id)!;
      job.abort.abort();
      void job.last.then(() => this.discard(job));
    }
  }

  /** In one step, also with thousands. Gives back which ones have changed. */
  private change(how: (t: Transfer) => Partial<Transfer> | null): number[] {
    const those: number[] = [];
    this.transfers.update((all) =>
      all.map((t) => {
        const change = how(t);
        if (change) those.push(t.id);
        return change ? { ...t, ...change } : t;
      })
    );
    return those;
  }

  private async discard(job: Job): Promise<void> {
    const { id } = job.memory;
    job.memory.id = null;
    if (id) await this.state.client.cancelUpload(id).catch(() => undefined); // Otherwise it ends by itself after a week
  }

  /** What has arrived stays. */
  cancelAll(): void {
    this.cancelThese((t) => OPEN.includes(t.state));
    this.question()?.answer('skip');
  }

  clear(): void {
    if (this.busy()) return;
    this.cancelThese((t) => t.state === 'failed');
    this.transfers.set([]);
    this.jobs.clear();
  }

  private stopAll(): void {
    this.queue.length = 0;
    this.back?.();
    for (const { abort } of this.jobs.values()) abort.abort(PAUSED); // Somebody else may be signed in by now
    this.jobs.clear();
    this.question()?.answer('skip');
    this.transfers.set([]);
    this.unfinished.set([]);
  }

  // ── After a reload ──

  async lookForUnfinished(): Promise<void> {
    const list = await this.state.client.listUnfinishedUploads().catch(() => []);
    const mine = new Set([...this.jobs.values()].map((j) => j.memory.id));
    const [later, here] = [noted(LATER), noted(HERE)];
    this.unfinished.set(list.filter((u) => (!u.active || here.includes(u.id)) && !mine.has(u.id) && !later.includes(u.id)));
  }

  /** Not now. Offered again in another tab, or the next time. */
  notNow(): void {
    note(LATER, this.unfinished().map((u) => u.id));
    this.unfinished.set([]);
  }

  async giveUp(u: UnfinishedUpload): Promise<string | null> {
    try {
      await this.state.client.cancelUpload(u.id);
    } catch (err) {
      if (!(err instanceof CloudApiError && err.statusCode === 404)) return this.state.errorText(err);
    }
    this.unfinished.update((all) => all.filter((x) => x.id !== u.id));
    return null;
  }

  /** Gives back what is wrong with a file that does not fit. */
  goOn(u: UnfinishedUpload, files: File[]): string | null {
    let wrong: string | null = null;
    for (const file of files) {
      // The one that was clicked comes first: the same file can be unfinished in two folders
      const open = this.unfinished();
      const fits = open.find((x) => x.id === u.id && sameFile(x, file)) ?? open.find((x) => sameFile(x, file));
      if (!fits) {
        wrong = file.name === u.name ? `“${file.name}” was changed since. Upload it as a new file.` : `This is “${file.name}”. Choose “${u.name}”.`;
        continue;
      }
      // At once, not when its turn comes: until then somebody could choose it again, or give it up
      this.unfinished.update((all) => all.filter((x) => x.id !== fits.id));
      const place: Place = { spaceId: fits.spaceId, folderId: fits.parentId, ...(fits.fileId ? { file: { id: fits.fileId, versionId: fits.replaces! } } : {}) };
      this.addTree({ files: [{ file, folders: [] }], folders: [] }, place, undefined, new UploadMemory(fits.id, true));
    }
    return wrong;
  }

  /** The person has chosen a file whose beginning is on the server already, for the same place. */
  private begun(file: File, place: Place): string | null {
    const found = this.unfinished().find(
      (u) => sameFile(u, file) && (place.file ? u.fileId === place.file.id : !u.fileId && u.parentId === place.folderId && (place.folderId !== null || u.spaceId === place.spaceId))
    );
    if (found) this.unfinished.update((all) => all.filter((u) => u !== found));
    return found?.id ?? null;
  }

  // ── Working ──

  private async work(): Promise<void> {
    this.running += 1;
    while (!this.away() && this.queue.length) {
      const id = this.queue.shift()!;
      const job = this.jobs.get(id);
      const waiting = () => this.transfers().find((t) => t.id === id)?.state === 'waiting';
      if (!job || !waiting()) continue;
      await job.last;
      if (!waiting()) continue; // Paused or cancelled meanwhile
      job.last = job.run(job.abort.signal);
      await job.last;
    }
    this.running -= 1;
    if (this.running || !this.stored || !this.state.user()) return;
    this.stored = false;
    await this.state.refreshAccount().catch(() => undefined);
  }

  private async reachable(): Promise<boolean> {
    return this.state.client.checkHealth(AbortSignal.timeout(8000)).then(() => true, () => false);
  }

  private back: (() => void) | null = null;
  /** Until the server answers again. Looks every five seconds, and at once when the network is back. */
  private async waitForServer(): Promise<void> {
    if (this.away()) return;
    this.away.set(true);
    do {
      await new Promise<void>((resolve) => {
        this.back = resolve;
        setTimeout(resolve, LOOK_EVERY_MS);
      });
    } while (this.jobs.size && !(await this.reachable()));
    this.back = null;
    this.away.set(false);
    this.start();
  }

  private async fail(id: number, err: unknown, signal?: AbortSignal): Promise<void> {
    const job = this.jobs.get(id);
    if (job && isTemporary(err)) {
      const there = await this.reachable();
      if (signal?.aborted) return; // Paused or cancelled while we looked
      if (!there) job.outages += 1;
      if (there ? !job.again : job.outages <= MOST_OUTAGES) {
        job.again = there;
        this.set(id, { state: 'waiting', secondsLeft: undefined });
        this.queue.unshift(id);
        if (!there) void this.waitForServer();
        return;
      }
    }
    if (err instanceof CloudApiError && err.code === 'SESSION_REQUIRED') {
      // Whoever closed the question to sign in again is not asked once more for every file
      this.pauseAll();
      return this.set(id, { state: 'paused', secondsLeft: undefined });
    }
    const gone = err instanceof DOMException && ['NotReadableError', 'NotFoundError'].includes(err.name);
    this.set(id, {
      state: 'failed',
      secondsLeft: undefined,
      ...(gone || err instanceof Outdated ? { final: true } : {}),
      message: gone ? 'This file was changed or moved since you chose it. Choose it again.' : err instanceof UploadError ? err.message : this.state.errorText(err)
    });
  }

  private set(id: number, change: Partial<Transfer>): void {
    this.transfers.update((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }

  private async send(file: File, id: number, signal: AbortSignal, batch: Batch, where: () => Promise<Place>): Promise<FileItem | null> {
    const job = this.jobs.get(id)!;
    this.set(id, { state: 'sending' });
    const seen: Array<{ at: number; sent: number }> = [];
    const show = (change: Partial<Transfer>) => {
      if (!signal.aborted) this.set(id, change); // A late answer must not hide that it is paused
    };
    try {
      const place = await where();
      signal.throwIfAborted();
      if (!job.memory.id) {
        job.memory.id = this.begun(file, place);
        job.memory.fromList = job.memory.id !== null;
      }
      const done = await this.state.client.upload(file, {
        spaceId: place.spaceId,
        parentId: place.folderId,
        ...(place.file ? { fileId: place.file.id, replaces: place.file.versionId } : {}),
        signal,
        memory: job.memory,
        onReading: () => show({ state: 'checking' }),
        onProgress: (sent) => {
          if (!seen.length && job.memory.id) note(HERE, [job.memory.id]);
          if (seen.length && sent > seen.at(-1)!.sent) [job.again, job.outages] = [false, 0];
          const at = performance.now();
          seen.push({ at, sent });
          while (seen.length > 2 && at - seen[0]!.at > LOOK_BACK_MS) seen.shift();
          const [first, took] = [seen[0]!, at - seen[0]!.at];
          const speed = took > SAY_AFTER_MS ? (sent - first.sent) / took : 0;
          show({ sent, state: sent < file.size ? 'sending' : 'finishing', secondsLeft: speed ? Math.ceil((file.size - sent) / speed / 1000) : undefined });
        },
        onConflict: async (existing) => {
          if (place.file) throw new Outdated('Somebody else has changed this file since. Load the page again, then you replace their version.');
          const choice = await this.ask(existing, signal, batch);
          if (choice === 'skip') return null;
          return choice === 'replace' ? { replaces: existing.versionId! } : { name: await this.freeName(file.name, place) };
        }
      });
      job.memory.id = null;
      if (done) this.stored = true;
      this.set(id, { state: done ? 'done' : 'skipped', message: undefined, secondsLeft: undefined, ...(done && place.link ? { link: place.link } : {}) });
      if (done && !place.file) this.arrived.set({ ...place });
      return done;
    } catch (err) {
      if (!signal.aborted) await this.fail(id, err, signal);
      return null;
    }
  }

  /** One question at a time, also when several uploads meet a taken name. */
  private ask(existing: FileItem, signal: AbortSignal, batch: Batch): Promise<Choice> {
    const answer = this.questions.then(
      () =>
        new Promise<Choice>((resolve) => {
          if (signal.aborted) return resolve('skip'); // Cancelled or signed out while waiting for its turn
          // A folder cannot be replaced by a file, so that is asked again
          if (batch.always && !(batch.always === 'replace' && existing.kind === 'folder')) return resolve(batch.always);
          this.question.set({
            existing,
            answer: (choice, forAll = false) => {
              if (forAll) batch.always = choice;
              this.question.set(null);
              resolve(choice);
            }
          });
        })
    );
    this.questions = answer;
    return answer;
  }

  private async freeName(name: string, place: Place): Promise<string> {
    const taken = new Set((await this.state.client.listFolder(place.folderId, place.spaceId)).items.map((i) => i.name.toLowerCase()));
    const dot = name.lastIndexOf('.');
    const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let n = 2;
    while (taken.has(`${stem} (${n})${ending}`.toLowerCase())) n += 1;
    return `${stem} (${n})${ending}`;
  }
}
