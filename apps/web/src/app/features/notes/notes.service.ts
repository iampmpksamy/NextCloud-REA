import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { CloudApiError } from '@dainas/cloud-sdk';
import { type FileItem, NOTE_ENDING, NOTES_FOLDER } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';

const IDLE_MS = 5000;
/** Every save is a version of the file, so typing without a pause does not save more often than this. */
const AT_MOST_MS = 60_000;
const AGAIN_MS = 30_000;
/** More than this is no note. */
export const MOST_NOTE_BYTES = 1024 * 1024;

interface Draft {
  text: string;
  /** The version that it was written on. */
  version: string;
}
export type NoteState = 'stored' | 'changed' | 'storing' | 'waiting' | 'failed';

/** One note that is open. It goes on saving after the page shows another one. */
export class OpenNote {
  readonly item = signal<FileItem>(null!);
  readonly text = signal('');
  readonly state = signal<NoteState>('stored');
  readonly storedAt = signal<Date | null>(null);
  /** What went wrong, in words. */
  readonly wrong = signal<string | null>(null);
  /** The file with the text of this page, after somebody else had changed the note too. */
  readonly second = signal<string | null>(null);
  /** As it is on the server. Null: something else is there. */
  private stored: string | null;
  private version: string;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private since = 0;
  private closed = false;

  constructor(
    private readonly notes: NotesService,
    item: FileItem,
    text: string,
    private readonly ends: { bom: string; line: string },
    readonly readOnly: boolean
  ) {
    this.item.set(item);
    this.text.set(text);
    this.stored = text;
    this.version = item.versionId!;
    const draft = readOnly ? null : notes.draftOf(item.id);
    if (draft && draft.text !== text) {
      this.text.set(draft.text);
      // Written on an older state: saving it finds that out, and keeps both
      this.version = draft.version;
      this.stored = null;
      this.state.set('changed');
      this.later(0);
    } else if (draft) notes.forget(item.id);
  }

  get open(): boolean {
    return this.text() !== this.stored;
  }
  write(text: string): void {
    if (this.readOnly || text === this.text()) return;
    this.text.set(text);
    this.notes.keep(this.item().id, { text, version: this.version });
    if (this.state() === 'stored') this.state.set('changed');
    this.since ||= Date.now();
    this.later(Math.min(IDLE_MS, Math.max(0, this.since + AT_MOST_MS - Date.now())));
  }
  private later(ms: number): void {
    clearTimeout(this.timer ?? undefined);
    if (!this.closed) this.timer = setTimeout(() => void this.save(), ms);
  }
  /** The account has changed, or the file is gone. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer ?? undefined);
  }

  /** Until everything that is written so far is stored, or it does not work. */
  async save(): Promise<void> {
    clearTimeout(this.timer ?? undefined);
    while (this.running) await this.running;
    if (!this.open || this.closed) return;
    this.running = this.store().finally(() => (this.running = null));
    await this.running;
  }

  private async store(): Promise<void> {
    const [text, id] = [this.text(), this.item().id];
    if (!navigator.onLine) {
      this.state.set('waiting');
      this.wrong.set('There is no connection.');
      return;
    }
    this.since = 0;
    this.state.set('storing');
    try {
      const file = this.fileOf(text);
      if (file.size > MOST_NOTE_BYTES) throw new CloudApiError(400, 'TOO_LONG', 'A note can be 1 MB long. Make it shorter, or begin a second one.');
      let item: FileItem;
      try {
        item = (await this.notes.client.upload(file, { fileId: id, replaces: this.version, parentId: this.item().parentId }))!;
      } catch (err) {
        if (!(err instanceof CloudApiError) || err.code !== 'VERSION_CONFLICT') throw err;
        const now = await this.notes.client.readText(id);
        // The answer to an earlier attempt was lost, or somebody wrote the same
        if (now.text !== null && plain(now.text) === text) item = now.item;
        else {
          item = await this.notes.keepBoth(now.item, file);
          this.second.set(item.id);
          this.notes.forget(id);
          this.notes.moved(id, item.id);
        }
      }
      this.version = item.versionId!;
      this.item.set({ ...this.item(), ...item });
      this.stored = text;
      this.storedAt.set(new Date());
      this.wrong.set(null);
      if (this.open) {
        this.notes.keep(item.id, { text: this.text(), version: this.version });
        this.state.set('changed');
        this.since ||= Date.now();
        this.later(IDLE_MS);
      } else {
        this.notes.forget(item.id);
        this.state.set('stored');
      }
      this.notes.changed.update((n) => n + 1);
    } catch (err) {
      const lasting = err instanceof CloudApiError && err.statusCode >= 400 && err.statusCode < 500 && ![401, 408, 423, 429].includes(err.statusCode);
      this.state.set(lasting ? 'failed' : 'waiting');
      this.wrong.set(this.notes.errorText(err));
      if (!lasting) this.later(AGAIN_MS);
    }
  }
  fileOf(text = this.text()): File {
    return new File([this.ends.bom + (this.ends.line === '\n' ? text : text.replace(/\n/g, this.ends.line))], this.item().name, { type: 'text/markdown' });
  }

  async rename(title: string): Promise<void> {
    const name = title + NOTE_ENDING;
    if (!title || name === this.item().name) return;
    const item = await this.notes.client.updateItem(this.item().id, { name });
    this.item.update((i) => ({ ...i, name: item.name, modifiedAt: item.modifiedAt }));
    this.notes.changed.update((n) => n + 1);
  }
}

/** As a text field holds it. */
const plain = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
export const titleOf = (name: string) => name.replace(/\.(md|markdown)$/i, '');
const stamp = (d: Date) => {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
};

@Injectable({ providedIn: 'root' })
export class NotesService {
  private readonly state = inject(CloudStateService);
  readonly client = this.state.client;
  /** Counts up when a note was stored or renamed. */
  readonly changed = signal(0);
  private readonly all = new Map<string, OpenNote>();
  private owner: string | undefined;
  private folder: Promise<string> | null = null;

  constructor() {
    effect(() => {
      const now = this.state.accountChanged() ? undefined : this.state.user()?.id;
      untracked(() => {
        if (now === this.owner) return;
        for (const n of this.all.values()) n.close();
        this.all.clear();
        this.folder = null;
        this.owner = now;
      });
    });
    window.addEventListener('online', () => this.saveAll(true));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.saveAll();
    });
  }
  errorText(err: unknown): string {
    return this.state.errorText(err);
  }
  saveAll(again = false): void {
    for (const n of this.all.values()) if (n.open && (again || n.state() !== 'failed')) void n.save();
  }

  // ── What is written and not stored yet. It stays in this browser, also when the page is closed. ──

  private key(id = ''): string {
    return `6dainas.note.${this.owner ?? this.state.user()?.id}.${id}`;
  }
  draftOf(id: string): Draft | null {
    try {
      const d = JSON.parse(localStorage.getItem(this.key(id)) ?? 'null') as Draft | null;
      return typeof d?.text === 'string' && typeof d.version === 'string' ? d : null;
    } catch {
      return null;
    }
  }
  keep(id: string, draft: Draft): void {
    try {
      localStorage.setItem(this.key(id), JSON.stringify(draft));
    } catch {
      /* Full or forbidden. It is still on its way to the server. */
    }
  }
  forget(id: string): void {
    try {
      localStorage.removeItem(this.key(id));
    } catch {
      /* Nothing was kept */
    }
  }
  drafts(): string[] {
    try {
      return Object.keys(localStorage).filter((k) => k.startsWith(this.key())).map((k) => k.slice(this.key().length));
    } catch {
      return [];
    }
  }

  // ── Notes ──

  /** Null: this cannot be shown as a note. */
  async load(id: string, readOnly: boolean): Promise<OpenNote | null> {
    const there = this.all.get(id);
    if (there?.open) return there;
    const item = await this.client.getItem(id);
    if (there && item.versionId === there.item().versionId && item.name === there.item().name && there.readOnly === readOnly) return there;
    if (item.kind !== 'file' || item.size > MOST_NOTE_BYTES) return null;
    const { item: now, text } = await this.client.readText(id);
    if (text === null) return null;
    // Typed in the meantime
    if (this.all.get(id)?.open) return this.all.get(id)!;
    const note = new OpenNote(this, now, plain(text), { bom: text.startsWith('\uFEFF') ? '\uFEFF' : '', line: text.includes('\r\n') ? '\r\n' : '\n' }, readOnly);
    this.all.set(id, note);
    return note;
  }
  drop(id: string): void {
    this.all.get(id)?.close();
    this.all.delete(id);
    this.forget(id);
  }
  moved(from: string, to: string): void {
    const n = this.all.get(from);
    if (!n) return;
    this.all.delete(from);
    this.all.set(to, n);
  }

  /** In one's own files. Made with the first note. */
  private notesFolder(): Promise<string> {
    return (this.folder = (async () => {
      const find = async () => (await this.client.listFolder(null)).items.find((i) => i.kind === 'folder' && i.name.toLowerCase() === NOTES_FOLDER.toLowerCase())?.id;
      const there = await find();
      if (there) return there;
      try {
        return (await this.client.createFolder({ name: NOTES_FOLDER, parentId: null })).id;
      } catch (err) {
        const meanwhile = await find();
        if (meanwhile) return meanwhile;
        throw err;
      }
    })());
  }
  /** With a number if the name is taken. */
  private async put(file: File, parentId: string, title: string): Promise<FileItem> {
    let n = 1;
    return (await this.client.upload(file, { parentId, name: title + NOTE_ENDING, onConflict: () => Promise.resolve({ name: `${title} ${(n += 1)}${NOTE_ENDING}` }) }))!;
  }
  async create(title = 'New note', file = new File([], 'note')): Promise<FileItem> {
    return this.put(file, await this.notesFolder(), title);
  }
  /** Beside the first one. Where that is not allowed, among one's own notes. */
  async keepBoth(first: FileItem, file: File): Promise<FileItem> {
    const title = `${titleOf(first.name)} (conflicted copy this browser ${stamp(new Date())})`;
    if (first.parentId) {
      try {
        return await this.put(file, first.parentId, title);
      } catch (err) {
        if (!(err instanceof CloudApiError) || ![403, 404].includes(err.statusCode)) throw err;
      }
    }
    return this.create(title, file);
  }
}
