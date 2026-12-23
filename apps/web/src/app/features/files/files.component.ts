import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { CompleteUpload, FileItem, FolderListing } from '@dainas/shared-types';
import { DainasIconComponent, type IconName } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { DialogComponent } from './dialog.component';

interface Transfer {
  id: number;
  name: string;
  size: number;
  sent: number;
  state: 'waiting' | 'sending' | 'done' | 'failed' | 'skipped';
  message?: string;
  abort: AbortController;
}
interface Question {
  existing: FileItem;
  answer: (choice: 'replace' | 'both' | 'skip') => void;
}

const PARALLEL_UPLOADS = 2;

@Component({
  selector: 'app-files',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, DialogComponent],
  template: `
    <div class="page-stack" (dragover)="onDrag($event, true)" (dragleave)="onDrag($event, false)" (drop)="onDrop($event)">
      <h1 class="sr-only">Files</h1>
      <div class="page-header">
        <nav class="crumbs" aria-label="Folder path">
          <a routerLink="/files" [attr.aria-current]="path().length ? null : 'page'">Files</a>
          @for (part of path(); track part.id; let last = $last) {
            <dainas-icon name="chevr" [size]="16" />
            <a [routerLink]="['/files', part.id]" [attr.aria-current]="last ? 'page' : null">{{ part.name }}</a>
          }
        </nav>
        <div class="tools">
          <button type="button" class="btn btn-secondary" (click)="open('new-folder')"><dainas-icon name="plus" [size]="18" /> New folder</button>
          <button type="button" class="btn btn-primary" (click)="picker.click()"><dainas-icon name="upload" [size]="18" /> Upload</button>
          <input #picker type="file" multiple hidden aria-label="Choose files to upload" (change)="onPicked(picker)" />
        </div>
      </div>

      <div aria-live="polite">
        @if (error()) {
          <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div>
        } @else if (notice()) {
          <div class="alert-banner" data-tone="success"><span>{{ notice() }}</span></div>
        }
      </div>

      @if (dragging()) {
        <div class="drop-hint">Drop files to upload them here</div>
      }

      <div class="surface-card table-card" [class.compact]="state.density() === 'compact'">
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col" class="size">Size</th>
              <th scope="col" class="date">Modified</th>
              <th scope="col"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (item of items(); track item.id) {
              <tr>
                <td class="name">
                  <dainas-icon [name]="iconOf(item)" />
                  @if (item.kind === 'folder') {
                    <a [routerLink]="['/files', item.id]">{{ item.name }}</a>
                  } @else {
                    <a [href]="state.client.downloadUrl(item.id)" [attr.download]="item.name">{{ item.name }}</a>
                  }
                </td>
                <td class="size">{{ item.kind === 'file' ? bytes(item.size) : '' }}</td>
                <td class="date">{{ when(item.modifiedAt) }}</td>
                <td class="actions">
                  <button type="button" class="icon-button" [attr.aria-label]="'Rename ' + item.name" title="Rename" (click)="open('rename', item)"><dainas-icon name="edit" [size]="18" /></button>
                  <button type="button" class="icon-button" [attr.aria-label]="'Move ' + item.name" title="Move" (click)="open('move', item)"><dainas-icon name="move" [size]="18" /></button>
                  <button type="button" class="icon-button" [attr.aria-label]="'Delete ' + item.name" title="Move to trash" (click)="trash(item)"><dainas-icon name="trash" [size]="18" /></button>
                </td>
              </tr>
            } @empty {
              <tr>
                <td colspan="4" class="empty">{{ loading() ? 'Loading…' : 'This folder is empty. Drop files here or choose Upload.' }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>

      @if (transfers().length) {
        <section class="surface-card transfers" aria-label="Uploads">
          <div class="transfer-head">
            <h2>Uploads</h2>
            @if (!busyTransfers()) {
              <button type="button" class="btn btn-secondary btn-sm" (click)="transfers.set([])">Clear</button>
            }
          </div>
          @for (t of transfers(); track t.id) {
            <div class="transfer">
              <span class="transfer-name">{{ t.name }}</span>
              @switch (t.state) {
                @case ('sending') {
                  <progress [value]="t.sent" [max]="t.size || 1" [attr.aria-label]="'Upload of ' + t.name"></progress>
                  <button type="button" class="icon-button" [attr.aria-label]="'Cancel ' + t.name" (click)="t.abort.abort()"><dainas-icon name="close" [size]="18" /></button>
                }
                @case ('waiting') { <small>Waiting</small> }
                @case ('done') { <small>Uploaded</small> }
                @case ('skipped') { <small>Not uploaded</small> }
                @case ('failed') { <small class="failed">{{ t.message }}</small> }
              }
            </div>
          }
        </section>
      }
    </div>

    @if (dialog(); as d) {
      <app-dialog [heading]="d.kind === 'rename' ? 'Rename' : d.kind === 'move' ? 'Move “' + d.item!.name + '”' : 'New folder'" (closed)="dialog.set(null)">
        @if (d.kind === 'move') {
          <p class="move-path">To: <strong>{{ moveTarget()?.path?.length ? '/' + pathText(moveTarget()!) : 'Files (top folder)' }}</strong></p>
          <ul class="move-list">
            @if (moveTarget()?.path?.length) {
              <li><button type="button" (click)="browse(moveTarget()!.path.at(-2)?.id ?? null)"><dainas-icon name="arrowl" [size]="18" /> Up</button></li>
            }
            @for (f of moveFolders(); track f.id) {
              <li><button type="button" (click)="browse(f.id)"><dainas-icon name="folder" [size]="18" /> {{ f.name }}</button></li>
            } @empty {
              <li class="none">No folders inside.</li>
            }
          </ul>
          @if (dialogError()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ dialogError() }}</span></div> }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" (click)="dialog.set(null)">Cancel</button>
            <button type="button" class="btn btn-primary" [disabled]="sameFolder()" (click)="submitDialog()">Move here</button>
          </div>
        } @else {
          <form (ngSubmit)="submitDialog()">
            <div class="form-field">
              <label for="item-name">Name</label>
              <input id="item-name" name="itemName" class="form-input" autocomplete="off" [(ngModel)]="nameInput" required maxlength="255" />
            </div>
            @if (dialogError()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ dialogError() }}</span></div> }
            <div class="dialog-actions">
              <button type="button" class="btn btn-secondary" (click)="dialog.set(null)">Cancel</button>
              <button type="submit" class="btn btn-primary">{{ d.kind === 'rename' ? 'Rename' : 'Create' }}</button>
            </div>
          </form>
        }
      </app-dialog>
    }

    @if (question(); as q) {
      <app-dialog heading="This name is already used" (closed)="q.answer('skip')">
        <p>“{{ q.existing.name }}” is already in this folder, changed {{ when(q.existing.modifiedAt) }}.</p>
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" (click)="q.answer('skip')">Skip</button>
          <button type="button" class="btn btn-secondary" (click)="q.answer('both')">Keep both</button>
          @if (q.existing.kind === 'file') {
            <button type="button" class="btn btn-primary" (click)="q.answer('replace')">Replace</button>
          }
        </div>
      </app-dialog>
    }
  `,
  styles: [
    `
      .crumbs {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.35rem;
        font-size: 1.05rem;
        min-height: 40px;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .crumbs a[aria-current] {
        color: var(--dainas-text-primary);
        font-weight: 600;
        text-decoration: none;
      }
      .tools {
        display: flex;
        gap: 0.5rem;
      }
      .table-card {
        padding: 0;
        overflow: hidden;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        table-layout: fixed;
      }
      th {
        text-align: left;
        font-size: 0.78rem;
        color: var(--dainas-text-muted);
        background: var(--dainas-bg-subtle);
        padding: 0.6rem 0.9rem;
      }
      td {
        padding: 0.55rem 0.9rem;
        border-top: 1px solid var(--dainas-border-subtle);
      }
      .compact td {
        padding-block: 0.15rem;
      }
      .name {
        display: flex;
        align-items: center;
        gap: 0.7rem;
      }
      .name dainas-icon {
        color: var(--dainas-accent);
      }
      .name a {
        color: var(--dainas-text-primary);
        text-decoration: none;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        line-height: 1.9;
      }
      .name a:hover {
        text-decoration: underline;
      }
      .size {
        width: 6.5rem;
        text-align: right;
        color: var(--dainas-text-secondary);
      }
      .date {
        width: 9.5rem;
        color: var(--dainas-text-secondary);
      }
      .actions,
      th:last-child {
        width: 9rem;
        text-align: right;
        white-space: nowrap;
      }
      .empty {
        padding: 2.5rem 1rem;
        text-align: center;
        color: var(--dainas-text-muted);
      }
      .drop-hint {
        padding: 1rem;
        border: 2px dashed var(--dainas-accent);
        border-radius: var(--dainas-radius-md);
        background: var(--dainas-accent-tint);
        text-align: center;
      }
      .transfer-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .transfer-head h2 {
        margin: 0;
        font-size: 1rem;
      }
      .transfer {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-height: 40px;
      }
      .transfer-name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      progress {
        width: 35%;
        accent-color: var(--dainas-accent);
      }
      .failed {
        color: var(--dainas-danger);
        max-width: 60%;
      }
      .move-list {
        list-style: none;
        margin: 0;
        padding: 0;
        max-height: 40vh;
        overflow-y: auto;
        border: 1px solid var(--dainas-border-subtle);
        border-radius: var(--dainas-radius-sm);
      }
      .move-list button {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        width: 100%;
        min-height: 44px;
        padding: 0 0.8rem;
        border: 0;
        background: none;
        color: inherit;
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .move-list button:hover {
        background: var(--dainas-bg-hover);
      }
      .move-list .none {
        padding: 0.8rem;
        color: var(--dainas-text-muted);
      }
      @media (max-width: 639px) {
        .size,
        .date {
          display: none;
        }
        .tools,
        .tools .btn {
          flex: 1;
        }
      }
    `
  ]
})
export class FilesComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);

  /** From the address; missing for the top folder. */
  readonly folder = input<string>();

  readonly listing = signal<FolderListing | null>(null);
  readonly items = computed(() => this.listing()?.items ?? []);
  readonly path = computed(() => this.listing()?.path ?? []);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly dragging = signal(false);

  readonly dialog = signal<{ kind: 'new-folder' | 'rename' | 'move'; item?: FileItem } | null>(null);
  readonly dialogError = signal<string | null>(null);
  nameInput = '';
  readonly moveTarget = signal<FolderListing | null>(null);
  readonly moveFolders = computed(() => (this.moveTarget()?.items ?? []).filter((i) => i.kind === 'folder' && i.id !== this.dialog()?.item?.id));
  readonly sameFolder = computed(() => (this.moveTarget()?.path.at(-1)?.id ?? null) === (this.dialog()?.item?.parentId ?? null));

  readonly transfers = signal<Transfer[]>([]);
  readonly busyTransfers = computed(() => this.transfers().some((t) => t.state === 'sending' || t.state === 'waiting'));
  readonly question = signal<Question | null>(null);
  private questions: Promise<unknown> = Promise.resolve();
  private readonly queue: Array<() => Promise<void>> = [];
  private running = 0;
  private counter = 0;

  readonly bytes = formatBytes;
  readonly when = formatWhen;

  constructor() {
    effect(() => {
      this.folder();
      untracked(() => {
        this.listing.set(null);
        this.notice.set(null);
        void this.load();
      });
    });
  }

  private get folderId(): string | null {
    return this.folder() ?? null;
  }

  async load(): Promise<void> {
    const wanted = this.folderId;
    this.loading.set(true);
    try {
      const listing = await this.state.client.listFolder(wanted);
      if (wanted !== this.folderId) return; // Another folder was opened meanwhile
      this.listing.set(listing);
      this.error.set(null);
    } catch (err) {
      if (wanted === this.folderId) this.error.set(this.state.errorText(err));
    } finally {
      this.loading.set(false);
    }
  }

  iconOf(item: FileItem): IconName {
    if (item.kind === 'folder') return 'folder';
    const type = item.mimeType ?? '';
    if (type.startsWith('image/')) return 'image';
    if (type.startsWith('video/')) return 'video';
    if (type.startsWith('audio/')) return 'music';
    if (/zip|compressed|tar|gzip/.test(type)) return 'archive';
    if (/sheet|excel|csv/.test(type)) return 'sheet';
    if (/^text\/|pdf|word|document/.test(type)) return 'filetext';
    return 'file';
  }

  pathText(listing: FolderListing): string {
    return listing.path.map((p) => p.name).join('/');
  }

  // ── New folder, rename, move, delete ──

  open(kind: 'new-folder' | 'rename' | 'move', item?: FileItem): void {
    this.nameInput = item?.name ?? '';
    this.dialogError.set(null);
    this.dialog.set({ kind, ...(item ? { item } : {}) });
    if (kind === 'move') void this.browse(this.folderId);
  }

  async browse(id: string | null): Promise<void> {
    try {
      this.moveTarget.set(await this.state.client.listFolder(id));
    } catch (err) {
      this.dialogError.set(this.state.errorText(err));
    }
  }

  async submitDialog(): Promise<void> {
    const d = this.dialog();
    if (!d) return;
    try {
      const client = this.state.client;
      if (d.kind === 'new-folder') await client.createFolder({ parentId: this.folderId, name: this.nameInput });
      else if (d.kind === 'rename') await client.updateItem(d.item!.id, { name: this.nameInput });
      else await client.updateItem(d.item!.id, { parentId: this.moveTarget()?.path.at(-1)?.id ?? null });
      this.dialog.set(null);
      await this.load();
    } catch (err) {
      this.dialogError.set(this.state.errorText(err));
    }
  }

  async trash(item: FileItem): Promise<void> {
    try {
      await this.state.client.trashItem(item.id);
      await this.load();
      this.notice.set(`“${item.name}” is in the trash. You can restore it for 30 days.`);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }

  // ── Uploads ──

  onPicked(picker: HTMLInputElement): void {
    this.add([...(picker.files ?? [])]);
    picker.value = '';
  }

  onDrag(event: DragEvent, over: boolean): void {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.dragging.set(over);
  }

  onDrop(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.dragging.set(false);
    const entries = [...event.dataTransfer.items].map((i) => ({ file: i.getAsFile(), folder: i.webkitGetAsEntry()?.isDirectory }));
    if (entries.some((e) => e.folder)) this.error.set('Whole folders cannot be uploaded yet. Create the folder here and upload its files.');
    this.add(entries.filter((e) => !e.folder && e.file).map((e) => e.file!));
  }

  private add(files: File[]): void {
    const parentId = this.folderId;
    for (const file of files) {
      const t: Transfer = { id: (this.counter += 1), name: file.name, size: file.size, sent: 0, state: 'waiting', abort: new AbortController() };
      this.transfers.update((all) => [...all, t]);
      this.queue.push(() => this.send(file, t.id, t.abort.signal, parentId));
    }
    while (this.running < PARALLEL_UPLOADS && this.queue.length) void this.work();
  }

  private async work(): Promise<void> {
    this.running += 1;
    for (let next = this.queue.shift(); next; next = this.queue.shift()) await next();
    this.running -= 1;
    if (this.running === 0) await this.state.refreshAccount().catch(() => undefined);
  }

  private set(id: number, change: Partial<Transfer>): void {
    this.transfers.update((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t)));
  }

  private async send(file: File, id: number, signal: AbortSignal, parentId: string | null): Promise<void> {
    this.set(id, { state: 'sending' });
    try {
      const done = await this.state.client.upload(file, {
        parentId,
        signal,
        onProgress: (sent) => this.set(id, { sent }),
        onConflict: (existing) => this.ask(existing, file.name)
      });
      this.set(id, { state: done ? 'done' : 'skipped' });
      if (parentId === this.folderId) await this.load();
    } catch (err) {
      this.set(id, signal.aborted ? { state: 'skipped' } : { state: 'failed', message: this.state.errorText(err) });
    }
  }

  /** One question at a time, also when several uploads meet a taken name. */
  private ask(existing: FileItem, name: string): Promise<CompleteUpload | null> {
    const answer = this.questions.then(
      () =>
        new Promise<'replace' | 'both' | 'skip'>((resolve) =>
          this.question.set({
            existing,
            answer: (choice) => {
              this.question.set(null);
              resolve(choice);
            }
          })
        )
    );
    this.questions = answer;
    return answer.then((choice) => {
      if (choice === 'skip') return null;
      if (choice === 'replace') return { replaces: existing.versionId! };
      return { name: this.freeName(name) };
    });
  }

  private freeName(name: string): string {
    const taken = new Set(this.items().map((i) => i.name.toLowerCase()));
    const dot = name.lastIndexOf('.');
    const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let n = 2;
    while (taken.has(`${stem} (${n})${ending}`.toLowerCase())) n += 1;
    return `${stem} (${n})${ending}`;
  }
}
