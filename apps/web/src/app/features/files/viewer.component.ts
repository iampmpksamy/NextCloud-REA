import { Component, ElementRef, afterNextRender, computed, effect, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { RouterLink } from '@angular/router';
import { DainasIconComponent } from '@dainas/ui';
import { formatBytes } from '../../core/format';
import { viewOf } from '../../core/kinds';
import { OfficeService } from '../../core/office.service';

export interface Viewable {
  id: string;
  name: string;
  kind: 'file' | 'folder';
  size: number;
}
const MOST_TEXT = 512 * 1024;

/** One file over the whole page. Uploaded content is only shown as picture, sound, plain text or PDF, never run as a page. */
@Component({
  selector: 'app-viewer',
  standalone: true,
  imports: [RouterLink, DainasIconComponent],
  template: `
    <dialog #box [attr.aria-label]="'File ' + file().name" (close)="closed.emit()" (keydown)="onKey($event)">
      <header>
        <button type="button" class="icon-button" aria-label="Close" title="Close" (click)="box.close()"><dainas-icon name="arrowl" /></button>
        <h2 aria-live="polite">{{ file().name }}</h2>
        @if (files().length > 1) { <span class="count">{{ index() + 1 }} of {{ files().length }}</span> }
        @if (office.opens(file().name) === 'edit') { <a class="btn btn-secondary" [routerLink]="['/office', file().id]"><dainas-icon name="edit" [size]="18" /> Edit</a> }
        <a class="btn btn-primary" [href]="address()(file().id)" [attr.download]="file().name"><dainas-icon name="download" [size]="18" /> Download</a>
      </header>
      <div class="stage">
        <!-- A new element for each file, so that nothing of the one before stays -->
        @for (f of [file()]; track f.id) {
          @if (broken()) {
            <div class="none">
              <p>{{ broken() }}</p>
              <p>{{ bytes(f.size) }}. You can download it and open it on your device.</p>
            </div>
          } @else {
            @switch (view()) {
              @case ('image') { <img [src]="address()(f.id)" [alt]="f.name" (error)="cannot()" /> }
              @case ('video') { <video controls [src]="address()(f.id)" [attr.aria-label]="f.name" (error)="cannot()"></video> }
              @case ('audio') { <audio controls [src]="address()(f.id)" [attr.aria-label]="f.name" (error)="cannot()"></audio> }
              @case ('pdf') { <iframe [src]="pdf()" [title]="f.name"></iframe> }
              @case ('text') {
                @if (text() === null) { <p role="status">Loading…</p> }
                @else {
                  <div class="paper">
                    <pre tabindex="0" [attr.aria-label]="'Text of ' + f.name">{{ text() }}</pre>
                    @if (f.size > most) { <p>Only the beginning is shown. Download the file for all of it.</p> }
                  </div>
                }
              }
            }
          }
        }
        @if (files().length > 1) {
          <button type="button" class="btn btn-secondary step before" aria-label="Previous file" (click)="step(-1)"><dainas-icon name="chevl" /></button>
          <button type="button" class="btn btn-secondary step after" aria-label="Next file" (click)="step(1)"><dainas-icon name="chevr" /></button>
        }
      </div>
    </dialog>
  `,
  styles: [`
    dialog { width: 100vw; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: var(--dainas-bg-canvas); color: var(--dainas-text-primary); }
    dialog[open] { display: flex; flex-direction: column; }
    header { display: flex; align-items: center; gap: 0.75rem; min-height: 58px; padding: 0 1rem; background: var(--dainas-bg-surface); border-bottom: 1px solid var(--dainas-border-subtle); }
    h2 { flex: 1; min-width: 0; margin: 0; font-size: 1rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .count { color: var(--dainas-text-secondary); white-space: nowrap; }
    .stage { position: relative; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 1rem 4.5rem; }
    img, video { max-width: 100%; max-height: 100%; object-fit: contain; }
    audio { width: min(560px, 100%); }
    iframe { width: 100%; height: 100%; border: 0; background: #fff; }
    .paper { align-self: stretch; width: min(900px, 100%); display: flex; flex-direction: column; gap: 0.5rem; min-height: 0; }
    pre { flex: 1; min-height: 0; margin: 0; padding: 1.25rem; overflow: auto; background: var(--dainas-bg-surface); border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-md); white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.9rem; line-height: 1.5; }
    .paper p, .none p { margin: 0; color: var(--dainas-text-secondary); }
    .none { display: flex; flex-direction: column; gap: 0.5rem; text-align: center; }
    .step { position: absolute; top: calc(50% - 20px); padding: 0.55rem; }
    .before { left: 1rem; }
    .after { right: 1rem; }
    @media (max-width: 639px) {
      header { padding: 0 0.5rem; gap: 0.4rem; }
      .count { display: none; }
      .stage { padding: 0.5rem 0.5rem 4rem; }
      .step { top: auto; bottom: 0.75rem; }
    }
  `]
})
export class ViewerComponent {
  /** All that the arrows go through. */
  readonly files = input.required<Viewable[]>();
  readonly current = input.required<string>();
  /** Where the content is. Different for people with a public link. */
  readonly address = input.required<(id: string) => string>();
  readonly pdfAddress = input.required<(id: string) => string>();
  readonly closed = output<void>();
  readonly moved = output<string>();

  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  readonly office = inject(OfficeService);
  private readonly sanitizer = inject(DomSanitizer);
  readonly index = computed(() => Math.max(0, this.files().findIndex((f) => f.id === this.current())));
  readonly file = computed(() => this.files()[this.index()]!);
  readonly view = computed(() => viewOf(this.file()));
  /** From our own address, so it may be trusted: the server gives out nothing but PDF files there. */
  readonly pdf = computed(() => this.sanitizer.bypassSecurityTrustResourceUrl(this.pdfAddress()(this.file().id)));
  readonly broken = signal<string | null>(null);
  readonly text = signal<string | null>(null);
  readonly most = MOST_TEXT;
  readonly bytes = formatBytes;

  constructor() {
    afterNextRender(() => this.box().nativeElement.showModal());
    let shown = '';
    effect(() => {
      const { id } = this.file(); // Also when the list was only read again: then nothing changes here
      untracked(() => {
        if (id === shown) return;
        shown = id;
        this.text.set(null);
        const view = this.view();
        this.broken.set(!view ? 'This kind of file cannot be shown here.' : view === 'pdf' && !navigator.pdfViewerEnabled ? 'This browser cannot show PDF files inside a page.' : null);
        if (view === 'text') void this.readText(this.file());
      });
    });
  }

  cannot(): void {
    this.broken.set('Your browser cannot show this file.');
  }

  private async readText(file: Viewable): Promise<void> {
    const show = (change: () => void) => file.id === this.file().id && change();
    try {
      let data = new Uint8Array();
      if (file.size) {
        const res = await fetch(this.address()(file.id), { credentials: 'same-origin', headers: { Range: `bytes=0-${MOST_TEXT - 1}` } });
        if (!res.ok) throw new Error();
        data = new Uint8Array(await res.arrayBuffer());
      }
      const windows = data[0] === 0xff && data[1] === 0xfe;
      const text = new TextDecoder(windows ? 'utf-16le' : 'utf-8').decode(data);
      show(() => (text.includes('\0') ? this.broken.set('This file contains no readable text.') : this.text.set(text)));
    } catch {
      show(() => this.broken.set('This file could not be loaded.'));
    }
  }

  step(by: number): void {
    const all = this.files();
    this.moved.emit(all[(this.index() + by + all.length) % all.length]!.id);
  }

  onKey(event: KeyboardEvent): void {
    if (event.target instanceof HTMLMediaElement || event.altKey || event.ctrlKey || event.metaKey || this.files().length < 2) return;
    if (event.key === 'ArrowLeft') this.step(-1);
    else if (event.key === 'ArrowRight') this.step(1);
  }
}
