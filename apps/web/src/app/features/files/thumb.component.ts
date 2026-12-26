import { Component, DestroyRef, computed, inject, input, signal } from '@angular/core';
import { hasPreview, type FileItem } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { iconOf } from '../../core/kinds';

/** A small picture of a file, or its icon. Loaded when it comes into sight. The name stands beside it. */
@Component({
  selector: 'app-thumb',
  standalone: true,
  imports: [DainasIconComponent],
  template: `
    <!-- Lies over the icon as soon as it is there -->
    <dainas-icon [name]="iconOf(item())" [size]="26" />
    @if (address(); as url) {
      <img loading="lazy" decoding="async" alt="" [src]="url" [class.there]="loaded() === url" (load)="loaded.set(url)" (error)="failed(url)" />
    }
  `,
  styles: [`
    :host { position: relative; display: flex; align-items: center; justify-content: center; aspect-ratio: 16 / 10; overflow: hidden; border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-subtle); color: var(--dainas-accent); }
    img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .there { background: var(--dainas-bg-subtle); }
  `]
})
export class ThumbComponent {
  private readonly state = inject(CloudStateService);
  readonly item = input.required<FileItem>();
  /** The address that led to nothing. New content has another one. */
  readonly missing = signal<string | null>(null);
  readonly loaded = signal<string | null>(null);
  readonly address = computed(() => {
    const url = hasPreview(this.item()) ? this.state.client.previewUrl(this.item()) : null;
    return url === this.missing() ? null : url;
  });
  readonly iconOf = iconOf;
  private again: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.again ?? undefined));
  }

  /** Once more after a moment, because the server may have been busy. */
  failed(url: string): void {
    this.missing.set(url);
    if (this.again) return;
    this.again = setTimeout(() => this.missing.set(null), 8000);
  }
}
