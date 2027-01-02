import { Component, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SearchHit } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes } from '../../core/format';
import { placeOf } from '../../core/places';
import { ThumbComponent } from '../files/thumb.component';

/** All music and all videos, wherever they are. */
@Component({
  selector: 'app-media',
  standalone: true,
  imports: [RouterLink, DainasIconComponent, ThumbComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <h1>Media</h1>
        <div class="segment" role="group" aria-label="Show">
          <button type="button" [attr.aria-pressed]="type() === 'video'" (click)="type.set('video')">Videos</button>
          <button type="button" [attr.aria-pressed]="type() === 'audio'" (click)="type.set('audio')">Music</button>
        </div>
      </div>
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div> }
      @if (items()?.length) {
        <ul class="surface-card" [attr.aria-label]="type() === 'video' ? 'Videos' : 'Music'">
          @for (i of items(); track i.id) {
            <li>
              @if (type() === 'video') { <app-thumb [item]="i" /> } @else { <dainas-icon name="music" [size]="20" /> }
              <div><a [routerLink]="['/media', i.id]">{{ i.name }}</a><small>{{ place(i) }}</small></div>
              <span>{{ bytes(i.size) }}</span>
            </li>
          }
        </ul>
        @if (hasMore()) { <div><button type="button" class="btn btn-secondary" [disabled]="loading()" (click)="load(items()!.length)">Show more</button></div> }
      } @else if (!error()) {
        <p class="surface-card" role="status">{{ !items() ? 'Loading…' : type() === 'video' ? 'No videos in your files yet.' : 'No music in your files yet.' }}</p>
      }
    </div>
  `,
  styles: [`
    h1 { margin: 0; }
    ul { list-style: none; margin: 0; padding: 0.25rem 1rem; }
    li { display: flex; align-items: center; gap: 0.9rem; min-height: 58px; padding: 0.4rem 0; }
    li + li { border-top: 1px solid var(--dainas-border-subtle); }
    li > dainas-icon { color: var(--dainas-accent); }
    app-thumb { flex: 0 0 84px; }
    div { min-width: 0; }
    li div { flex: 1; display: flex; flex-direction: column; overflow-wrap: anywhere; }
    a { color: var(--dainas-text-primary); font-weight: 500; text-decoration: none; }
    a:hover { text-decoration: underline; }
    small, span { color: var(--dainas-text-secondary); font-size: 0.85rem; }
  `]
})
export class MediaComponent {
  private readonly state = inject(CloudStateService);
  readonly type = signal<'video' | 'audio'>(sessionStorage.getItem('6dainas.media') === 'audio' ? 'audio' : 'video');
  readonly items = signal<SearchHit[] | null>(null);
  readonly hasMore = signal(false);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly bytes = formatBytes;
  readonly place = placeOf;
  private request = 0;

  constructor() {
    effect(() => {
      sessionStorage.setItem('6dainas.media', this.type());
      untracked(() => {
        this.items.set(null);
        void this.load();
      });
    });
  }
  async load(offset = 0): Promise<void> {
    const request = (this.request += 1);
    this.loading.set(true);
    try {
      const part = await this.state.client.listMedia(this.type(), offset);
      if (request !== this.request) return;
      this.items.set(offset ? [...(this.items() ?? []), ...part.items] : part.items);
      this.hasMore.set(part.hasMore);
      this.error.set(null);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }
}
