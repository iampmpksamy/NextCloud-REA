import { Component, type ElementRef, afterNextRender, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import type { FileItem, FileVersion, ItemDetails } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { placeOf } from '../../core/places';
import { ThumbComponent } from './thumb.component';
import { TagsComponent } from './tags.component';
import { formatBytes, formatFull, formatWhen } from '../../core/format';

/** Beside the list: what is known about one item, and its older versions. */
@Component({
  selector: 'app-details',
  standalone: true,
  imports: [DainasIconComponent, TagsComponent, ThumbComponent],
  template: `
    <aside class="surface-card" aria-label="Details" (keydown.escape)="closed.emit()">
      <div class="top">
        <h2 #heading tabindex="-1">{{ item().name }}</h2>
        <button type="button" class="icon-button" aria-label="Close details" (click)="closed.emit()"><dainas-icon name="close" [size]="18" /></button>
      </div>
      @if (item().kind === 'file' && withVersions()) {
        <div class="tabs" role="tablist" aria-label="About this file" (keydown.arrowright)="show('versions', true)" (keydown.arrowleft)="show('details', true)">
          <button type="button" role="tab" id="tab-details" aria-controls="details-panel" [attr.aria-selected]="tab() === 'details'" [tabindex]="tab() === 'details' ? 0 : -1" (click)="show('details')">Details</button>
          <button type="button" role="tab" id="tab-versions" aria-controls="details-panel" [attr.aria-selected]="tab() === 'versions'" [tabindex]="tab() === 'versions' ? 0 : -1" (click)="show('versions')">Versions</button>
        </div>
      }
      <div id="details-panel" [attr.role]="item().kind === 'file' && withVersions() ? 'tabpanel' : null" [attr.aria-labelledby]="item().kind === 'file' && withVersions() ? 'tab-' + tab() : null">
        @if (tab() === 'details') {
          @if (item().kind === 'file') { <app-thumb [item]="item()" /> }
          <dl class="kv-list">
            <div class="kv-item"><dt>Kind</dt><dd>{{ item().kind === 'folder' ? 'Folder' : (item().mimeType ?? 'File') }}</dd></div>
            @if (item().kind === 'file') {
              <div class="kv-item"><dt>Size</dt><dd>{{ bytes(item().size) }}</dd></div>
            }
            <div class="kv-item"><dt>Changed</dt><dd>{{ full(item().modifiedAt) }}@if (more()?.changedBy; as p) { <small>by {{ nameOf(p) === 'You' ? 'you' : nameOf(p) }}</small> }</dd></div>
            <div class="kv-item"><dt>Added</dt><dd>{{ full(item().createdAt) }}</dd></div>
            @if (more(); as m) {
              @if (m.contents; as c) {
                <div class="kv-item"><dt>Contents</dt><dd>{{ c.files === 1 ? '1 file' : c.files + ' files' }}{{ c.folders ? ', ' + (c.folders === 1 ? '1 folder' : c.folders + ' folders') : '' }}, {{ bytes(c.bytes) }}</dd></div>
              }
              @if (m.owner || m.space) { <div class="kv-item"><dt>{{ m.space ? 'Owner' : 'Shared by' }}</dt><dd>{{ m.owner ? nameOf(m.owner) : 'Workspace ' + m.space?.name }}</dd></div> }
              @if (access(); as text) { <div class="kv-item"><dt>Access</dt><dd>{{ text }}</dd></div> }
              <div class="kv-item"><dt>Place</dt><dd>{{ place(m) }}</dd></div>
            } @else if (unknown()) {
              <div class="kv-item"><dt>Owner, place</dt><dd>This could not be loaded.</dd></div>
            }
            @if (item().tags; as tags) {
              <div class="kv-item"><dt>Tags</dt><dd>
                @if (tags.length) { <app-tags [tags]="tags" /> }
                <button type="button" class="btn btn-secondary btn-sm edit" (click)="tagging.emit()">{{ tags.length ? 'Change tags' : 'Add tags' }}</button>
              </dd></div>
            }
            @if (item().sha256; as sum) {
              <div class="kv-item"><dt>Checksum (SHA-256)</dt><dd class="mono sum">{{ sum }}</dd></div>
            }
          </dl>
        } @else {
          <ul aria-label="Versions">
            @for (v of versions(); track v.id) {
              <li>
                <div>
                  <a [href]="state.client.versionUrl(item().id, v.id)" [attr.download]="item().name" [attr.aria-label]="when(v.createdAt) + ', download the version of ' + full(v.createdAt)">{{ when(v.createdAt) }}</a>
                  <small>{{ v.author ? (v.author.id === state.user()?.id ? 'You' : v.author.displayName) : 'Somebody who was removed' }}, {{ bytes(v.size) }}</small>
                  @if (v.keptUntil) { <small>Kept until {{ day(v.keptUntil) }}</small> }
                </div>
                @if (v.current) {
                  <span class="current">Current</span>
                } @else {
                  <button type="button" class="btn btn-secondary btn-sm" [disabled]="busy()" [attr.aria-label]="'Restore the version of ' + full(v.createdAt)" (click)="restore(v)">Restore</button>
                }
              </li>
            }
          </ul>
          @if (loading()) { <p class="page-subtitle">Loading…</p> }
          <p class="page-subtitle">Restoring keeps the current file as a version. Older versions stay for 90 days after they were replaced, and count towards the storage used.</p>
        }
      </div>
      <div aria-live="polite">
        @if (error()) { <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div> }
        @else if (notice()) { <div class="alert-banner" data-tone="success"><span>{{ notice() }}</span></div> }
      </div>
    </aside>
  `,
  styles: [`
    aside { display: flex; flex-direction: column; gap: 0.9rem; }
    .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 0.5rem; }
    h2 { margin: 0; font-size: 1.05rem; overflow-wrap: anywhere; }
    .tabs { display: flex; border-bottom: 1px solid var(--dainas-border-subtle); }
    .tabs button { min-height: 44px; padding: 0 0.8rem; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--dainas-text-secondary); font: inherit; font-weight: 600; cursor: pointer; }
    .tabs button[aria-selected='true'] { color: var(--dainas-accent-text, var(--dainas-accent)); border-bottom-color: var(--dainas-accent); }
    ul { list-style: none; margin: 0; padding: 0; }
    li { display: flex; justify-content: space-between; align-items: center; gap: 0.8rem; padding: 0.7rem 0; border-bottom: 1px solid var(--dainas-border-subtle); }
    li small { display: block; color: var(--dainas-text-secondary); }
    .current { color: var(--dainas-text-secondary); }
    .edit { margin-top: 0.4rem; }
    dd small { display: block; color: var(--dainas-text-secondary); }
    app-thumb { margin: 0.8rem 0; max-height: 200px; }
    .sum { overflow-wrap: anywhere; font-size: 0.8rem; }
  `]
})
export class DetailsComponent {
  readonly state = inject(CloudStateService);
  readonly item = input.required<FileItem>();
  /** Not for a shared item: what it said before is not part of the share. */
  readonly withVersions = input(true);
  /** Who can open it, as the list says it. */
  readonly access = input<string | null>(null);
  /** The page that is shown first. */
  readonly first = input<'details' | 'versions'>('details');
  readonly closed = output<void>();
  readonly changed = output<void>();
  readonly tagging = output<void>();
  private readonly heading = viewChild.required<ElementRef<HTMLElement>>('heading');

  readonly tab = signal<'details' | 'versions'>('details');
  readonly versions = signal<FileVersion[]>([]);
  readonly loading = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly bytes = formatBytes;
  readonly full = formatFull;
  readonly when = formatWhen;
  readonly day = (iso: string) => formatWhen(iso).replace(/^Today .*/, 'today');
  readonly more = signal<ItemDetails | null>(null);
  readonly unknown = signal(false);
  private shown = '';

  nameOf(p: { id: string; displayName: string }): string {
    return p.id === this.state.user()?.id ? 'You' : p.displayName;
  }

  place(m: ItemDetails): string {
    return placeOf({ ...m, by: m.owner?.displayName ?? null });
  }

  private asked = '';
  private async ask(what: string): Promise<void> {
    this.asked = what;
    const more = await this.state.client.getDetails(this.item().id).catch(() => null);
    if (what !== this.asked) return; // Something else is shown by now
    this.more.set(more);
    this.unknown.set(!more);
  }

  constructor() {
    afterNextRender(() => this.heading().nativeElement.focus());
    effect(() => {
      const { id, versionId, kind } = this.item();
      untracked(() => {
        if (id !== this.shown) {
          this.shown = id;
          this.notice.set(null);
          this.error.set(null);
          this.versions.set([]);
          this.more.set(null);
          this.unknown.set(false);
          if (kind === 'folder' || !this.withVersions()) this.tab.set('details');
          else if (this.first() === 'versions') this.tab.set('versions');
        }
        // Not for every new list: counting a large folder takes a moment
        const now = JSON.stringify([id, versionId, this.item().name, this.item().parentId]);
        if (now !== this.asked) void this.ask(now);
        if (versionId && this.tab() === 'versions') void this.load();
      });
    });
  }

  show(tab: 'details' | 'versions', focus = false): void {
    this.tab.set(tab);
    if (tab === 'versions') void this.load();
    if (focus) document.getElementById(`tab-${tab}`)?.focus();
  }

  private async load(): Promise<void> {
    const { id } = this.item();
    this.loading.set(true);
    try {
      const versions = await this.state.client.listVersions(id);
      if (id === this.item().id) this.versions.set(versions);
    } catch (err) {
      if (id === this.item().id) this.error.set(this.state.errorText(err));
    } finally {
      this.loading.set(false);
    }
  }

  async restore(v: FileVersion): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      await this.state.client.restoreVersion(this.item().id, v.id);
      this.notice.set(`The version of ${formatFull(v.createdAt)} is current again.`);
      this.changed.emit(); // The list is read again, and gives this panel the new state
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
      this.heading().nativeElement.focus(); // The button that was pressed is gone or moved
    }
  }
}
