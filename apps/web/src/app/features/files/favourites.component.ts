import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SearchHit, Tag } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { HitsComponent } from './hits.component';
import { ManageTagsComponent } from './manage-tags.component';

/** The tag stands in the address, so that it can be bookmarked. */
@Component({
  selector: 'app-favourites',
  standalone: true,
  imports: [RouterLink, HitsComponent, ManageTagsComponent],
  template: `
    <div class="page-stack">
      <h1>Favourites and tags</h1>
      <nav class="chips" aria-label="Favourites or a tag">
        <a routerLink="/favourites" [attr.aria-current]="tag() ? null : 'page'">All favourites</a>
        @for (t of tags(); track t.id) {
          <a routerLink="/favourites" [queryParams]="{ tag: t.id }" [attr.aria-current]="tag() === t.id ? 'page' : null">{{ t.name }}, {{ t.items }}@if (t.space.kind !== 'personal') {<small> {{ t.space.name }}</small>}</a>
        }
        <button type="button" class="btn btn-sm manage" (click)="managing.set(true)">Manage tags</button>
      </nav>
      <p class="page-subtitle">{{ about() }}</p>
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
      @if (hits(); as all) {
        @if (all.length) {
          <app-hits [label]="tag() ? 'Items with this tag' : 'Favourites'" [hits]="all" (starred)="mark($event)" (failed)="error.set($event)" />
          @if (hasMore()) { <div><button type="button" class="btn btn-secondary" [disabled]="loading()" (click)="load(true)">Show more</button></div> }
        } @else if (!error()) {
          <p class="surface-card" role="status">{{ tag() ? 'Nothing has this tag.' : 'Nothing here yet. Choose the star beside a file or folder to find it here.' }}</p>
        }
      } @else if (!error()) { <p role="status">Loading…</p> }
    </div>
    @if (managing()) { <app-manage-tags [tags]="tags()" [failed]="noTags()" (closed)="managing.set(false)" (changed)="again()" /> }
  `,
  styles: [`
    .chips { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
    .chips a { display: inline-block; max-width: 100%; padding: 0.4rem 0.7rem; border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-hover); color: var(--dainas-text-secondary); font-size: 0.85rem; font-weight: 600; text-decoration: none; overflow-wrap: anywhere; }
    .chips a[aria-current] { background: var(--dainas-accent-tint); color: var(--dainas-accent-text, var(--dainas-accent)); }
    .chips small { font-weight: 400; }
    .manage { background: none; color: var(--dainas-accent-text, var(--dainas-accent)); }
    .manage:hover { background: var(--dainas-bg-hover); }
  `]
})
export class FavouritesComponent {
  private readonly state = inject(CloudStateService);
  readonly tag = input<string>();
  readonly tags = signal<Tag[]>([]);
  readonly hits = signal<SearchHit[] | null>(null);
  readonly hasMore = signal(false);
  readonly loading = signal(false);
  readonly noTags = signal(false);
  readonly error = signal<string | null>(null);
  readonly managing = signal(false);
  private request = 0;

  readonly about = computed(() => {
    const tag = this.tags().find((t) => t.id === this.tag());
    if (!this.tag()) return 'From all your files, workspaces and what was shared with you. Only you see your favourites.';
    return !tag ? '' : tag.space.kind === 'personal' ? 'Only you see the tags of your own files.' : `Everybody in ${tag.space.name} sees this tag.`;
  });

  constructor() {
    void this.loadTags();
    effect(() => {
      this.tag();
      untracked(() => {
        this.hits.set(null);
        void this.load(false);
      });
    });
  }

  private async loadTags(): Promise<void> {
    try {
      this.tags.set(await this.state.client.listTags());
      this.noTags.set(false);
    } catch (err) {
      this.noTags.set(true);
      this.error.set(this.state.errorText(err));
    }
  }

  again(): void {
    void this.loadTags();
    void this.load(false);
  }

  async load(more: boolean): Promise<void> {
    const request = (this.request += 1);
    const tag = this.tag();
    this.loading.set(true);
    this.error.set(null);
    try {
      const before = more ? (this.hits() ?? []) : [];
      const found = tag ? await this.state.client.search({ q: '', tag, offset: before.length }) : { items: await this.state.client.listFavourites(), hasMore: false };
      if (request !== this.request) return;
      this.hits.set([...before, ...found.items.filter((i) => !before.some((x) => x.id === i.id))]);
      this.hasMore.set(found.hasMore);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }

  /** It stays until the page is opened again, so that a wrong click can be undone. */
  mark({ id, on }: { id: string; on: boolean }): void {
    this.error.set(null);
    this.hits.update((all) => all!.map((h) => (h.id === id ? { ...h, favourite: on } : h)));
  }
}
