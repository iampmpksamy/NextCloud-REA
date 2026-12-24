import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { SearchHit, SearchType } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatWhen } from '../../core/format';
import { iconOf, viewOf } from '../../core/kinds';

const TYPES: Array<{ id: SearchType; label: string }> = [
  { id: 'folder', label: 'Folders' },
  { id: 'document', label: 'Documents' },
  { id: 'image', label: 'Pictures' },
  { id: 'video', label: 'Videos' },
  { id: 'audio', label: 'Music and sound' },
  { id: 'archive', label: 'Archives' }
];
const DAYS = [
  { id: '7', label: 'Last 7 days' },
  { id: '30', label: 'Last 30 days' },
  { id: '90', label: 'Last 3 months' },
  { id: '365', label: 'Last year' }
];

/** Words and filters stand in the address, so that results can be bookmarked. */
@Component({
  selector: 'app-search',
  standalone: true,
  imports: [RouterLink, DainasIconComponent],
  template: `
    <div class="page-stack">
      <div>
        <h1>{{ q() ? 'Results for “' + q() + '”' : 'Search' }}</h1>
        <p class="page-subtitle" role="status">{{ summary() }}</p>
      </div>
      <div class="filters">
        <div class="form-field">
          <label for="search-type">Type</label>
          <select id="search-type" class="form-input" (change)="filter('type', $event)">
            <option value="">Any type</option>
            @for (t of types; track t.id) { <option [value]="t.id" [selected]="t.id === type()">{{ t.label }}</option> }
          </select>
        </div>
        <div class="form-field">
          <label for="search-days">Changed</label>
          <select id="search-days" class="form-input" (change)="filter('days', $event)">
            <option value="">Any time</option>
            @for (d of periods; track d.id) { <option [value]="d.id" [selected]="d.id === days()">{{ d.label }}</option> }
          </select>
        </div>
        <div class="form-field">
          <label for="search-where">Where</label>
          <select id="search-where" class="form-input" (change)="filter('where', $event)">
            <option value="">Everywhere</option>
            <option value="mine" [selected]="where() === 'mine'">My files</option>
            <option value="shared" [selected]="where() === 'shared'">Shared with me</option>
            @for (s of workspaces(); track s.id) { <option [value]="s.id" [selected]="s.id === where()">{{ s.name }}</option> }
          </select>
        </div>
        @if (type() || days() || where()) {
          <a class="btn btn-secondary" routerLink="/search" [queryParams]="{ q: q() }">Clear filters</a>
        }
      </div>
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
      @if (hits().length) {
        <ul class="surface-card rows" aria-label="Results">
          @for (h of hits(); track h.id) {
            <li>
              <dainas-icon [name]="iconOf(h)" />
              <div class="text">
                @if (h.kind === 'folder') {
                  <a [routerLink]="folderLink(h, h.id)"><strong>{{ h.name }}</strong></a>
                } @else if (viewOf(h) && hasFolder(h)) {
                  <a [routerLink]="folderLink(h, h.parentId)" [queryParams]="{ open: h.id }"><strong>{{ h.name }}</strong></a>
                } @else {
                  <a [href]="state.client.downloadUrl(h.id)" [attr.download]="h.name"><strong>{{ h.name }}</strong></a>
                }
                <small>
                  @if (hasFolder(h)) { <a [routerLink]="folderLink(h, h.parentId)" [attr.aria-label]="'Folder of ' + h.name + ': ' + place(h)">{{ place(h) }}</a> } @else { {{ place(h) }} }
                </small>
              </div>
              <span class="date">{{ when(h.modifiedAt) }}</span>
            </li>
          }
        </ul>
        @if (hasMore()) { <div><button type="button" class="btn btn-secondary" [disabled]="loading()" (click)="load(true)">Show more</button></div> }
      }
    </div>
  `,
  styles: [`
    .filters { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 0.75rem; }
    .filters .form-field { flex: 0 1 180px; }
    .date { color: var(--dainas-text-secondary); white-space: nowrap; }
    .text a { color: var(--dainas-text-primary); }
    small a { color: inherit; }
    .rows dainas-icon { color: var(--dainas-accent); }
    @media (max-width: 639px) { .filters .form-field { flex: 1 1 40%; } }
  `]
})
export class SearchComponent {
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly q = input('', { transform: (v: string | undefined) => (v ?? '').trim() });
  readonly type = input<string>();
  readonly days = input<string>();
  readonly where = input<string>();

  readonly types = TYPES;
  readonly periods = DAYS;
  readonly workspaces = computed(() => this.state.spaces().filter((s) => s.kind !== 'personal'));
  readonly hits = signal<SearchHit[]>([]);
  readonly hasMore = signal(false);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly iconOf = iconOf;
  readonly viewOf = viewOf;
  readonly when = formatWhen;
  private request = 0;

  readonly summary = computed(() => {
    if (!this.q()) return 'Type part of a name in the field above.';
    if (this.loading() && !this.hits().length) return 'Searching…';
    const n = this.hits().length;
    if (!n) return this.error() ? '' : 'Nothing was found. The names of your files, workspaces and shared folders were searched, not what is written in them.';
    return this.hasMore() ? `The ${n} that were changed last` : n === 1 ? 'One item you can open' : `${n} items you can open`;
  });

  constructor() {
    effect(() => {
      this.q();
      this.type();
      this.days();
      this.where();
      untracked(() => void this.load(false));
    });
  }

  /** What was shared as a single file has no folder that could be opened. */
  hasFolder(h: SearchHit): boolean {
    return h.space !== null || h.parentId !== null;
  }

  folderLink(h: SearchHit, folder: string | null): string[] {
    const top = h.space ? this.state.linkTo(h.space.kind === 'personal' ? null : h.space.id) : '/shared';
    return folder ? [top, folder] : [top];
  }

  place(h: SearchHit): string {
    const top = h.space ? (h.space.kind === 'personal' ? 'My files' : h.space.name) : `Shared by ${h.by}`;
    return [top, ...h.folders.map((f) => f.name)].join(' / ');
  }

  filter(name: 'type' | 'days' | 'where', event: Event): void {
    void this.router.navigate(['/search'], { queryParams: { [name]: (event.target as HTMLSelectElement).value || null }, queryParamsHandling: 'merge' });
  }

  async load(more: boolean): Promise<void> {
    const request = (this.request += 1);
    if (!more) this.hits.set([]);
    this.hasMore.set(false);
    this.error.set(null);
    if (!this.q()) return;
    this.loading.set(true);
    try {
      const [type, days, where] = [this.type(), this.days(), this.where()];
      const found = await this.state.client.search({ q: this.q(), ...(type ? { type: type as SearchType } : {}), ...(days ? { days: Number(days) } : {}), ...(where ? { where } : {}), offset: this.hits().length });
      if (request !== this.request) return;
      // Something changed meanwhile can come a second time
      this.hits.update((now) => [...now, ...found.items.filter((i) => !now.some((x) => x.id === i.id))]);
      this.hasMore.set(found.hasMore);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }
}
