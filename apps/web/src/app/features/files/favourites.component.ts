import { Component, inject, signal } from '@angular/core';
import type { SearchHit } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { HitsComponent } from './hits.component';

@Component({
  selector: 'app-favourites',
  standalone: true,
  imports: [HitsComponent],
  template: `
    <div class="page-stack">
      <div>
        <h1>Favourites</h1>
        <p class="page-subtitle">From all your files, workspaces and what was shared with you. Only you see this list.</p>
      </div>
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
      @if (hits(); as all) {
        @if (all.length) {
          <app-hits label="Favourites" [hits]="all" (starred)="mark($event)" (failed)="error.set($event)" />
        } @else {
          <p class="surface-card" role="status">Nothing here yet. Choose the star beside a file or folder to find it here.</p>
        }
      } @else if (!error()) { <p role="status">Loading…</p> }
    </div>
  `
})
export class FavouritesComponent {
  private readonly state = inject(CloudStateService);
  readonly hits = signal<SearchHit[] | null>(null);
  readonly error = signal<string | null>(null);

  constructor() {
    this.state.client.listFavourites().then((all) => this.hits.set(all), (err: unknown) => this.error.set(this.state.errorText(err)));
  }

  /** It stays until the page is opened again, so that a wrong click can be undone. */
  mark({ id, on }: { id: string; on: boolean }): void {
    this.error.set(null);
    this.hits.update((all) => all!.map((h) => (h.id === id ? { ...h, favourite: on } : h)));
  }
}
