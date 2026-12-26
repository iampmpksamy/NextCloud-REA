import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { SearchHit, SearchType, Tag } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { HitsComponent } from './hits.component';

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
  imports: [RouterLink, HitsComponent],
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
        @if (tags().length) {
          <div class="form-field">
            <label for="search-tag">Tag</label>
            <select id="search-tag" class="form-input" (change)="filter('tag', $event)">
              <option value="">Any tag</option>
              @for (t of tags(); track t.id) { <option [value]="t.id" [selected]="t.id === tag()">{{ t.name }}{{ t.space.kind === 'personal' ? '' : ' (' + t.space.name + ')' }}</option> }
            </select>
          </div>
        }
        @if (type() || days() || where() || tag()) {
          <a class="btn btn-secondary" routerLink="/search" [queryParams]="{ q: q() }">Clear filters</a>
        }
      </div>
      @if (reading()) { <p class="page-subtitle">New files are still being read, so some may be missing.</p> }
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
      @if (hits().length) {
        <app-hits label="Results" [hits]="hits()" (starred)="mark($event)" (failed)="error.set($event)" />
        @if (hasMore()) { <div><button type="button" class="btn btn-secondary" [disabled]="loading()" (click)="load(true)">Show more</button></div> }
      }
    </div>
  `,
  styles: [`
    .filters { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 0.75rem; }
    .filters .form-field { flex: 0 1 180px; }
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
  readonly tag = input<string>();
  readonly tags = signal<Tag[]>([]);

  readonly types = TYPES;
  readonly periods = DAYS;
  readonly workspaces = computed(() => this.state.spaces().filter((s) => s.kind !== 'personal'));
  readonly hits = signal<SearchHit[]>([]);
  readonly hasMore = signal(false);
  readonly reading = signal(false);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  private request = 0;

  readonly summary = computed(() => {
    if (!this.q() && !this.tag()) return 'Type part of a name, or words from a text, in the field above.';
    if (this.loading() && !this.hits().length) return 'Searching…';
    const n = this.hits().length;
    if (!n) return this.error() ? '' : 'Nothing was found in the names, or in texts, PDF and Office files.';
    return this.hasMore() ? `The first ${n}` : n === 1 ? 'One item you can open' : `${n} items you can open`;
  });

  constructor() {
    this.state.client.listTags().then((all) => this.tags.set(all), () => undefined); // Without them, only this filter is missing
    effect(() => {
      this.q();
      this.type();
      this.days();
      this.where();
      this.tag();
      untracked(() => void this.load(false));
    });
  }

  mark({ id, on }: { id: string; on: boolean }): void {
    this.error.set(null);
    this.hits.update((all) => all.map((h) => (h.id === id ? { ...h, favourite: on } : h)));
  }

  filter(name: 'type' | 'days' | 'where' | 'tag', event: Event): void {
    void this.router.navigate(['/search'], { queryParams: { [name]: (event.target as HTMLSelectElement).value || null }, queryParamsHandling: 'merge' });
  }

  async load(more: boolean): Promise<void> {
    const request = (this.request += 1);
    if (!more) this.hits.set([]);
    this.hasMore.set(false);
    this.error.set(null);
    if (!this.q() && !this.tag()) return;
    this.loading.set(true);
    try {
      const [type, days, where, tag] = [this.type(), this.days(), this.where(), this.tag()];
      const found = await this.state.client.search({ q: this.q(), ...(type ? { type: type as SearchType } : {}), ...(days ? { days: Number(days) } : {}), ...(where ? { where } : {}), ...(tag ? { tag } : {}), offset: this.hits().length });
      if (request !== this.request) return;
      // Something changed meanwhile can come a second time
      this.hits.update((now) => [...now, ...found.items.filter((i) => !now.some((x) => x.id === i.id))]);
      this.hasMore.set(found.hasMore);
      this.reading.set(found.reading);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }
}
