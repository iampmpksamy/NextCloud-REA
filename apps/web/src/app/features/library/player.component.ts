import { Location } from '@angular/common';
import { Component, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import type { FileItem } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { ShareDialogComponent } from '../files/share-dialog.component';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
type Kind = 'audio' | 'video';
const kindOf = (i: FileItem): Kind | null => (i.mimeType?.startsWith('video/') ? 'video' : i.mimeType?.startsWith('audio/') ? 'audio' : null);
/** "1:36", "1:02:05" */
export function clock(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const two = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}
function spoken(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
  return [s >= 3600 ? `${Math.floor(s / 3600)} h` : '', s >= 60 ? `${Math.floor(s / 60) % 60} min` : '', `${s % 60} s`].filter(Boolean).join(' ');
}

/** One video or piece of music. Before and after it come the others of the same folder. */
@Component({
  selector: 'app-player',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, ShareDialogComponent],
  template: `
    <div #whole class="player">
      <header>
        <button type="button" class="icon-button" aria-label="Back" title="Back" (click)="back()"><dainas-icon name="arrowl" /></button>
        <h1>{{ item()?.name ?? 'Player' }}</h1>
        @if (mine()) { <button type="button" class="btn btn-secondary" (click)="sharing.set(true)"><dainas-icon name="share" [size]="18" /> Share</button> }
      </header>
      <div class="stage">
        @for (i of item() ? [item()!] : []; track i.id) {
          @if (broken()) {
            <div class="none" role="alert"><p>{{ broken() }}</p>@if (mayTry()) { <button type="button" class="btn btn-secondary" (click)="open(i.id)">Try again</button> }<a class="btn btn-primary" [href]="address(i.id)" [attr.download]="i.name"><dainas-icon name="download" [size]="18" /> Download</a></div>
          } @else if (kind() === 'video') {
            <video #media playsinline preload="metadata" [src]="address(i.id)" [attr.aria-label]="i.name" (click)="toggle()" (play)="playing.set(true)" (pause)="playing.set(false)" (timeupdate)="tell()" (loadedmetadata)="ready()" (durationchange)="tell()" (ended)="ended()" (error)="cannot()">
              @for (c of captions(); track c.id) { <track kind="subtitles" [src]="address(c.id)" [label]="c.label" /> }
            </video>
          } @else {
            <dainas-icon name="music" [size]="96" />
            <audio #media preload="metadata" [src]="address(i.id)" [attr.aria-label]="i.name" (play)="playing.set(true)" (pause)="playing.set(false)" (timeupdate)="tell()" (loadedmetadata)="ready()" (durationchange)="tell()" (ended)="ended()" (error)="cannot()"></audio>
          }
        } @empty { <p role="status">{{ wrong() ?? 'Loading…' }}</p> }
      </div>
      @if (item() && !broken()) {
        <footer>
          <div class="time">
            <span>{{ clock(at()) }}</span>
            <input type="range" min="0" step="1" aria-label="Position" [max]="length() || 0" [value]="at()" [attr.aria-valuetext]="spoken(at()) + ' of ' + spoken(length())" [disabled]="!length()" (input)="seek($event)" />
            <span>{{ clock(length()) }}</span>
          </div>
          <div class="buttons">
            <div>
              <button type="button" class="icon-button" aria-label="Previous" title="Previous" [disabled]="!others().before" (click)="go(others().before)"><dainas-icon name="previous" /></button>
              <button type="button" class="btn btn-primary square" [attr.aria-label]="playing() ? 'Pause' : 'Play'" [title]="playing() ? 'Pause' : 'Play'" (click)="toggle()"><dainas-icon [name]="playing() ? 'pause' : 'play'" /></button>
              <button type="button" class="icon-button" aria-label="Next" title="Next" [disabled]="!others().after" (click)="go(others().after)"><dainas-icon name="next" /></button>
            </div>
            <div>
              @if (kind() === 'video' && captions().length) {
                <label>Captions <select class="form-input" [ngModel]="caption()" (ngModelChange)="caption.set($event); showCaption()"><option value="">Off</option>@for (c of captions(); track c.id) { <option [value]="c.id">{{ c.label }}</option> }</select></label>
              }
              <label>Speed <select class="form-input" [ngModel]="speed()" (ngModelChange)="setSpeed($event)">@for (s of speeds; track s) { <option [ngValue]="s">{{ s }}x</option> }</select></label>
              @if (kind() === 'video') { <button type="button" class="btn plain" (click)="full()">Full screen</button> }
            </div>
          </div>
        </footer>
      }
    </div>
    @if (sharing() && item()) { <app-share-dialog [item]="item()!" (closed)="sharing.set(false)" /> }
  `,
  styles: [`
    .player { display: flex; flex-direction: column; gap: 1rem; min-height: calc(100dvh - 120px); background: var(--dainas-bg-canvas); }
    header { display: flex; align-items: center; gap: 0.75rem; }
    h1 { flex: 1; min-width: 0; margin: 0; font-size: 1.1rem; overflow-wrap: anywhere; }
    .stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; color: var(--dainas-text-muted); }
    video { width: 100%; max-height: calc(100dvh - 290px); border-radius: var(--dainas-radius-md); background: #000; }
    .none { display: flex; flex-direction: column; align-items: center; gap: 0.5rem; color: var(--dainas-text-primary); text-align: center; }
    footer { display: flex; flex-direction: column; gap: 0.5rem; }
    .time { display: flex; align-items: center; gap: 0.75rem; font-family: var(--dainas-font-mono, monospace); font-size: 0.85rem; }
    .time input { flex: 1; min-width: 0; min-height: 24px; accent-color: var(--dainas-accent); }
    .buttons, .buttons > div { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
    .buttons { justify-content: space-between; }
    label { display: inline-flex; align-items: center; gap: 0.4rem; color: var(--dainas-text-secondary); font-size: 0.85rem; }
    select { width: auto; }
    .square { padding: 0.55rem; }
    .plain { background: none; color: var(--dainas-accent); }
    .player:fullscreen { padding: 1rem; }
    .player:fullscreen video { max-height: calc(100dvh - 190px); }
  `]
})
export class PlayerComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly media = viewChild<ElementRef<HTMLMediaElement>>('media');
  private readonly whole = viewChild.required<ElementRef<HTMLElement>>('whole');
  readonly id = input.required<string>();
  readonly speeds = SPEEDS;
  readonly clock = clock;
  readonly spoken = spoken;
  readonly item = signal<FileItem | null>(null);
  readonly beside = signal<FileItem[]>([]);
  readonly mine = signal(false);
  readonly playing = signal(false);
  readonly at = signal(0);
  readonly length = signal(0);
  readonly speed = signal(1);
  readonly caption = signal('');
  readonly sharing = signal(false);
  readonly broken = signal<string | null>(null);
  /** Something that may be right a moment later. */
  readonly mayTry = signal(false);
  readonly wrong = signal<string | null>(null);
  readonly kind = computed(() => (this.item() ? kindOf(this.item()!) : null));
  readonly address = (id: string) => this.state.client.downloadUrl(id);
  readonly others = computed(() => {
    const all = this.beside().filter((i) => kindOf(i) === this.kind());
    const at = all.findIndex((i) => i.id === this.item()?.id);
    return { before: at > 0 ? all[at - 1]!.id : null, after: at >= 0 ? (all[at + 1]?.id ?? null) : null };
  });
  /** Files with the same name that end in .vtt, also with a language between: "Tour.vtt", "Tour.en.vtt". */
  readonly captions = computed(() => {
    const base = (this.item()?.name ?? '').replace(/\.[^.]*$/, '').toLowerCase();
    return this.beside().flatMap((i) => {
      const m = /^(.*?)(?:\.([a-z]{2,3}(?:-[a-z0-9]{2,8})?))?\.vtt$/i.exec(i.name);
      if (!m) return [];
      if (m[1]!.toLowerCase() === base) return [{ id: i.id, label: m[2] ? languageName(m[2]) : 'On' }];
      return i.name.slice(0, -4).toLowerCase() === base ? [{ id: i.id, label: 'On' }] : [];
    });
  });
  private goOn = false;
  private request = 0;
  private steps = 0;

  constructor() {
    effect(() => {
      const id = this.id();
      untracked(() => void this.open(id));
    });
  }

  async open(id: string): Promise<void> {
    const request = (this.request += 1);
    this.item.set(null);
    this.beside.set([]);
    this.broken.set(null);
    this.mayTry.set(false);
    this.wrong.set(null);
    this.playing.set(false);
    this.at.set(0);
    this.length.set(0);
    this.caption.set('');
    try {
      const [item, details] = await Promise.all([this.state.client.getItem(id), this.state.client.getDetails(id)]);
      if (request !== this.request) return;
      if (!kindOf(item)) this.broken.set('This is no video and no music.');
      this.item.set(item);
      this.mine.set(details.space !== null);
      // Of a single file that was shared, nobody may see the folder
      if (!item.parentId && !details.space) return;
      const { items } = await this.state.client.listFolder(item.parentId, item.parentId ? null : details.space!.kind === 'personal' ? null : details.space!.id);
      if (request === this.request) this.beside.set(items);
    } catch (err) {
      if (request === this.request && !this.item()) this.wrong.set(this.state.errorText(err));
    }
  }
  private get element(): HTMLMediaElement | undefined {
    return this.media()?.nativeElement;
  }

  ready(): void {
    const m = this.element!;
    m.playbackRate = this.speed();
    this.tell();
    if (this.goOn) void m.play().catch(() => undefined);
    this.goOn = false;
  }
  tell(): void {
    const m = this.element;
    if (!m) return;
    this.at.set(Math.floor(m.currentTime));
    this.length.set(Number.isFinite(m.duration) ? Math.floor(m.duration) : 0);
  }
  /** The browser says only that it went wrong. Whether the file is at fault, the server knows. */
  async cannot(): Promise<void> {
    const id = this.item()!.id;
    const brokeOff = this.element?.error?.code === MediaError.MEDIA_ERR_NETWORK;
    this.playing.set(false);
    const status = await fetch(this.address(id), { method: 'HEAD' }).then((r) => r.status, () => 0);
    if (this.item()?.id !== id) return;
    this.mayTry.set(brokeOff || status >= 300 || status === 0);
    this.broken.set(
      status === 404 || status === 403
        ? 'This file is gone, or is not shared with you any more.'
        : this.mayTry()
          ? 'The file could not be loaded. The connection or the server may be down for a moment.'
          : 'This browser cannot play this file. You can download it and play it on your device.'
    );
  }
  toggle(): void {
    const m = this.element;
    if (!m) return;
    if (m.paused) void m.play().catch(() => undefined);
    else m.pause();
  }
  seek(event: Event): void {
    const to = Number((event.target as HTMLInputElement).value);
    this.at.set(to);
    if (this.element) this.element.currentTime = to;
  }
  setSpeed(speed: number): void {
    this.speed.set(speed);
    if (this.element) this.element.playbackRate = speed;
  }
  showCaption(): void {
    const at = this.captions().findIndex((c) => c.id === this.caption());
    [...(this.element?.textTracks ?? [])].forEach((t, i) => (t.mode = i === at ? 'showing' : 'disabled'));
  }
  full(): void {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    const box = this.whole().nativeElement;
    // A phone from Apple knows it only for the video itself
    if (box.requestFullscreen) void box.requestFullscreen().catch(() => undefined);
    else (this.element as unknown as { webkitEnterFullscreen?: () => void })?.webkitEnterFullscreen?.();
  }
  ended(): void {
    if (this.others().after) this.go(this.others().after, true);
  }
  go(id: string | null, goOn = this.playing()): void {
    if (!id) return;
    this.goOn = goOn;
    this.steps += 1;
    void this.router.navigate(['/media', id], { replaceUrl: true });
  }
  back(): void {
    if (history.length > 1 && this.router.lastSuccessfulNavigation()?.id !== 1 + this.steps) this.location.back();
    else void this.router.navigate(['/media']);
  }
}

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(undefined, { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}
