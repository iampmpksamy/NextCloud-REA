import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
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
  answer: (choice: Choice) => void;
}

/** A folder, or the top folder of a space. No space: the personal one. */
export interface Place {
  spaceId: string | null;
  folderId: string | null;
  /** Not into the folder: new content for this one file. */
  file?: { id: string; versionId: string };
}

const PARALLEL_UPLOADS = 2;

/** Uploads belong to the app, not to a page: they go on while the person looks at something else. */
@Injectable({ providedIn: 'root' })
export class TransfersService {
  private readonly state = inject(CloudStateService);

  readonly transfers = signal<Transfer[]>([]);
  readonly busy = computed(() => this.transfers().some((t) => t.state === 'sending' || t.state === 'waiting'));
  readonly question = signal<Question | null>(null);
  /** The folder that got a new file last. A new object each time, so that pages notice. */
  readonly arrived = signal<Place | null>(null);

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
    for (const file of files) {
      const t: Transfer = { id: (this.counter += 1), name: file.name, size: file.size, sent: 0, state: 'waiting', abort: new AbortController() };
      this.transfers.update((all) => [...all, t]);
      this.queue.push(() => this.send(file, t.id, t.abort.signal, place).then(done));
    }
    while (this.running < PARALLEL_UPLOADS && this.queue.length) void this.work();
  }

  clear(): void {
    if (!this.busy()) this.transfers.set([]);
  }

  private stopAll(): void {
    this.queue.length = 0;
    this.transfers().forEach((t) => t.abort.abort());
    this.question()?.answer('skip');
    this.transfers.set([]);
  }

  private async work(): Promise<void> {
    this.running += 1;
    for (let next = this.queue.shift(); next; next = this.queue.shift()) await next();
    this.running -= 1;
    if (this.running === 0 && this.state.user()) await this.state.refreshAccount().catch(() => undefined);
  }

  private set(id: number, change: Partial<Transfer>): void {
    this.transfers.update((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }

  private async send(file: File, id: number, signal: AbortSignal, place: Place): Promise<void> {
    if (signal.aborted) return this.set(id, { state: 'skipped' });
    this.set(id, { state: 'sending' });
    try {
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
          this.question.set({
            existing,
            answer: (choice) => {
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
