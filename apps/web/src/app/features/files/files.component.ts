import { NgTemplateOutlet } from '@angular/common';
import { Component, DestroyRef, HostListener, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { UploadMemory } from '@dainas/cloud-sdk';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { iconOf, viewOf } from '../../core/kinds';
import { OfficeService } from '../../core/office.service';
import { droppedFiles, pickedFolder, type Place, TransfersService } from '../../core/transfers.service';
import { TagDialogComponent } from './tag-dialog.component';
import { TagsComponent } from './tags.component';
import { StarComponent } from './star.component';
import { ThumbComponent } from './thumb.component';
import { DetailsComponent } from './details.component';
import { DialogComponent } from './dialog.component';
import { LockDialogComponent } from './lock-dialog.component';
import { MoveDialogComponent, items as countItems } from './move-dialog.component';
import { ShareDialogComponent } from './share-dialog.component';
import { ViewerComponent } from './viewer.component';

const NEW_KINDS = [
  { ending: 'docx', label: 'Text document (Word)' },
  { ending: 'xlsx', label: 'Spreadsheet (Excel)' },
  { ending: 'pptx', label: 'Presentation (PowerPoint)' }
];

@Component({
  selector: 'app-files',
  standalone: true,
  imports: [FormsModule, NgTemplateOutlet, RouterLink, DainasIconComponent, DetailsComponent, DialogComponent, LockDialogComponent, MoveDialogComponent, ShareDialogComponent, StarComponent, TagDialogComponent, TagsComponent, ThumbComponent, ViewerComponent],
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
        <div class="tools">
          <div class="views" role="group" aria-label="View">
            <button type="button" [attr.aria-pressed]="!grid()" (click)="state.setFilesView('list')">List</button>
            <button type="button" [attr.aria-pressed]="grid()" (click)="state.setFilesView('grid')">Grid</button>
          </div>
        @if (canEdit()) {
          <button type="button" class="btn btn-secondary" (click)="open('new-folder')"><dainas-icon name="plus" [size]="18" /> New folder</button>
          @if (newKinds().length) { <button type="button" class="btn btn-secondary" (click)="open('new-document')"><dainas-icon name="plus" [size]="18" /> New document</button> }
          <button type="button" class="btn btn-secondary for-folders" (click)="folderPicker.click()"><dainas-icon name="folder" [size]="18" /> Upload folder</button>
          <button type="button" class="btn btn-primary" (click)="picker.click()"><dainas-icon name="upload" [size]="18" /> Upload</button>
          <input #picker type="file" multiple hidden aria-label="Choose files to upload" (change)="onPicked(picker)" />
          <input #folderPicker type="file" webkitdirectory hidden aria-label="Choose a folder to upload" (change)="onFolderPicked(folderPicker)" />
        }
        </div>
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
        <div class="drop-hint">Drop files or folders to upload them here</div>
      }

      <p class="sr-only" role="status">{{ chosen().length ? countItems(chosen().length) + ' selected' : '' }}</p>
      @if (chosen().length) {
        <div class="selection" role="toolbar" aria-label="Selected items">
          <button type="button" class="icon-button" aria-label="Clear selection" title="Clear selection" (click)="selected.set([])"><dainas-icon name="close" [size]="18" /></button>
          <strong>{{ chosen().length }} selected</strong>
          <span class="space"></span>
          <button type="button" class="btn btn-sm" (click)="moving.set(chosen())"><dainas-icon [name]="canEdit() ? 'move' : 'copy'" [size]="18" /> {{ canEdit() ? 'Move or copy' : 'Copy' }}</button>
          <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="download(chosen())"><dainas-icon name="download" [size]="18" /> Download</button>
          @if (listing()?.space) { <button type="button" class="btn btn-sm" (click)="tagging.set(chosen())"><dainas-icon name="tag" [size]="18" /> Tags</button> }
          @if (chosen().length === 1 && canShare()) { <button type="button" class="btn btn-sm" (click)="sharing.set(chosen()[0]!)"><dainas-icon name="share" [size]="18" /> Share</button> }
          @if (chosen().length === 1 && canEdit()) { <button type="button" class="btn btn-sm" (click)="open('rename', chosen()[0])"><dainas-icon name="edit" [size]="18" /> Rename</button> }
          @if (canEdit()) { <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="trash(chosen())"><dainas-icon name="trash" [size]="18" /> Delete</button> }
        </div>
      }

      <ng-template #nameOf let-item>
        @if (item.kind === 'folder') {
          <a [routerLink]="[top(), item.id]">{{ item.name }}</a>
        } @else if (viewOf(item)) {
          <a [routerLink]="[]" [queryParams]="{ open: item.id }">{{ item.name }}</a>
        } @else if (office.opens(item.name)) {
          <a [routerLink]="['/office', item.id]">{{ item.name }}</a>
        } @else {
          <a [href]="state.client.downloadUrl(item.id)" [attr.download]="item.name">{{ item.name }}</a>
        }
      </ng-template>
      <ng-template #pickAll>
        <input type="checkbox" aria-label="Select all" [checked]="chosen().length > 0 && chosen().length === items().length" [indeterminate]="chosen().length > 0 && chosen().length < items().length" [disabled]="!items().length" (change)="selectAll(chosen().length < items().length)" />
      </ng-template>
      <ng-template #pick let-item>
        <input type="checkbox" [attr.aria-label]="'Select ' + item.name" [checked]="isSelected(item.id)" (click)="select(item.id, $event)" />
      </ng-template>
      <ng-template #lockOf let-item>
        @if (item.lock; as lock) {
          <button type="button" class="lock" [title]="lock.mine ? 'You have locked this file' : lock.by.displayName + ' is changing this file'" [attr.aria-label]="'Locked: ' + item.name" (click)="locked.set(item)"><dainas-icon name="lock" [size]="16" /></button>
        }
        @if (item.secondVersion) {
          <a class="btn btn-secondary btn-sm two" [routerLink]="['/files/conflicts', item.id]" title="Changed in two places at once. Choose a version" [attr.aria-label]="'Compare versions: ' + item.name">Compare</a>
        }
      </ng-template>
      <ng-template #more let-item>
        <app-star [item]="item" (changed)="mark(item.id, $event)" (failed)="error.set($event)" />
        <button type="button" class="icon-button" [id]="'details-' + item.id" [attr.aria-label]="'Details of ' + item.name" title="Details and versions" [attr.aria-expanded]="detailed()?.id === item.id" (click)="detailsOf.set(item.id)"><dainas-icon name="info" [size]="18" /></button>
      </ng-template>

      <div class="beside" [class.with-details]="detailed()">
      @if (grid()) {
      <div>
        @if (items().length) {
          <label class="all"><ng-container [ngTemplateOutlet]="pickAll" /> <span aria-hidden="true">Select all</span></label>
          <ul class="cards" aria-label="Files and folders">
            @for (item of items(); track item.id) {
              <li class="surface-card" [class.selected]="isSelected(item.id)">
                <app-thumb [item]="item" />
                <div class="title"><ng-container [ngTemplateOutlet]="nameOf" [ngTemplateOutletContext]="{ $implicit: item }" /></div>
                <small>{{ item.kind === 'file' ? bytes(item.size) + ', ' : '' }}{{ when(item.modifiedAt) }}</small>
                @if (item.tags?.length) { <app-tags class="one-line" [tags]="item.tags!" [most]="2" /> }
                <div class="foot">
                  <ng-container [ngTemplateOutlet]="pick" [ngTemplateOutletContext]="{ $implicit: item }" />
                  <ng-container [ngTemplateOutlet]="lockOf" [ngTemplateOutletContext]="{ $implicit: item }" />
                  <span class="space"></span>
                  <ng-container [ngTemplateOutlet]="more" [ngTemplateOutletContext]="{ $implicit: item }" />
                </div>
              </li>
            }
          </ul>
        } @else { <p class="surface-card empty">{{ nothing() }}</p> }
      </div>
      } @else {
      <div class="surface-card table-card" [class.compact]="state.density() === 'compact'">
        <table>
          <thead>
            <tr>
              <th scope="col" class="pick"><ng-container [ngTemplateOutlet]="pickAll" /></th>
              <th scope="col">Name</th>
              @if (canShare()) { <th scope="col" class="access">Access</th> }
              <th scope="col" class="size">Size</th>
              <th scope="col" class="date">Modified</th>
              <th scope="col"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            @for (item of items(); track item.id) {
              <tr [class.selected]="isSelected(item.id)">
                <td class="pick"><ng-container [ngTemplateOutlet]="pick" [ngTemplateOutletContext]="{ $implicit: item }" /></td>
                <td>
                  <div class="name">
                    <dainas-icon [name]="iconOf(item)" />
                    <div class="words">
                      <ng-container [ngTemplateOutlet]="nameOf" [ngTemplateOutletContext]="{ $implicit: item }" />
                      @if (item.tags?.length) { <app-tags class="one-line" [tags]="item.tags!" [most]="3" /> }
                    </div>
                    <ng-container [ngTemplateOutlet]="lockOf" [ngTemplateOutletContext]="{ $implicit: item }" />
                  </div>
                </td>
                @if (canShare()) { <td class="access">{{ accessOf(item) }}</td> }
                <td class="size">{{ item.kind === 'file' ? bytes(item.size) : '' }}</td>
                <td class="date">{{ when(item.modifiedAt) }}</td>
                <td class="actions">
                  @if (canShare()) {
                    <button type="button" class="icon-button" [attr.aria-label]="'Share ' + item.name" title="Share" (click)="sharing.set(item)"><dainas-icon name="share" [size]="18" /></button>
                  }
                  <ng-container [ngTemplateOutlet]="more" [ngTemplateOutletContext]="{ $implicit: item }" />
                  @if (item.kind === 'file') {
                    <a class="icon-button" [href]="state.client.downloadUrl(item.id)" [attr.download]="item.name" [attr.aria-label]="'Download ' + item.name" title="Download"><dainas-icon name="download" [size]="18" /></a>
                  } @else {
                    <button type="button" class="icon-button" [disabled]="busy()" [attr.aria-label]="'Download ' + item.name" title="Download as a ZIP file" (click)="download([item])"><dainas-icon name="download" [size]="18" /></button>
                  }
                  @if (!canEdit()) {
                  <button type="button" class="icon-button" [attr.aria-label]="'Copy ' + item.name" title="Copy to my files" (click)="moving.set([item])"><dainas-icon name="copy" [size]="18" /></button>
                  } @else {
                  <button type="button" class="icon-button" [attr.aria-label]="'Rename ' + item.name" title="Rename" (click)="open('rename', item)"><dainas-icon name="edit" [size]="18" /></button>
                  <button type="button" class="icon-button" [attr.aria-label]="'Move ' + item.name" title="Move or copy" (click)="moving.set([item])"><dainas-icon name="move" [size]="18" /></button>
                  <button type="button" class="icon-button" [attr.aria-label]="'Delete ' + item.name" title="Move to trash" [disabled]="busy()" (click)="trash([item])"><dainas-icon name="trash" [size]="18" /></button>
                  }
                </td>
              </tr>
            } @empty {
              <tr>
                <td [attr.colspan]="canShare() ? 6 : 5" class="empty">{{ nothing() }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      }
      @if (detailed(); as item) {
        <app-details [item]="item" [access]="canShare() ? accessOf(item) : null" [withVersions]="!listing()?.share" [first]="withVersionsOf() === item.id ? 'versions' : 'details'" (closed)="closeDetails()" (changed)="load()" (tagging)="tagging.set([item])" />
      }
      </div>
    </div>

    @if (sharing(); as item) {
      <app-share-dialog [item]="item" (closed)="sharing.set(null)" (changed)="load()" />
    }
    @if (tagging(); as chosen) {
      <app-tag-dialog [chosen]="chosen" [space]="space() ?? null" (closed)="tagging.set(null)" (changed)="load()" />
    }
    @if (locked(); as item) {
      <app-lock-dialog [item]="item" [manages]="canShare()" [readAt]="viewOf(item) ? null : state.client.downloadUrl(item.id)" (closed)="locked.set(null)" (read)="locked.set(null); view(item.id)" (copy)="locked.set(null); onlyCopy.set(true); moving.set([item])" (ended)="lockEnded(item)" />
    }
    @if (moving(); as chosen) {
      <app-move-dialog [chosen]="chosen" [from]="listing()!" [copyOnly]="!canEdit() || onlyCopy()" (closed)="moved()" (changed)="notice.set($event || null)" />
    }
    @if (viewing(); as file) {
      <app-viewer [files]="files()" [current]="file.id" [address]="contentOf" [pdfAddress]="pdfOf" (moved)="view($event)" (closed)="view(null)" />
    }
    @if (dialog(); as d) {
      <app-dialog [heading]="d.kind === 'rename' ? 'Rename' : d.kind === 'new-folder' ? 'New folder' : 'New document'" (closed)="dialog.set(null)">
          <form (ngSubmit)="submitDialog()">
            @if (d.kind === 'new-document') {
              <div class="form-field">
                <label for="item-kind">Kind</label>
                <select id="item-kind" name="itemKind" class="form-input" [(ngModel)]="kindInput">
                  @for (k of newKinds(); track k.ending) { <option [value]="k.ending">{{ k.label }}</option> }
                </select>
              </div>
            }
            <div class="form-field">
              <label for="item-name">Name</label>
              <input id="item-name" name="itemName" class="form-input" autocomplete="off" [(ngModel)]="nameInput" required maxlength="255" />
            </div>
            @if (dialogError()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ dialogError() }}</span></div> }
            <div class="dialog-actions">
              <button type="button" class="btn btn-secondary" (click)="dialog.set(null)">Cancel</button>
              <button type="submit" class="btn btn-primary" [disabled]="creating()">{{ d.kind === 'rename' ? 'Rename' : 'Create' }}</button>
            </div>
          </form>
      </app-dialog>
    }
  `,
  styles: [
    `
      /* Down to the end of the page, so that files can be dropped below a short list too */
      :host {
        flex: 1;
        display: flex;
        flex-direction: column;
      }
      .page-stack {
        flex: 1;
      }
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
        flex-wrap: wrap;
        gap: 0.5rem;
      }
      .views {
        display: flex;
        padding: 3px;
        border-radius: var(--dainas-radius-sm);
        background: var(--dainas-bg-hover);
      }
      .views button {
        min-width: 3.4rem;
        padding: 0.4rem 0.7rem;
        border: 0;
        border-radius: calc(var(--dainas-radius-sm) - 2px);
        background: none;
        color: var(--dainas-text-secondary);
        font: inherit;
        font-size: 0.875rem;
        font-weight: 600;
        cursor: pointer;
      }
      .views button[aria-pressed='true'] {
        background: var(--dainas-bg-surface);
        color: var(--dainas-text-primary);
        box-shadow: var(--dainas-shadow-sm);
      }
      .all {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        min-height: 36px;
        padding-left: 0.8rem;
        margin-bottom: 0.35rem;
        color: var(--dainas-text-secondary);
        font-size: 0.875rem;
      }
      .cards {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(180px, 44%), 1fr));
        gap: 1rem;
        list-style: none;
        margin: 0;
        padding: 0;
      }
      .cards li {
        position: relative;
        display: flex;
        flex-direction: column;
        min-width: 0;
        padding: 0.75rem;
      }
      .cards .title {
        margin-top: 0.6rem;
        font-weight: 600;
      }
      .cards .title a {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--dainas-text-primary);
        text-decoration: none;
      }
      /* The whole card opens the item, except what lies in the last line */
      .cards .title a::after {
        content: '';
        position: absolute;
        inset: 0;
      }
      .cards .title a:hover {
        text-decoration: underline;
      }
      .cards small {
        color: var(--dainas-text-secondary);
      }
      .cards .foot {
        position: relative;
        z-index: 1;
        display: flex;
        flex-wrap: wrap;
        gap: 0.35rem;
        align-items: center;
        margin: auto -0.35rem -0.35rem 0;
        padding-top: 0.35rem;
      }
      .foot .space {
        flex: 1;
      }
      .cards .selected {
        border-color: var(--dainas-accent);
        background: var(--dainas-accent-tint);
      }
      .table-card {
        container-type: inline-size; /* The name needs room, beside the details and on tablets too */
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
      .words {
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      .lock {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 32px;
        height: 32px;
        border: 0;
        border-radius: var(--dainas-radius-sm);
        background: none;
        color: var(--dainas-text-secondary);
        cursor: pointer;
      }
      .two {
        flex: none;
      }
      .lock:hover {
        background: var(--dainas-bg-hover);
      }
      .words app-tags {
        margin-bottom: 0.2rem;
      }
      .cards app-tags {
        margin-top: 0.4rem;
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
        width: 17.9rem;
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
      .pick {
        width: 2.75rem;
        padding-right: 0;
      }
      .all input,
      .foot input,
      .pick input {
        flex: none;
        width: 18px;
        height: 18px;
        vertical-align: middle;
        accent-color: var(--dainas-accent);
      }
      .selected td {
        background: var(--dainas-accent-tint);
      }
      .selection {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.35rem 0.5rem;
        padding: 0.35rem 0.6rem;
        border-radius: var(--dainas-radius-md);
        background: var(--dainas-accent-tint);
        position: sticky;
        top: 66px;
        z-index: 5;
      }
      .selection .space {
        flex: 1;
      }
      .selection .btn {
        background: none;
        color: var(--dainas-accent-text, var(--dainas-accent));
      }
      .selection .btn:hover {
        background: var(--dainas-bg-hover);
      }
      @container (max-width: 930px) {
        .access {
          display: none;
        }
      }
      @container (max-width: 790px) {
        .size {
          display: none;
        }
      }
      @container (max-width: 690px) {
        .date {
          display: none;
        }
      }
      @media (max-width: 639px) {
        .tools,
        .tools .btn {
          flex: 1;
        }
        .tools .for-folders {
          display: none; /* Phones cannot choose folders */
        }
      }
      @container (max-width: 540px) {
        thead,
        tbody {
          display: block;
        }
        thead tr {
          display: flex;
        }
        thead th:last-child {
          display: none;
        }
        /* Checkbox and name on one line, the buttons on the next one */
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
        tbody .pick {
          flex: 0 0 2.75rem;
          padding-top: 0.85rem;
        }
        tbody .pick + td {
          flex: 1 1 calc(100% - 2.75rem);
        }
        thead {
          background: var(--dainas-bg-subtle);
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

  /** From the address: the file that is shown over the page. */
  readonly openFile = input<string>(undefined, { alias: 'open' });
  readonly files = computed(() => this.items().filter((i) => i.kind === 'file'));
  readonly viewing = computed(() => this.files().find((i) => i.id === this.openFile()) ?? null);
  readonly contentOf = (id: string) => this.state.client.downloadUrl(id);
  readonly pdfOf = (id: string) => this.state.client.pdfUrl(id);

  readonly selected = signal<string[]>([]);
  /** In the order of the list, and only what is still there. */
  readonly chosen = computed(() => {
    const ids = new Set(this.selected());
    return this.items().filter((i) => ids.has(i.id));
  });
  private lastPicked: string | null = null;
  readonly moving = signal<FileItem[] | null>(null);
  readonly onlyCopy = signal(false);
  readonly locked = signal<FileItem | null>(null);
  readonly tagging = signal<FileItem[] | null>(null);
  /** Several items are being deleted, or packed. */
  readonly busy = signal(false);

  readonly dialog = signal<{ kind: 'new-folder' | 'new-document' | 'rename'; item?: FileItem } | null>(null);
  readonly dialogError = signal<string | null>(null);
  nameInput = '';

  readonly sharing = signal<FileItem | null>(null);
  readonly canEdit = computed(() => this.listing()?.share?.rights !== 'view');
  /** Owners, in a workspace also managers. */
  readonly canShare = computed(() => Boolean(this.listing()?.space && this.listing()!.space!.role !== 'member'));
  readonly detailsOf = signal<string | null>(null);
  /** From the address /item/…: what to show of which item, once it is in the list. */
  readonly show = input<string>();
  readonly item = input<string>();
  readonly withVersionsOf = signal<string | null>(null);
  /** Always as the list shows it now. Gone from the list: gone from here. */
  readonly detailed = computed(() => this.items().find((i) => i.id === this.detailsOf()) ?? null);

  readonly grid = computed(() => this.state.filesView() === 'grid');
  readonly nothing = computed(() => this.loading() ? 'Loading…' : !this.listing() ? 'This folder could not be loaded.' : this.canEdit() ? 'This folder is empty. Drop files or folders here, or choose Upload.' : 'This folder is empty.');

  readonly bytes = formatBytes;
  readonly when = formatWhen;
  readonly iconOf = iconOf;
  readonly viewOf = viewOf;
  readonly office = inject(OfficeService);
  /** Only what the office server can change */
  readonly newKinds = computed(() => NEW_KINDS.filter((k) => this.office.opens(`x.${k.ending}`) === 'edit'));
  kindInput = 'docx';
  readonly creating = signal(false);
  /** So that a second try after a lost answer does not make a second file */
  private newDocument = { name: '', memory: new UploadMemory() };
  readonly countItems = countItems;
  private readonly router = inject(Router);
  private reload: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    effect(() => {
      this.folder();
      const space = this.space() ?? null;
      untracked(() => {
        this.state.workspaceId.set(space);
        this.listing.set(null);
        this.notice.set(null);
        this.error.set(null);
        this.detailsOf.set(null);
        this.sharing.set(null);
        this.selected.set([]);
        this.moving.set(null);
        this.onlyCopy.set(false);
        this.locked.set(null);
        this.tagging.set(null);
        this.dialog.set(null); // It belonged to the other folder
        void this.load();
      });
    });
    effect(() => {
      const [show, id, listing] = [this.show(), this.item(), this.listing()];
      if (show && id && listing) untracked(() => this.showNow(show, id));
    });
    const before = this.transfers.arrived(); // The first loading shows it already
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.reload ?? undefined);
      this.request += 1; // A late answer belongs to nobody
    });
    effect(() => {
      const arrived = this.transfers.arrived();
      if (arrived === before) return;
      untracked(() => {
        if (!arrived || arrived.folderId !== this.folderId || arrived.spaceId !== this.place.spaceId || this.reload) return;
        // With many small files, once for all that arrive in this moment
        this.reload = setTimeout(() => {
          this.reload = null;
          void this.load();
        }, 300);
      });
    });
  }

  private get folderId(): string | null {
    return this.folder() ?? null;
  }

  private get place(): Place {
    return { spaceId: this.space() ?? null, folderId: this.folderId, link: this.folderId ? `${this.top()}/${this.folderId}` : this.top() };
  }

  private request = 0;
  private notLoaded: string | null = null;
  async load(): Promise<void> {
    const wanted = this.place;
    const request = (this.request += 1);
    const stillHere = () => request === this.request && wanted.folderId === this.folderId && wanted.spaceId === this.place.spaceId;
    this.loading.set(true);
    const { marks } = this;
    try {
      const listing = await this.state.client.listFolder(wanted.folderId, wanted.spaceId);
      if (!stillHere()) return; // Another folder was opened meanwhile, or it was asked for again
      if (marks !== this.marks) return void this.load(); // Asked for before a star was changed
      const { space } = listing;
      if (space && space.kind !== 'personal' && !wanted.spaceId) {
        // Opened by an address without its workspace. Tags, members and uploads go by the address.
        return void this.router.navigate(['/w', space.id, 'files', wanted.folderId], { replaceUrl: true, queryParamsHandling: 'preserve' });
      }
      this.listing.set(listing);
      // What went wrong with something else is still worth reading
      if (this.error() === this.notLoaded) this.error.set(null);
    } catch (err) {
      if (stillHere()) this.error.set((this.notLoaded = this.state.errorText(err)));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }

  closeDetails(): void {
    const id = this.detailsOf();
    this.detailsOf.set(null);
    this.withVersionsOf.set(null);
    document.getElementById(`details-${id}`)?.focus();
  }

  private showNow(show: string, id: string): void {
    const item = this.items().find((i) => i.id === id);
    const open = show === 'open' && item?.kind === 'file' && viewOf(item) !== null;
    // Once, not again with "back" or a reload
    void this.router.navigate([], { queryParams: { show: null, item: null, ...(open ? { open: id } : {}) }, queryParamsHandling: 'merge', replaceUrl: true });
    if (!item) return this.error.set('This item is not in this folder any more.');
    if (open) return;
    if (show === 'open' && this.office.opens(item.name)) return void this.router.navigate(['/office', id]);
    if (show === 'share' && this.canShare()) return this.sharing.set(item);
    this.withVersionsOf.set(show === 'versions' ? id : null);
    this.detailsOf.set(id);
    if (show === 'share') this.notice.set(`“${item.name}” can only be shared by its owner, or by whoever manages the workspace.`);
  }

  private marks = 0;
  mark(id: string, favourite: boolean): void {
    this.marks += 1;
    this.listing.update((l) => l && { ...l, items: l.items.map((i) => (i.id === id ? { ...i, favourite } : i)) });
  }

  accessOf(item: FileItem): string {
    const { people = 0, link = false } = item.access ?? {};
    const parts = [...(people ? [people === 1 ? '1 person' : `${people} people`] : []), ...(link ? ['Link'] : [])];
    if (this.space()) return ['Members', ...parts].join(', ');
    return parts.join(', ') || 'Only you';
  }

  // ── Selection ──

  private readonly picked = computed(() => new Set(this.selected()));
  isSelected(id: string): boolean {
    return this.picked().has(id);
  }

  /** With Shift: everything from the last one to this one. */
  select(id: string, event: MouseEvent): void {
    const on = (event.target as HTMLInputElement).checked;
    const all = this.items().map((i) => i.id);
    const [a, b] = [event.shiftKey && this.lastPicked ? all.indexOf(this.lastPicked) : -1, all.indexOf(id)];
    const ids = a < 0 ? [id] : all.slice(Math.min(a, b), Math.max(a, b) + 1);
    const these = new Set(ids);
    this.selected.update((now) => (on ? [...new Set([...now, ...ids])] : now.filter((x) => !these.has(x))));
    this.lastPicked = id;
  }

  selectAll(on: boolean): void {
    this.selected.set(on ? this.items().map((i) => i.id) : []);
  }

  @HostListener('document:keydown.escape', ['$event.target'])
  onEscape(target: EventTarget | null): void {
    // Escape belongs to whatever is open in front
    if (document.querySelector('dialog[open]') || (target instanceof Element && target.closest('app-details, .account'))) return;
    this.selected.set([]);
  }

  // ── Viewer. Its file stands in the address, so that "back" closes it. ──

  view(id: string | null): void {
    void this.router.navigate([], { queryParams: { open: id }, queryParamsHandling: 'merge', replaceUrl: true });
  }

  lockEnded(item: FileItem): void {
    this.locked.set(null);
    this.error.set(null);
    void this.load().then(() => this.notice.set(`“${item.name}” is not locked any more.`)); // When the sign is gone
  }

  moved(): void {
    this.moving.set(null);
    this.onlyCopy.set(false);
    this.selected.set([]);
    void this.load();
  }

  async download(chosen: FileItem[]): Promise<void> {
    this.error.set(null);
    this.busy.set(true);
    try {
      const { client } = this.state;
      const only = chosen.length === 1 && chosen[0]!.kind === 'file' ? chosen[0]! : null;
      const a = document.createElement('a');
      a.href = only ? client.downloadUrl(only.id) : client.archiveUrl((await client.startArchive(chosen.map((i) => i.id))).token);
      a.download = only?.name ?? '';
      a.click();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }

  // ── New folder, rename, move, delete ──

  open(kind: 'new-folder' | 'new-document' | 'rename', item?: FileItem): void {
    this.newDocument = { name: '', memory: new UploadMemory() };
    this.nameInput = item?.name ?? '';
    this.dialogError.set(null);
    this.dialog.set({ kind, ...(item ? { item } : {}) });
  }

  async submitDialog(): Promise<void> {
    const d = this.dialog();
    const place = this.place;
    if (!d || this.creating()) return;
    this.creating.set(true);
    try {
      const client = this.state.client;
      if (d.kind === 'new-document') {
        // The editor makes a new document out of an empty file
        const typed = this.nameInput.trim();
        if (!typed) return this.dialogError.set('Give it a name.');
        const name = typed.toLowerCase().endsWith(`.${this.kindInput}`) ? typed : `${typed}.${this.kindInput}`;
        if (this.newDocument.name !== name) this.newDocument = { name, memory: new UploadMemory() };
        const made = await client.upload(new File([], name), { spaceId: place.spaceId, parentId: place.folderId, memory: this.newDocument.memory, onConflict: () => Promise.resolve(null) });
        if (!made) return this.dialogError.set(`“${name}” is already here. Choose another name.`);
        this.dialog.set(null);
        await this.router.navigate(['/office', made.id]);
        return;
      }
      if (d.kind === 'new-folder') {
        const { spaceId, folderId } = place;
        await client.createFolder({ ...(spaceId ? { spaceId } : {}), parentId: folderId, name: this.nameInput });
      }
      else await client.updateItem(d.item!.id, { name: this.nameInput });
      this.dialog.set(null);
      this.error.set(null);
      await this.load();
    } catch (err) {
      this.dialogError.set(this.state.errorText(err));
    } finally {
      this.creating.set(false);
    }
  }

  async trash(chosen: FileItem[]): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      const results = await this.state.client.batch({ action: 'trash', ids: chosen.map((i) => i.id) });
      const wrong = results.filter((r) => r.error);
      const done = results.length - wrong.length;
      await this.load();
      if (wrong.length) {
        const named = wrong.slice(0, 5).map((r) => `“${chosen.find((i) => i.id === r.id)!.name}”: ${r.error!.message}`);
        this.error.set([`${countItems(wrong.length)} could not be deleted.`, ...named, ...(wrong.length > 5 ? [`And ${wrong.length - 5} more.`] : [])].join(' '));
      } else this.notice.set(`${chosen.length === 1 ? `“${chosen[0]!.name}” is` : `${countItems(done)} are`} in the trash. You can restore ${done === 1 ? 'it' : 'them'} for 30 days.`);
    } catch (err) {
      const text = this.state.errorText(err);
      await this.load(); // Some may be gone already
      this.error.set(text);
    } finally {
      this.busy.set(false);
    }
  }

  // ── Uploads ──

  onPicked(picker: HTMLInputElement): void {
    this.transfers.add([...(picker.files ?? [])], this.place);
    picker.value = '';
  }

  onFolderPicked(picker: HTMLInputElement): void {
    this.transfers.addTree(pickedFolder([...(picker.files ?? [])]), this.place);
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
    const { place } = this; // Reading folders takes a moment, and another one may be open then
    void droppedFiles(event.dataTransfer).then(
      (tree) => this.transfers.addTree(tree, place),
      () => this.error.set('This could not be read. Try the button “Upload folder”.')
    );
  }
}
