import { Component, type OnInit, computed, inject, input, output, signal } from '@angular/core';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes } from '../../core/format';
import { folderLink } from '../../core/places';
import type { Place } from '../../core/transfers.service';
import { DialogComponent } from './dialog.component';

/** Chooses files, or the folder that something goes to. */
@Component({
  selector: 'app-pick-dialog',
  standalone: true,
  imports: [DainasIconComponent, DialogComponent],
  template: `
    <app-dialog [heading]="heading()" (closed)="closed.emit()">
      @if (at(); as t) {
        <p>{{ files() ? 'In' : 'To' }}: <strong>{{ where(t) }}</strong></p>
        <ul class="move-list" aria-label="Folder">
          @if (t.path.length) {
            <li><button type="button" (click)="browse(t.space!.id, t.path.at(-2)?.id ?? null)"><dainas-icon name="arrowl" [size]="18" /> Up</button></li>
          } @else if (state.spaces().length > 1) {
            <li><button type="button" (click)="at.set(null); choosing.set(true)"><dainas-icon name="arrowl" [size]="18" /> Other spaces</button></li>
          }
          @for (i of shown(); track i.id) {
            <li>
              @if (i.kind === 'folder') {
                <button type="button" (click)="browse(t.space!.id, i.id)"><dainas-icon name="folder" [size]="18" /> {{ i.name }}</button>
              } @else {
                <label><input type="checkbox" [checked]="has(i)" (change)="toggle(i)" /><span>{{ i.name }}</span><small>{{ size(i) }}</small></label>
              }
            </li>
          } @empty { <li class="none">{{ files() ? 'This folder is empty.' : 'No folders inside.' }}</li> }
        </ul>
      } @else if (choosing()) {
        <ul class="move-list" aria-label="Spaces">
          @for (s of state.spaces(); track s.id) {
            <li><button type="button" (click)="browse(s.id, null)"><dainas-icon [name]="s.kind === 'personal' ? 'user' : 'users'" [size]="18" /> {{ s.kind === 'personal' ? 'My files' : s.name }}</button></li>
          }
        </ul>
      } @else if (!error()) { <p>Loading…</p> }
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="browse(null, null)">Show my files</button></div> }
      <div class="dialog-actions">
        <button type="button" class="btn btn-secondary" (click)="closed.emit()">Cancel</button>
        @if (files()) {
          <button type="button" class="btn btn-primary" [disabled]="!picked().length" (click)="chosen.emit(picked())">{{ picked().length > 1 ? 'Attach ' + picked().length + ' files' : 'Attach' }}</button>
        } @else {
          <button type="button" class="btn btn-primary" [disabled]="!at()" (click)="take()">Save here</button>
        }
      </div>
    </app-dialog>
  `,
  styles: [`
    .move-list { list-style: none; margin: 0.5rem 0; padding: 0; max-height: 40vh; overflow-y: auto; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-sm); }
    .move-list button, .move-list label { display: flex; align-items: center; gap: 0.6rem; width: 100%; min-height: 44px; padding: 0 0.8rem; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .move-list button:hover, .move-list label:hover { background: var(--dainas-bg-hover); }
    .move-list label span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .move-list small { color: var(--dainas-text-secondary); white-space: nowrap; }
    .move-list input { width: 18px; height: 18px; accent-color: var(--dainas-accent); }
    .move-list .none { padding: 0.8rem; color: var(--dainas-text-secondary); }
  `]
})
export class PickDialogComponent implements OnInit {
  readonly state = inject(CloudStateService);
  readonly heading = input.required<string>();
  /** Files are chosen, and not a folder. */
  readonly files = input(false);
  readonly closed = output<void>();
  readonly chosen = output<FileItem[]>();
  readonly place = output<Place>();

  readonly at = signal<FolderListing | null>(null);
  readonly choosing = signal(false);
  readonly error = signal<string | null>(null);
  /** Also from other folders */
  readonly picked = signal<FileItem[]>([]);
  readonly shown = computed(() => (this.at()?.items ?? []).filter((i) => this.files() || i.kind === 'folder'));
  readonly size = (i: FileItem) => formatBytes(i.size);
  private request = 0;

  ngOnInit(): void {
    void this.browse(null, null);
  }

  where(t: FolderListing): string {
    return [t.space?.kind === 'personal' ? 'My files' : (t.space?.name ?? ''), ...t.path.map((p) => p.name)].join(' / ');
  }
  has(i: FileItem): boolean {
    return this.picked().some((p) => p.id === i.id);
  }
  toggle(i: FileItem): void {
    this.picked.update((all) => (all.some((p) => p.id === i.id) ? all.filter((p) => p.id !== i.id) : [...all, i]));
  }
  take(): void {
    const t = this.at()!;
    const folderId = t.path.at(-1)?.id ?? null;
    this.place.emit({ spaceId: t.space!.kind === 'personal' ? null : t.space!.id, folderId, link: folderLink(t, folderId).join('/') });
  }

  async browse(spaceId: string | null, id: string | null): Promise<void> {
    const request = (this.request += 1);
    this.at.set(null);
    this.choosing.set(false);
    this.error.set(null);
    try {
      const listing = await this.state.client.listFolder(id, spaceId);
      if (request === this.request) this.at.set(listing);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    }
  }
}
