import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import type { Share } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { viewOf } from '../../core/kinds';
import { OfficeService } from '../../core/office.service';
import { TransfersService } from '../../core/transfers.service';
import { AskComponent } from './ask.component';
import { ShareDialogComponent, stopping } from './share-dialog.component';
import { type Viewable, ViewerComponent } from './viewer.component';

type View = 'with-me' | 'by-me' | 'links';
const VIEWS: Array<{ id: View; label: string; empty: string }> = [
  { id: 'with-me', label: 'With me', empty: 'Nobody has shared anything with you.' },
  { id: 'by-me', label: 'By me', empty: 'You have shared nothing with people or workspaces.' },
  { id: 'links', label: 'Links', empty: 'You have no public links.' }
];

@Component({
  selector: 'app-shared',
  standalone: true,
  imports: [RouterLink, DainasIconComponent, AskComponent, ShareDialogComponent, ViewerComponent],
  template: `
    <div class="page-stack">
      <h1>Shared</h1>
      <nav class="views" aria-label="Which shares">
        @for (v of views; track v.id) {
          <a routerLink="/shared" [queryParams]="{ view: v.id }" [attr.aria-current]="view() === v.id ? 'page' : null" (click)="view() === v.id && load(v.id)">{{ v.label }}</a>
        }
      </nav>
      <div aria-live="polite">
        @if (error()) { <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div> }
        @else if (notice()) { <div class="alert-banner" data-tone="success"><span>{{ notice() }}</span></div> }
      </div>
      <ul class="surface-card rows" aria-label="Shared items">
        @for (s of items(); track s.id) {
          <li [id]="'share-' + s.id" [class.meant]="meant() === s.id" tabindex="-1">
            <dainas-icon [name]="s.item.kind === 'folder' ? 'folder' : 'file'" />
            <div class="text">
              @if (s.item.kind === 'folder') {
                <a [routerLink]="view() === 'with-me' ? ['/shared', s.item.id] : ['/files', s.item.id]"><strong>{{ s.item.name }}</strong></a>
              } @else if (viewOf(s.item)) {
                <button type="button" class="as-link" (click)="viewing.set(s.item)"><strong>{{ s.item.name }}</strong></button>
              } @else if (office.opens(s.item.name)) {
                <a [routerLink]="['/office', s.item.id]"><strong>{{ s.item.name }}</strong></a>
              } @else {
                <a [href]="state.client.downloadUrl(s.item.id)" [attr.download]="s.item.name"><strong>{{ s.item.name }}</strong></a>
              }
              <small>{{ about(s) }}</small>
            </div>
            @if (s.item.kind === 'file') {
              <a class="btn btn-secondary btn-sm" [href]="state.client.downloadUrl(s.item.id)" [attr.download]="s.item.name" [attr.aria-label]="'Download ' + s.item.name">Download</a>
            }
            @if (view() === 'with-me') {
              @if (s.item.kind === 'file' && s.rights === 'edit') {
                <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Upload a new version of ' + s.item.name" (click)="picker.click()">New version</button>
                <input #picker type="file" hidden [attr.aria-label]="'Choose the new version of ' + s.item.name" (change)="replace(s, picker)" />
              }
              @if (s.kind === 'person') {
                <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Leave ' + s.item.name" (click)="asking.set(s)">Leave</button>
              }
            } @else {
              <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Change how ' + s.item.name + ' is shared'" (click)="sharing.set(s.item)">Change</button>
              <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Stop sharing ' + s.item.name + (s.to ? ' with ' + s.to.name : ' by link')" (click)="asking.set(s)">Stop</button>
            }
          </li>
        } @empty {
          <li class="none">{{ loading() ? 'Loading…' : failed() ? 'This could not be loaded.' : current().empty }}</li>
        }
      </ul>
    </div>
    @if (viewing(); as file) {
      <app-viewer [files]="[file]" [current]="file.id" [address]="contentOf" [pdfAddress]="pdfOf" (closed)="viewing.set(null)" />
    }
    @if (asking(); as s) {
      @if (view() === 'with-me') {
        <app-ask [heading]="'Leave “' + s.item.name + '”?'" text="You lose access at once. Only the person who shared it can give it back." action="Leave" [work]="ending" (closed)="asking.set(null)" />
      } @else {
        <app-ask heading="Stop sharing?" [text]="stopping(s, s.item.name)" action="Stop sharing" [work]="ending" (closed)="asking.set(null)" />
      }
    }
    @if (sharing(); as item) {
      <app-share-dialog [item]="item" (closed)="sharing.set(null)" (changed)="load(view())" />
    }
  `,
  styles: [`
    .views { display: flex; gap: 0.3rem; border-bottom: 1px solid var(--dainas-border-subtle); }
    .views a { min-height: 44px; display: inline-flex; align-items: center; padding: 0 0.9rem; color: var(--dainas-text-secondary); text-decoration: none; font-weight: 600; border-bottom: 2px solid transparent; }
    .views a[aria-current] { color: var(--dainas-accent-text, var(--dainas-accent)); border-bottom-color: var(--dainas-accent); }
    .as-link { border: 0; background: none; padding: 0; font: inherit; color: inherit; text-align: left; text-decoration: underline; cursor: pointer; overflow-wrap: anywhere; }
    .rows li { flex-wrap: wrap; }
    .rows li:focus { outline: none; }
    .rows li.meant { box-shadow: inset 4px 0 0 var(--dainas-accent); background: var(--dainas-accent-tint); padding-inline: 0.75rem; }
    .rows .text { flex: 1 1 12rem; min-width: 0; overflow-wrap: anywhere; }
    .rows dainas-icon { color: var(--dainas-accent); }
  `]
})
export class SharedComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly transfers = inject(TransfersService);
  private readonly params = toSignal(inject(ActivatedRoute).queryParamMap);
  private readonly wanted = computed(() => this.params()?.get('view'));
  /** The share that a notification is about. */
  readonly meant = computed(() => this.params()?.get('item') ?? null);
  readonly views = VIEWS;
  readonly current = computed(() => VIEWS.find((v) => v.id === this.wanted()) ?? VIEWS[0]!);
  readonly view = computed(() => this.current().id);
  readonly items = signal<Share[]>([]);
  readonly loading = signal(false);
  readonly failed = signal(false);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly viewing = signal<Viewable | null>(null);
  readonly viewOf = viewOf;
  readonly office = inject(OfficeService);
  readonly contentOf = (id: string) => this.state.client.downloadUrl(id);
  readonly pdfOf = (id: string) => this.state.client.pdfUrl(id);
  /** Whose end has to be confirmed. */
  readonly asking = signal<Share | null>(null);
  readonly stopping = stopping;
  readonly sharing = signal<{ id: string; name: string } | null>(null);

  constructor() {
    effect(() => {
      const meant = this.meant();
      const view = this.view(); // Also with the back button of the browser
      untracked(() => {
        this.notice.set(null);
        void this.load(view).then(() => {
          this.whyNot();
          if (meant && meant === this.meant()) this.point(meant);
        });
      });
    });
  }

  /** Somebody came from a menu for one file, which has no such page if only that file was shared. */
  private whyNot(): void {
    const show = this.params()?.get('show');
    if (show === 'share') this.notice.set('What others have shared with you can only be shared by them.');
    if (show === 'versions') this.notice.set('Older versions are not shown for a single file that somebody shared with you.');
  }

  private point(id: string): void {
    if (!this.items().some((s) => s.id === id)) {
      if (!this.failed()) this.error.set('This is not shared with you any more.');
      return;
    }
    setTimeout(() => document.getElementById(`share-${id}`)?.focus()); // Scrolls to it as well
  }

  about(s: Share): string {
    const parts = [s.item.kind === 'file' ? formatBytes(s.item.size) : 'Folder'];
    if (this.view() === 'with-me') parts.push(`from ${s.by.displayName}`, ...(s.kind === 'space' ? [`through ${s.to!.name}`] : []));
    else if (s.to) parts.push(`with ${s.to.name}`);
    else parts.push(s.hasPassword ? 'with a password' : 'without a password');
    if (s.kind !== 'link') parts.push(s.rights === 'edit' ? 'can edit' : 'can view');
    parts.push(s.expiresAt ? `until ${formatWhen(s.expiresAt)}` : 'no end date');
    return parts.join(' · ');
  }

  private request = 0;
  private shown: View | null = null;
  async load(view: View): Promise<void> {
    const request = (this.request += 1);
    // Rows of another view have other buttons
    if (view !== this.shown) this.items.set([]);
    this.shown = view;
    this.loading.set(true);
    try {
      const items = await this.state.client.listShares(view);
      if (request !== this.request) return;
      this.items.set(items);
      this.failed.set(false);
      this.error.set(null);
    } catch (err) {
      if (request !== this.request) return;
      this.failed.set(true);
      this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }

  readonly ending = async (): Promise<string | null> => {
    const s = this.asking()!;
    try {
      await this.state.client.endShare(s.id);
      await this.load(this.view());
      this.notice.set(this.view() === 'with-me' ? `“${s.item.name}” is no longer in your list.` : s.to ? `“${s.item.name}” is no longer shared with ${s.to.name}.` : `The link to “${s.item.name}” no longer works.`);
      return null;
    } catch (err) {
      return this.state.errorText(err);
    }
  };

  replace(s: Share, picker: HTMLInputElement): void {
    const files = [...(picker.files ?? [])];
    picker.value = '';
    if (files.length) this.transfers.add(files, { spaceId: null, folderId: null, file: { id: s.item.id, versionId: s.item.versionId! } }, () => void this.load(this.view()));
  }
}
