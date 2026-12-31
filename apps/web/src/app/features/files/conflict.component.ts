import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { DecideVersions, FileItem, TwoVersions } from '@dainas/shared-types';
import { CloudApiError } from '@dainas/cloud-sdk';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { iconOf, viewOf } from '../../core/kinds';
import { folderLink } from '../../core/places';
import { ViewerComponent } from './viewer.component';

/** One file was changed in two places at once. Nothing is chosen beforehand, and nothing is ever lost. */
@Component({
  selector: 'app-conflict',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, ViewerComponent],
  template: `
    <div class="page-stack">
      @if (done(); as files) {
        <div class="page-header">
          <div>
            <h1>{{ files.length > 1 ? 'Both versions are kept' : 'Your choice is saved' }}</h1>
            <p class="page-subtitle">{{ two()!.name }}</p>
          </div>
        </div>
        <div class="alert-banner" data-tone="success" role="status"><span>Done. {{ files.length > 1 ? 'Nothing was overwritten.' : two()!.original.by ? 'The other version is now an older version of this file. ' + two()!.original.by + ' can bring it back for 90 days.' : 'The other version is now an older version of this file, and is kept there for 90 days.' }}</span></div>
        <ul class="surface-card" aria-label="Files kept">
          @for (f of files; track f.id) {
            <li><dainas-icon [name]="iconOf(f)" [size]="20" /><span class="text">{{ f.name }}<small>{{ bytes(f.size) }}, {{ when(f.modifiedAt) }}</small></span></li>
          }
        </ul>
        <div class="buttons"><a class="btn btn-primary" [routerLink]="back()">Back to the folder</a> <a class="btn btn-secondary" routerLink="/files/conflicts">Other files with two versions</a></div>
      } @else {
        <div class="page-header">
          <div>
            <h1>Choose a version</h1>
            @if (two(); as t) { <p class="page-subtitle">{{ t.name }} was changed in two places at once. Both versions are safe.</p> }
          </div>
        </div>
        @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
        @if (two(); as t) {
          <div class="card-grid">
            @for (v of sides(); track v.item.id) {
              <section class="surface-card" [attr.aria-labelledby]="'side-' + $index">
                <h2 [id]="'side-' + $index"><dainas-icon [name]="iconOf(v.item)" [size]="20" /> {{ v.title }}</h2>
                <dl>
                  <dt>Changed by</dt><dd>{{ v.item.author ?? 'Unknown' }}</dd>
                  <dt>When</dt><dd>{{ when(v.item.modifiedAt) }}</dd>
                  <dt>Size</dt><dd>{{ bytes(v.item.size) }}</dd>
                </dl>
                @if (viewOf(v.item)) {
                  <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Open this version: ' + v.title" (click)="viewing.set(v.item.id)">Open this version</button>
                } @else {
                  <a class="btn btn-secondary btn-sm" [href]="address(v.item.id)" [attr.download]="v.item.name" [attr.aria-label]="'Download this version: ' + v.title">Download this version</a>
                }
              </section>
            }
          </div>
          @if (t.copy.sha256 === t.original.sha256) { <p class="page-subtitle">The content of both is exactly the same.</p> }
          <form (ngSubmit)="apply()">
            <fieldset class="surface-card">
              <legend>What should happen?</legend>
              <label class="check"><input type="radio" name="keep" value="copy" [(ngModel)]="keep" /> Keep the version from {{ t.device }}. The other one stays as an older version.</label>
              <label class="check"><input type="radio" name="keep" value="original" [(ngModel)]="keep" /> Keep the version from the server. The other one stays as an older version.</label>
              <label class="check"><input type="radio" name="keep" value="both" [(ngModel)]="keep" /> Keep both. The version from {{ t.device }} stays a file of its own, called “conflicted copy”.</label>
            </fieldset>
            <div class="buttons">
              <button type="submit" class="btn btn-primary" [disabled]="!keep() || busy()">Apply</button>
              <a class="btn btn-secondary" [routerLink]="back()">Decide later</a>
              <span class="page-subtitle">{{ keep() ? 'If either version changes first, you will compare again.' : 'Choose one option to continue.' }}</span>
            </div>
          </form>
        } @else if (error()) {
          <div class="buttons"><button type="button" class="btn btn-primary" (click)="again()">Try again</button> <a class="btn btn-secondary" routerLink="/files/conflicts">Other files with two versions</a></div>
        } @else { <p role="status">Loading…</p> }
      }
    </div>
    @if (viewing(); as id) {
      <app-viewer [files]="[two()!.copy, two()!.original]" [current]="id" [address]="address" [pdfAddress]="pdf" (moved)="viewing.set($event)" (closed)="viewing.set(null)" />
    }
  `,
  styles: [`
    h2 { display: flex; align-items: center; gap: 0.5rem; margin: 0; font-size: 1rem; overflow-wrap: anywhere; }
    h2 dainas-icon, li dainas-icon { color: var(--dainas-accent); }
    dl { display: grid; grid-template-columns: 7rem 1fr; gap: 0.35rem; margin: 0.9rem 0; }
    dt { color: var(--dainas-text-secondary); }
    dd { margin: 0; overflow-wrap: anywhere; }
    form { display: flex; flex-direction: column; gap: 1rem; }
    fieldset { min-width: 0; margin: 0; }
    legend { float: left; width: 100%; margin-bottom: 0.5rem; font-weight: 600; }
    legend + * { clear: both; }
    .check { overflow-wrap: anywhere; }
    .check input { flex: none; }
    .buttons { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; }
    ul { list-style: none; margin: 0; }
    li { display: flex; align-items: center; gap: 0.7rem; padding: 0.5rem 0; }
    .text { min-width: 0; overflow-wrap: anywhere; }
    small { display: block; color: var(--dainas-text-secondary); }
  `]
})
export class ConflictComponent {
  private readonly state = inject(CloudStateService);
  /** From the address: the second version. */
  readonly id = input.required<string>();
  readonly two = signal<TwoVersions | null>(null);
  readonly keep = signal<DecideVersions['keep'] | null>(null);
  readonly viewing = signal<string | null>(null);
  readonly done = signal<FileItem[] | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly sides = computed(() => {
    const t = this.two();
    return t ? [{ title: `From ${t.device}`, item: t.copy }, { title: 'On the server', item: t.original }] : [];
  });
  readonly back = computed(() => {
    const t = this.two();
    return t ? folderLink(t.original, t.original.parentId) : ['/files'];
  });
  readonly address = (id: string) => this.state.client.downloadUrl(id);
  readonly pdf = (id: string) => this.state.client.pdfUrl(id);
  readonly bytes = formatBytes;
  readonly when = formatWhen;
  readonly iconOf = iconOf;
  readonly viewOf = viewOf;

  constructor() {
    effect(() => {
      this.id();
      untracked(() => {
        this.done.set(null);
        this.error.set(null);
        void this.load();
      });
    });
  }

  again(): void {
    this.error.set(null);
    void this.load();
  }

  private async load(): Promise<void> {
    const id = this.id();
    this.two.set(null);
    this.keep.set(null);
    this.viewing.set(null);
    try {
      const two = await this.state.client.getConflict(id);
      if (id === this.id()) this.two.set(two);
    } catch (err) {
      if (id === this.id()) this.error.set(this.state.errorText(err));
    }
  }

  async apply(): Promise<void> {
    const [t, keep] = [this.two(), this.keep()];
    if (!t || !keep || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const files = await this.state.client.decideVersions(t.id, { keep, seen: { copy: t.copy.versionId!, original: t.original.versionId! } });
      if (t.id === this.id()) this.done.set(files);
    } catch (err) {
      this.error.set(this.state.errorText(err));
      // Shown again as they are now, with nothing chosen
      if (err instanceof CloudApiError && (err.statusCode === 404 || err.code === 'ITEM_CHANGED')) await this.load();
    } finally {
      this.busy.set(false);
    }
  }
}
