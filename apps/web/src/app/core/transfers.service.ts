import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { FileItem } from '@dainas/shared-types';
import { CloudStateService } from './cloud-state.service';

export interface Transfer {
  id: number;
  name: string;
  size: number;
  sent: number;
  state: 'waiting' | 'sending' | 'done' | 'failed' | 'skipped';
  message?: string;
  abort: AbortController;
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
}

const PARALLEL_UPLOADS = 2;
const MOST_SHOWN = 100;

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

/** Uploads belong to the app, not to a page: they go on while the person looks at something else. */
@Injectable({ providedIn: 'root' })
export class TransfersService {
  private readonly state = inject(CloudStateService);

  readonly transfers = signal<Transfer[]>([]);
  readonly busy = computed(() => this.transfers().some((t) => t.state === 'sending' || t.state === 'waiting'));
  readonly question = signal<Question | null>(null);
  /** The folder that got a new file last. A new object each time, so that pages notice. */
  readonly arrived = signal<Place | null>(null);

  /** What the list shows: with thousands of files not all of them, and first what matters. */
  readonly shown = computed(() => {
    const order = { failed: 0, sending: 1, waiting: 2, skipped: 3, done: 4 };
    const all = this.transfers();
    return all.length <= MOST_SHOWN ? all : [...all].sort((a, b) => order[a.state] - order[b.state]).slice(0, MOST_SHOWN);
  });
  readonly finished = computed(() => this.transfers().filter((t) => t.state !== 'waiting' && t.state !== 'sending').length);
  private always: Choice | null = null;

  private questions: Promise<unknown> = Promise.resolve();
  private readonly queue: Array<() => Promise<void>> = [];
  private running = 0;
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
      untracked(() => this.stopAll());
    });
  }

  add(files: File[], place: Place, done?: () => void): void {
    this.addTree({ files: files.map((file) => ({ file, folders: [] })), folders: [] }, place, done);
  }

  /** Makes the folders that are missing, and goes on in those that are there. */
  addTree(tree: Tree, place: Place, done?: () => void): void {
    const made = new Map<string, Promise<Place>>();
    const folder = (path: string[]): Promise<Place> => {
      if (!path.length) return Promise.resolve(place);
      const key = path.join('/');
      let there = made.get(key);
      if (!there) made.set(key, (there = folder(path.slice(0, -1)).then((parent) => this.openOrCreate(parent, path.at(-1)!))));
      return there;
    };
    const inFiles = new Set(tree.files.map((f) => f.folders.join('/')));
    const empty = tree.folders.filter((f) => !inFiles.has(f.join('/')));
    for (const path of empty) {
      const t: Transfer = { id: (this.counter += 1), name: `${path.join('/')}/`, size: 0, sent: 0, state: 'waiting', abort: new AbortController() };
      this.transfers.update((all) => [...all, t]);
      this.queue.push(async () => {
        if (t.abort.signal.aborted) return this.set(t.id, { state: 'skipped' });
        await folder(path).then(() => this.set(t.id, { state: 'done' }), (err: unknown) => this.set(t.id, { state: 'failed', message: this.state.errorText(err) }));
      });
    }
    const added: Transfer[] = [];
    for (const { file, folders } of tree.files) {
      const t: Transfer = { id: (this.counter += 1), name: [...folders, file.name].join('/'), size: file.size, sent: 0, state: 'waiting', abort: new AbortController() };
      added.push(t);
      this.queue.push(() => this.send(file, t.id, t.abort.signal, () => folder(folders)).then(done));
    }
    this.transfers.update((all) => [...all, ...added]);
    while (this.running < PARALLEL_UPLOADS && this.queue.length) void this.work();
  }

  private async openOrCreate(parent: Place, name: string): Promise<Place> {
    const inside = (id: string): Place => ({ spaceId: parent.spaceId, folderId: id });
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

  /** What has arrived stays. */
  cancelAll(): void {
    this.transfers().forEach((t) => t.abort.abort());
    this.question()?.answer('skip');
  }

  clear(): void {
    if (!this.busy()) this.transfers.set([]);
  }

  private stopAll(): void {
    this.queue.length = 0;
    this.always = null;
    this.transfers().forEach((t) => t.abort.abort());
    this.question()?.answer('skip');
    this.transfers.set([]);
  }

  private async work(): Promise<void> {
    this.running += 1;
    for (let next = this.queue.shift(); next; next = this.queue.shift()) await next();
    this.running -= 1;
    if (this.running === 0) this.always = null;
    if (this.running === 0 && this.state.user()) await this.state.refreshAccount().catch(() => undefined);
  }

  private set(id: number, change: Partial<Transfer>): void {
    this.transfers.update((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }

  private async send(file: File, id: number, signal: AbortSignal, where: () => Promise<Place>): Promise<void> {
    if (signal.aborted) return this.set(id, { state: 'skipped' });
    this.set(id, { state: 'sending' });
    try {
      const place = await where();
      const done = await this.state.client.upload(file, {
        spaceId: place.spaceId,
        parentId: place.folderId,
        ...(place.file ? { fileId: place.file.id, replaces: place.file.versionId } : {}),
        signal,
        onProgress: (sent) => this.set(id, { sent }),
        onConflict: async (existing) => {
          if (place.file) throw new Error('Somebody else has changed this file since. Load the page again, then you replace their version.');
          const choice = await this.ask(existing, signal);
          if (choice === 'skip') return null;
          return choice === 'replace' ? { replaces: existing.versionId! } : { name: await this.freeName(file.name, place) };
        }
      });
      this.set(id, { state: done ? 'done' : 'skipped' });
      if (done && !place.file) this.arrived.set({ ...place });
    } catch (err) {
      this.set(id, signal.aborted ? { state: 'skipped' } : { state: 'failed', message: this.state.errorText(err) });
    }
  }

  /** One question at a time, also when several uploads meet a taken name. */
  private ask(existing: FileItem, signal: AbortSignal): Promise<Choice> {
    const answer = this.questions.then(
      () =>
        new Promise<Choice>((resolve) => {
          if (signal.aborted) return resolve('skip'); // Cancelled or signed out while waiting for its turn
          // A folder cannot be replaced by a file, so that is asked again
          if (this.always && !(this.always === 'replace' && existing.kind === 'folder')) return resolve(this.always);
          this.question.set({
            existing,
            answer: (choice, forAll = false) => {
              if (forAll) this.always = choice;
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
