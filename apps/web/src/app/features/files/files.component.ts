import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { DainasIconComponent, type IconName } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { type Place, TransfersService } from '../../core/transfers.service';
import { DetailsComponent } from './details.component';
import { DialogComponent } from './dialog.component';
import { ShareDialogComponent } from './share-dialog.component';

@Component({
  selector: 'app-files',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, DetailsComponent, DialogComponent, ShareDialogComponent],
  template: `
    <div class="page-stack" (dragover)="onDrag($event, true)" (dragleave)="onDrag($event, false)" (drop)="onDrop($event)">
      <h1 class="sr-only">Files</h1>
      <div class="page-header">
        <nav class="crumbs" aria-label="Folder path">
          <a [routerLink]="top()" [attr.aria-current]="path().length ? null : 'page'">{{ title() }}</a>
          @for (part of path(); track part.id; let last = $last) {
            <dainas-icon name="chevr" [size]="16" />
            <a [routerLink]="[top(), part.id]" [attr.aria-current]="last ? 'page' : null">{{ part.name }}</a>
          }
        </nav>
        @if (canEdit()) {
        <div class="tools">
          <button type="button" class="btn btn-secondary" (click)="open('new-folder')"><dainas-icon name="plus" [size]="18" /> New folder</button>
          <button type="button" class="btn btn-primary" (click)="picker.click()"><dainas-icon name="upload" [size]="18" /> Upload</button>
          <input #picker type="file" multiple hidden aria-label="Choose files to upload" (change)="onPicked(picker)" />
        </div>
        }
      </div>

      @if (listing()?.share; as s) {
        <p class="page-subtitle">Shared by {{ s.by }}. {{ s.rights === 'edit' ? 'You can change what is inside. It counts towards their storage, and deleted items go into their trash.' : 'You can look and download.' }}</p>
      }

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

      <div class="beside" [class.with-details]="detailed()">
      <div class="surface-card table-card" [class.compact]="state.density() === 'compact'">
        <table>
          <thead>
            <tr>
              <th scope="col">Name</th>
              @if (canShare()) { <th scope="col" class="access">Access</th> }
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
                    <a [routerLink]="[top(), item.id]">{{ item.name }}</a>
                  } @else {
                    <a [href]="state.client.downloadUrl(item.id)" [attr.download]="item.name">{{ item.name }}</a>
                  }
                </td>
                @if (canShare()) { <td class="access">{{ accessOf(item) }}</td> }
                <td class="size">{{ item.kind === 'file' ? bytes(item.size) : '' }}</td>
                <td class="date">{{ when(item.modifiedAt) }}</td>
                <td class="actions">
                  @if (canShare()) {
                    <button type="button" class="icon-button" [attr.aria-label]="'Share ' + item.name" title="Share" (click)="sharing.set(item)"><dainas-icon name="share" [size]="18" /></button>
                  }
                  <button type="button" class="icon-button" [id]="'details-' + item.id" [attr.aria-label]="'Details of ' + item.name" title="Details and versions" [attr.aria-expanded]="detailed()?.id === item.id" (click)="detailsOf.set(item.id)"><dainas-icon name="info" [size]="18" /></button>
                  @if (canEdit()) {
                  <button type="button" class="icon-button" [attr.aria-label]="'Rename ' + item.name" title="Rename" (click)="open('rename', item)"><dainas-icon name="edit" [size]="18" /></button>
                  <button type="button" class="icon-button" [attr.aria-label]="'Move ' + item.name" title="Move" (click)="open('move', item)"><dainas-icon name="move" [size]="18" /></button>
                  <button type="button" class="icon-button" [attr.aria-label]="'Delete ' + item.name" title="Move to trash" (click)="trash(item)"><dainas-icon name="trash" [size]="18" /></button>
                  }
                </td>
              </tr>
            } @empty {
              <tr>
                <td [attr.colspan]="canShare() ? 5 : 4" class="empty">{{ loading() ? 'Loading…' : canEdit() ? 'This folder is empty. Drop files here or choose Upload.' : 'This folder is empty.' }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      @if (detailed(); as item) {
        <app-details [item]="item" [withVersions]="!listing()?.share" (closed)="closeDetails()" (changed)="load()" />
      }
      </div>
    </div>

    @if (sharing(); as item) {
      <app-share-dialog [item]="item" (closed)="sharing.set(null)" (changed)="load()" />
    }
    @if (dialog(); as d) {
      <app-dialog [heading]="d.kind === 'rename' ? 'Rename' : d.kind === 'move' ? 'Move “' + d.item!.name + '”' : 'New folder'" (closed)="dialog.set(null)">
        @if (d.kind === 'move') {
          @if (moveTarget(); as target) {
          <p class="move-path">To: <strong>{{ pathText(target) }}</strong></p>
          <ul class="move-list">
            @if (target.path.length > (target.share ? 1 : 0)) {
              <li><button type="button" (click)="browse(target.space?.id ?? null, target.path.at(-2)?.id ?? null)"><dainas-icon name="arrowl" [size]="18" /> Up</button></li>
            } @else if (canLeaveSpace()) {
              <li><button type="button" (click)="chooseSpace()"><dainas-icon name="arrowl" [size]="18" /> Other spaces</button></li>
            }
            @for (f of moveFolders(); track f.id) {
              <li><button type="button" (click)="browse(target.space?.id ?? null, f.id)"><dainas-icon name="folder" [size]="18" /> {{ f.name }}</button></li>
            } @empty {
              <li class="none">No folders inside.</li>
            }
          </ul>
          @if (target.space?.id !== listing()?.space?.id) {
            <p>{{ listing()?.space?.kind === 'personal' ? 'Everybody in “' + target.space?.name + '” will be able to change it, and see its older versions.' : 'The other members of “' + title() + '” will no longer see it.' }}</p>
          }
          } @else if (choosingSpace()) {
          <ul class="move-list">
            @for (s of state.spaces(); track s.id) {
              <li><button type="button" (click)="browse(s.id, null)"><dainas-icon [name]="s.kind === 'personal' ? 'user' : 'users'" [size]="18" /> {{ s.kind === 'personal' ? 'My files' : s.name }}</button></li>
            }
          </ul>
          } @else if (!dialogError()) {
            <p>Loading…</p>
          }
          @if (dialogError()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ dialogError() }}</span></div> }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" (click)="dialog.set(null)">Cancel</button>
            <button type="button" class="btn btn-primary" [disabled]="!moveTarget() || sameFolder()" (click)="submitDialog()">Move here</button>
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
      .access {
        width: 8.5rem;
        color: var(--dainas-text-secondary);
      }
      .date {
        width: 9.5rem;
        color: var(--dainas-text-secondary);
      }
      .actions,
      th:last-child {
        width: 14rem;
        text-align: right;
        white-space: nowrap;
      }
      .empty {
        padding: 2.5rem 1rem;
        text-align: center;
        color: var(--dainas-text-muted);
      }
      .beside {
        display: grid;
        gap: 1rem;
        align-items: start;
        grid-template-columns: minmax(0, 1fr);
      }
      @media (min-width: 1100px) {
        .with-details {
          grid-template-columns: minmax(0, 1fr) 21rem;
        }
      }
      @media (max-width: 1099px) {
        .with-details app-details {
          order: -1;
        }
      }
      .drop-hint {
        padding: 1rem;
        border: 2px dashed var(--dainas-accent);
        border-radius: var(--dainas-radius-md);
        background: var(--dainas-accent-tint);
        text-align: center;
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
        .access,
        .date {
          display: none;
        }
        .tools,
        .tools .btn {
          flex: 1;
        }
        /* The name gets a line of its own, the buttons the next one */
        tbody tr {
          display: flex;
          flex-wrap: wrap;
          border-top: 1px solid var(--dainas-border-subtle);
        }
        tbody td {
          flex: 1 1 100%;
          min-width: 0;
          border: 0;
        }
        tbody .actions {
          padding-top: 0;
        }
      }
    `
  ]
})
export class FilesComponent {
  readonly state = inject(CloudStateService);
  private readonly transfers = inject(TransfersService);

  /** From the address; missing for the personal space and the top folder. */
  readonly space = input<string>();
  readonly folder = input<string>();
  /** From the route: a folder of somebody else. */
  readonly shared = input(false);
  readonly top = computed(() => (this.shared() ? '/shared' : this.state.linkTo(this.space() ?? null)));
  readonly title = computed(() => this.shared() ? 'Shared' : (this.space() ? (this.listing()?.space?.name ?? this.state.space()?.name ?? 'Workspace') : 'Files'));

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
  readonly choosingSpace = signal(false);
  private browsing = 0;
  readonly moveFolders = computed(() => (this.moveTarget()?.items ?? []).filter((i) => i.kind === 'folder' && i.id !== this.dialog()?.item?.id));
  readonly sameFolder = computed(
    () =>
      this.moveTarget()?.space?.id === this.listing()?.space?.id &&
      (this.moveTarget()?.path.at(-1)?.id ?? null) === (this.dialog()?.item?.parentId ?? null)
  );
  /** Members cannot take files away from the others. */
  readonly canLeaveSpace = computed(() => this.state.spaces().length > 1 && !this.listing()?.share && this.listing()?.space?.role !== 'member');

  readonly sharing = signal<FileItem | null>(null);
  readonly canEdit = computed(() => this.listing()?.share?.rights !== 'view');
  /** Owners, in a workspace also managers. */
  readonly canShare = computed(() => Boolean(this.listing()?.space && this.listing()!.space!.role !== 'member'));
  readonly detailsOf = signal<string | null>(null);
  /** Always as the list shows it now. Gone from the list: gone from here. */
  readonly detailed = computed(() => this.items().find((i) => i.id === this.detailsOf()) ?? null);

  readonly bytes = formatBytes;
  readonly when = formatWhen;

  constructor() {
    effect(() => {
      this.folder();
      const space = this.space() ?? null;
      untracked(() => {
        this.state.workspaceId.set(space);
        this.listing.set(null);
        this.notice.set(null);
        this.detailsOf.set(null);
        this.sharing.set(null);
        this.dialog.set(null); // It belonged to the other folder
        void this.load();
      });
    });
    effect(() => {
      const arrived = this.transfers.arrived();
      untracked(() => {
        if (arrived && arrived.folderId === this.folderId && arrived.spaceId === this.place.spaceId) void this.load();
      });
    });
  }

  private get folderId(): string | null {
    return this.folder() ?? null;
  }

  private get place(): Place {
    return { spaceId: this.space() ?? null, folderId: this.folderId };
  }

  async load(): Promise<void> {
    const wanted = this.place;
    const stillHere = () => wanted.folderId === this.folderId && wanted.spaceId === this.place.spaceId;
    this.loading.set(true);
    try {
      const listing = await this.state.client.listFolder(wanted.folderId, wanted.spaceId);
      if (!stillHere()) return; // Another folder was opened meanwhile
      this.listing.set(listing);
      this.error.set(null);
    } catch (err) {
      if (stillHere()) this.error.set(this.state.errorText(err));
    } finally {
      this.loading.set(false);
    }
  }

  closeDetails(): void {
    const id = this.detailsOf();
    this.detailsOf.set(null);
    document.getElementById(`details-${id}`)?.focus();
  }

  accessOf(item: FileItem): string {
    const { people = 0, link = false } = item.access ?? {};
    const parts = [...(people ? [people === 1 ? '1 person' : `${people} people`] : []), ...(link ? ['Link'] : [])];
    if (this.space()) return ['Members', ...parts].join(', ');
    return parts.join(', ') || 'Only you';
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
    const space = listing.space?.kind === 'personal' ? 'My files' : (listing.space?.name ?? 'Shared');
    return [space, ...listing.path.map((p) => p.name)].join(' / ');
  }

  // ── New folder, rename, move, delete ──

  open(kind: 'new-folder' | 'rename' | 'move', item?: FileItem): void {
    this.nameInput = item?.name ?? '';
    this.dialogError.set(null);
    this.moveTarget.set(null);
    this.choosingSpace.set(false);
    this.dialog.set({ kind, ...(item ? { item } : {}) });
    if (kind === 'move') void this.browse(this.place.spaceId, this.folderId);
  }

  async browse(spaceId: string | null, id: string | null): Promise<void> {
    const request = (this.browsing += 1);
    this.moveTarget.set(null); // Nothing can be moved to a place that is not shown
    this.choosingSpace.set(false);
    this.dialogError.set(null);
    try {
      const listing = await this.state.client.listFolder(id, spaceId);
      if (request === this.browsing) this.moveTarget.set(listing);
    } catch (err) {
      if (request === this.browsing) this.dialogError.set(this.state.errorText(err));
    }
  }

  chooseSpace(): void {
    this.browsing += 1;
    this.moveTarget.set(null);
    this.choosingSpace.set(true);
  }

  async submitDialog(): Promise<void> {
    const d = this.dialog();
    const place = this.place;
    const target = this.moveTarget();
    if (!d || (d.kind === 'move' && !target)) return;
    try {
      const client = this.state.client;
      if (d.kind === 'new-folder') {
        const { spaceId, folderId } = place;
        await client.createFolder({ ...(spaceId ? { spaceId } : {}), parentId: folderId, name: this.nameInput });
      }
      else if (d.kind === 'rename') await client.updateItem(d.item!.id, { name: this.nameInput });
      else {
        await client.updateItem(d.item!.id, { spaceId: target!.space!.id, parentId: target!.path.at(-1)?.id ?? null });
        if (target!.space?.id !== this.listing()?.space?.id) void this.state.refreshAccount().catch(() => undefined);
      }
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
    this.transfers.add([...(picker.files ?? [])], this.place);
    picker.value = '';
  }

  onDrag(event: DragEvent, over: boolean): void {
    if (!this.canEdit() || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.dragging.set(over);
  }

  onDrop(event: DragEvent): void {
    if (!this.canEdit() || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.dragging.set(false);
    const entries = [...event.dataTransfer.items].map((i) => ({ file: i.getAsFile(), folder: i.webkitGetAsEntry()?.isDirectory }));
    if (entries.some((e) => e.folder)) this.error.set('Whole folders cannot be uploaded yet. Create the folder here and upload its files.');
    this.transfers.add(
      entries.filter((e) => !e.folder && e.file).map((e) => e.file!),
      this.place
    );
  }
}
