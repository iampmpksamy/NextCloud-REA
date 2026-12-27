import { Component, computed, inject, input, signal, effect, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { PublicLink, PublicListing } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { viewOf } from '../../core/kinds';
import { ViewerComponent } from '../files/viewer.component';

/** For people without an account: the shared item, and nothing of the rest of the server. */
@Component({
  selector: 'app-public-link',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, ViewerComponent],
  template: `
    <div class="start wide">
      @if (gone()) {
        <h1>This link does not work</h1>
        <p class="page-subtitle">{{ gone() }}</p>
      } @else if (link(); as l) {
        @if (l.locked) {
          <h1>This link has a password</h1>
          <form class="surface-card stack" (ngSubmit)="unlock()">
            <div class="form-field">
              <label for="link-password">Password</label>
              <input id="link-password" name="password" type="password" class="form-input" autocomplete="off" required [(ngModel)]="password" />
            </div>
            <button type="submit" class="btn btn-primary" [disabled]="busy() || !password">Open</button>
          </form>
        } @else {
          <section class="surface-card stack">
            <div class="head">
              <dainas-icon [name]="l.item.kind === 'folder' ? 'folder' : 'file'" [size]="32" />
              <div>
                <h1>{{ l.item.name }}</h1>
                <p class="page-subtitle">{{ l.item.kind === 'file' ? bytes(l.item.size) + ', shared' : 'Shared' }} by {{ l.by }}</p>
              </div>
            </div>
            @if (l.item.kind === 'file') {
              <div class="buttons">
                @if (viewOf(l.item)) { <button type="button" class="btn btn-secondary" (click)="viewing.set(l.item.id)">View</button> }
                <a class="btn btn-primary" [href]="address(l.item.id)" [attr.download]="l.item.name"><dainas-icon name="download" [size]="18" /> Download</a></div>
            } @else if (listing(); as f) {
              @if (f.items.length) {
                <div><a class="btn btn-primary" [href]="archive(f.path.at(-1)!.id)" [attr.download]="f.path.at(-1)!.name + '.zip'"><dainas-icon name="download" [size]="18" /> Download this folder</a></div>
              }
              @if (f.path.length > 1) {
                <nav class="crumbs" aria-label="Folder path">
                  @for (p of f.path; track p.id; let last = $last) {
                    @if (!$first) { <dainas-icon name="chevr" [size]="16" /> }
                    @if (last) { <strong>{{ p.name }}</strong> } @else { <button type="button" class="as-link" (click)="open(p.id)">{{ p.name }}</button> }
                  }
                </nav>
              }
              <ul class="rows" aria-label="Files">
                @for (i of f.items; track i.id) {
                  <li>
                    <dainas-icon [name]="i.kind === 'folder' ? 'folder' : 'file'" />
                    <div class="text">
                      @if (i.kind === 'folder') {
                        <button type="button" class="as-link" (click)="open(i.id)">{{ i.name }}</button>
                      } @else {
                        @if (viewOf(i)) { <button type="button" class="as-link" (click)="viewing.set(i.id)">{{ i.name }}</button> }
                        @else { <a [href]="address(i.id)" [attr.download]="i.name">{{ i.name }}</a> }
                        <small>{{ bytes(i.size) }}</small>
                      }
                    </div>
                    @if (i.kind === 'file') {
                      <a class="icon-button" [href]="address(i.id)" [attr.download]="i.name" [attr.aria-label]="'Download ' + i.name" title="Download"><dainas-icon name="download" [size]="18" /></a>
                    }
                  </li>
                } @empty {
                  <li class="none">This folder is empty.</li>
                }
              </ul>
            }
            @if (l.expiresAt) { <p class="page-subtitle">This link stops working on {{ day(l.expiresAt) }}.</p> }
          </section>
        }
      } @else {
        <p class="page-subtitle" role="status">Loading…</p>
      }
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
    </div>
    @if (viewing(); as id) {
      <app-viewer [files]="files()" [current]="id" [address]="address" [pdfAddress]="pdf" (moved)="viewing.set($event)" (closed)="viewing.set(null)" />
    }
  `,
  styles: [`
    .wide { max-width: 560px; }
    .stack { display: flex; flex-direction: column; gap: 1rem; }
    .head { display: flex; gap: 0.9rem; align-items: center; }
    .head dainas-icon, .rows dainas-icon { color: var(--dainas-accent); }
    h1 { margin: 0; font-size: 1.25rem; overflow-wrap: anywhere; }
    p { margin: 0; }
    .buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    .crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 0.35rem; }
    .as-link { border: 0; background: none; padding: 0; min-height: 28px; font: inherit; color: var(--dainas-accent-text, var(--dainas-accent)); text-decoration: underline; cursor: pointer; text-align: left; overflow-wrap: anywhere; }
    .rows { list-style: none; margin: 0; padding: 0; }
    .rows .text { min-width: 0; overflow-wrap: anywhere; }
  `]
})
export class PublicLinkComponent {
  private readonly state = inject(CloudStateService);
  readonly token = input.required<string>();
  readonly link = signal<PublicLink | null>(null);
  readonly listing = signal<PublicListing | null>(null);
  readonly gone = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  password = '';
  readonly bytes = formatBytes;
  readonly day = formatWhen;
  readonly folderShown = computed(() => this.listing()?.path.at(-1)?.id ?? null);

  constructor() {
    effect(() => {
      this.token();
      untracked(() => void this.load());
    });
  }

  readonly viewOf = viewOf;
  readonly viewing = signal<string | null>(null);
  readonly files = computed(() => {
    const l = this.link();
    if (!l || l.locked) return [];
    return l.item.kind === 'file' ? [l.item] : (this.listing()?.items ?? []).filter((i) => i.kind === 'file');
  });
  readonly address = (id: string) => this.state.client.publicContentUrl(this.token(), id);
  readonly pdf = (id: string) => this.state.client.publicPdfUrl(this.token(), id);
  readonly archive = (id: string) => this.state.client.publicArchiveUrl(this.token(), id);

  private async load(): Promise<void> {
    try {
      const link = await this.state.client.getPublicLink(this.token());
      this.link.set(link);
      if (!link.locked && link.item.kind === 'folder') await this.open(link.item.id);
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode === 404) this.gone.set(this.state.errorText(err));
      else this.error.set(this.state.errorText(err));
    }
  }

  private request = 0;
  async open(folder: string): Promise<void> {
    const request = (this.request += 1);
    this.error.set(null);
    try {
      const listing = await this.state.client.listPublicFolder(this.token(), folder);
      if (request === this.request) this.listing.set(listing);
    } catch (err) {
      if (request !== this.request) return; // Another folder was opened meanwhile
      const { statusCode } = err as { statusCode?: number };
      // An hour has passed: the password again. Or the link has ended meanwhile.
      if (statusCode === 401) this.link.set({ locked: true });
      else if (statusCode === 404 && (folder === this.folderShown() || !this.listing())) this.gone.set(this.state.errorText(err));
      else this.error.set(this.state.errorText(err));
    }
  }

  async unlock(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.state.client.unlockPublicLink(this.token(), this.password);
      this.password = '';
      await this.load();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
