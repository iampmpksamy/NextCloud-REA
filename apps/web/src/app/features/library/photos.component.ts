import { Component, DestroyRef, ElementRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { TimelineItem } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { byDay } from '../../core/days';
import { formatTime } from '../../core/format';
import { TransfersService } from '../../core/transfers.service';
import { ZONE } from '../calendar/dates';
import { ThumbComponent } from '../files/thumb.component';
import { ViewerComponent } from '../files/viewer.component';

/** New ones go into this folder. Shown are all photos, wherever they are. */
const FOLDER = 'Photos';

@Component({
  selector: 'app-photos',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, ThumbComponent, ViewerComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <h1>Photos</h1>
        <div class="tools">
          @if (teams().length) {
            <select class="form-input" aria-label="Show photos of" [ngModel]="where()" (ngModelChange)="where.set($event)">
              <option value="">All photos</option>
              <option value="mine">My files</option>
              @for (s of teams(); track s.id) { <option [value]="s.id">{{ s.name }}</option> }
            </select>
          }
          <button type="button" class="btn btn-primary" (click)="picker.click()"><dainas-icon name="upload" [size]="18" /> Upload</button>
          <input #picker type="file" multiple hidden accept="image/*,video/*" aria-label="Choose photos to upload" (change)="add(picker)" />
        </div>
      </div>
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="again()">Try again</button></div> }
      <div #grid (keydown)="onKey($event)">
        @for (day of days(); track day.key) {
          <section [attr.aria-labelledby]="'day-' + day.key" [style.contain-intrinsic-size]="'auto ' + (50 + height(day.items.length)) + 'px'">
            <h2 [id]="'day-' + day.key">{{ day.label }}</h2>
            <ul [attr.aria-labelledby]="'day-' + day.key">
              @for (p of day.items; track p.id) {
                <li>
                  <button type="button" [attr.data-photo]="p.id" [tabindex]="p.id === current() ? 0 : -1" [attr.aria-label]="label(p)" [title]="p.name" (focus)="active.set(p.id)" (click)="viewing.set(p.id)">
                    <app-thumb [item]="p" />
                    @if (isVideo(p)) { <span class="play"><dainas-icon name="play" [size]="16" /></span> }
                  </button>
                </li>
              }
            </ul>
          </section>
        }
      </div>
      @if (!error() && items() && !items()!.length) { <p class="surface-card" role="status">No photos here yet. Every photo and video in your files is shown here by the day on which it was taken.</p> }
      <p #end class="page-subtitle" role="status">{{ loading() ? 'Loading…' : '' }}</p>
    </div>
    @if (viewing(); as id) {
      <app-viewer [files]="items()!" [current]="id" [address]="address" [pdfAddress]="pdf" (moved)="move($event)" (closed)="close()" />
    }
  `,
  styles: [`
    h1 { margin: 0; }
    .tools { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    .tools select { width: auto; max-width: 14rem; }
    section { content-visibility: auto; padding-bottom: 1rem; }
    h2 { margin: 0 0 0.6rem; font-size: 1rem; }
    ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 4px; list-style: none; margin: 0; padding: 0; }
    button[data-photo] { position: relative; display: block; width: 100%; padding: 0; border: 0; border-radius: var(--dainas-radius-sm); background: none; cursor: pointer; }
    button[data-photo]:focus-visible { outline: 3px solid var(--dainas-accent); outline-offset: -3px; z-index: 1; }
    app-thumb { aspect-ratio: 1; }
    button[data-photo]:focus-visible app-thumb { opacity: 0.85; }
    .play { position: absolute; right: 6px; bottom: 6px; display: flex; padding: 5px; border-radius: 999px; background: rgb(0 0 0 / 0.65); color: #fff; }
    @media (max-width: 639px) { ul { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  `]
})
export class PhotosComponent {
  private readonly state = inject(CloudStateService);
  private readonly transfers = inject(TransfersService);
  private readonly grid = viewChild.required<ElementRef<HTMLElement>>('grid');
  private readonly end = viewChild.required<ElementRef<HTMLElement>>('end');
  private readonly narrow = matchMedia('(max-width: 639px)');
  readonly where = signal('');
  readonly items = signal<TimelineItem[] | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly viewing = signal<string | null>(null);
  readonly active = signal<string | null>(null);
  /** The one that the Tab key reaches. */
  readonly current = computed(() => (this.items()?.some((i) => i.id === this.active()) ? this.active() : this.items()?.[0]?.id));
  readonly teams = computed(() => this.state.spaces().filter((s) => s.kind !== 'personal'));
  readonly days = computed(() => byDay(this.items() ?? []));
  readonly address = (id: string) => this.state.client.downloadUrl(id);
  readonly pdf = (id: string) => this.state.client.downloadUrl(id);
  private readonly width = signal(1000);
  private readonly labels = new WeakMap<TimelineItem, string>();
  private next: string | null = null;
  private request = 0;
  private inSight = false;
  private soon: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    effect(() => {
      this.where();
      untracked(() => {
        this.items.set(null);
        void this.load();
      });
    });
    const watcher = new IntersectionObserver(
      ([e]) => {
        this.inSight = e!.isIntersecting;
        void this.more();
      },
      { rootMargin: '1500px' }
    );
    effect(() => watcher.observe(this.end().nativeElement));
    const ruler = new ResizeObserver(([e]) => this.width.set(Math.round(e!.contentRect.width) || 1000));
    effect(() => ruler.observe(this.grid().nativeElement));
    inject(DestroyRef).onDestroy(() => {
      watcher.disconnect();
      ruler.disconnect();
      clearTimeout(this.soon ?? undefined);
      this.request += 1;
    });
  }

  private part(after?: string | null) {
    return this.state.client.photoTimeline({ zone: ZONE, ...(this.where() ? { where: this.where() } : {}), ...(after ? { after } : {}) });
  }
  /** As far as it was shown already, so that the page stays where it is. */
  private async refresh(): Promise<void> {
    const shown = this.items()?.length ?? 0;
    const request = (this.request += 1);
    this.loading.set(true);
    try {
      const all = new Map<string, TimelineItem>();
      let next: string | null = null;
      do {
        const part = await this.part(next);
        if (request !== this.request) return;
        for (const i of part.items) all.set(i.id, i);
        next = part.next;
      } while (next && all.size < shown);
      this.items.set([...all.values()]);
      this.next = next;
      this.error.set(null);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }

  private async load(after?: string): Promise<void> {
    const request = (this.request += 1);
    this.loading.set(true);
    try {
      const part = await this.part(after);
      if (request !== this.request) return;
      const before = after ? (this.items() ?? []) : [];
      const there = new Set(before.map((i) => i.id));
      this.items.set([...before, ...part.items.filter((i) => !there.has(i.id))]);
      this.next = part.next;
      this.error.set(null);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
    // Still room below, for example on a large screen
    if (request === this.request && !this.error()) setTimeout(() => void this.more(), 200);
  }
  private async more(): Promise<void> {
    if (this.inSight && this.next && !this.loading() && !this.error()) await this.load(this.next);
  }
  again(): void {
    void this.load(this.items() && this.next ? this.next : undefined);
  }
  add(picker: HTMLInputElement): void {
    const space = this.state.spaces().find((s) => s.id === this.where() && s.kind !== 'personal');
    const files = [...(picker.files ?? [])].map((file) => ({ file, folders: [FOLDER] }));
    picker.value = '';
    if (!files.length) return;
    this.transfers.addTree({ files, folders: [] }, { spaceId: space?.id ?? null, folderId: null }, () => {
      clearTimeout(this.soon ?? undefined);
      this.soon = setTimeout(() => void this.refresh(), 700);
    });
  }

  isVideo(p: TimelineItem): boolean {
    return !!p.mimeType?.startsWith('video/');
  }
  label(p: TimelineItem): string {
    let label = this.labels.get(p);
    if (!label) this.labels.set(p, (label = `${this.isVideo(p) ? 'Video' : 'Photo'} ${p.name}, ${formatTime(new Date(p.at))}`));
    return label;
  }
  /** About, so that the scroll bar does not jump. */
  height(count: number): number {
    const width = this.width();
    const columns = this.narrow.matches ? 3 : Math.max(1, Math.floor((width + 4) / 144));
    return Math.ceil(count / columns) * (width / columns);
  }

  // ── Keys ──

  private focus(id: string): void {
    this.active.set(id);
    const b = this.grid().nativeElement.querySelector<HTMLElement>(`[data-photo="${id}"]`);
    b?.focus();
    b?.scrollIntoView({ block: 'nearest' });
  }
  move(id: string): void {
    this.viewing.set(id);
    this.active.set(id);
    if (this.items()!.at(-5)?.id === id) void this.more();
  }
  close(): void {
    // The browser goes back to where it was opened, and that may be another one
    const id = this.viewing();
    this.viewing.set(null);
    if (id) setTimeout(() => this.focus(id));
  }
  onKey(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const all = this.items() ?? [];
    const at = all.findIndex((i) => i.id === this.current());
    if (at < 0) return;
    const to =
      event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? all.length - 1 : event.key === 'ArrowDown' ? this.row(1) : event.key === 'ArrowUp' ? this.row(-1) : null;
    if (to === null) return;
    event.preventDefault();
    if (all[to]) this.focus(all[to].id);
  }
  /** The nearest one in the row above or below. */
  private row(by: 1 | -1): number {
    const all = [...this.grid().nativeElement.querySelectorAll<HTMLElement>('[data-photo]')];
    const from = all.findIndex((b) => b.dataset['photo'] === this.current());
    const here = all[from]!.getBoundingClientRect();
    let found = -1;
    let top: number | null = null;
    let near = Infinity;
    for (let i = from + by; all[i]; i += by) {
      const r = all[i]!.getBoundingClientRect();
      if (Math.abs(r.top - here.top) < 2) continue;
      if (top !== null && Math.abs(r.top - top) > 2) break;
      top = r.top;
      if (Math.abs(r.left - here.left) < near) {
        near = Math.abs(r.left - here.left);
        found = i;
      }
    }
    return found;
  }
}
