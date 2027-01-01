import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { CloudStateService } from '../../core/cloud-state.service';
import { folderLink } from '../../core/places';

/** What can be shown of an item at once. Anything else in the address counts as "open". */
export const SHOWN = ['open', 'share', 'versions'] as const;
export type Shown = (typeof SHOWN)[number];

/** An address that fits an item wherever it lies, for links from the app and from file managers. Goes on to its folder. */
@Component({
  selector: 'app-item',
  standalone: true,
  imports: [RouterLink],
  template: `
    <div class="page-stack">
      <h1>Open an item</h1>
      @if (error(); as text) {
        <p class="error-banner" role="alert">{{ text }}</p>
        <a class="btn btn-secondary" routerLink="/files">To my files</a>
      } @else {
        <p role="status">Looking for it…</p>
      }
    </div>
  `
})
export class ItemComponent {
  readonly id = input.required<string>();
  readonly show = input<string>();
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => void this.find(id));
    });
  }

  private async find(id: string): Promise<void> {
    this.error.set(null);
    try {
      const { folders, space, contents } = await this.state.client.getDetails(id);
      if (id !== this.id()) return;
      const show = SHOWN.find((s) => s === this.show()) ?? 'open';
      const parent = folders.at(-1)?.id ?? null;
      if (contents && show === 'open') return void this.router.navigate(folderLink({ space }, id), { replaceUrl: true });
      // A single file that somebody shared lies in no folder that could be opened
      const alone = !space && !parent;
      await this.router.navigate(folderLink({ space }, parent), { replaceUrl: true, queryParams: alone ? { show } : { show, item: id } });
    } catch (err) {
      if (id === this.id()) this.error.set(this.state.errorText(err));
    }
  }
}
