import { Component, DestroyRef, ElementRef, computed, inject, input, output, viewChild } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';

const POLICY = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
const STYLE = `
  :root { color-scheme: light; }
  body { margin: 0; overflow-wrap: anywhere; font: 15px/1.55 system-ui, sans-serif; color: #0f172a; background: #fff; }
  img { max-width: 100%; }
  img:not([width], [height]) { height: auto; }
  pre { white-space: pre-wrap; font: inherit; margin: 0; }
  blockquote { margin: 0.5rem 0; padding-left: 0.75rem; border-left: 3px solid #cbd5e1; }
  table { max-width: 100%; }
`;

/**
 * What a stranger wrote. The server has cleaned it. Beside that it lies in a frame in which nothing can run,
 * and which can load nothing but pictures of this server.
 */
@Component({
  selector: 'app-mail-body',
  standalone: true,
  template: `<iframe #frame title="Text of the mail" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" [srcdoc]="page()" (load)="fit()"></iframe>`,
  styles: [`
    :host { display: block; }
    iframe { display: block; width: 100%; min-height: 60px; border: 0; background: #fff; color-scheme: light; }
  `]
})
export class MailBodyComponent {
  private readonly sanitizer = inject(DomSanitizer);
  private readonly frame = viewChild.required<ElementRef<HTMLIFrameElement>>('frame');
  readonly html = input.required<string>();
  /** The address of a link that writes a mail */
  readonly write = output<string>();
  private watcher: ResizeObserver | null = null;

  readonly page = computed(() =>
    this.sanitizer.bypassSecurityTrustHtml(`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>${STYLE}</style></head><body>${this.html()}</body></html>`)
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => this.watcher?.disconnect());
  }

  /** As high as its content, so that there is only one place to scroll. */
  fit(): void {
    const frame = this.frame().nativeElement;
    const page = frame.contentDocument;
    if (!page?.body) return;
    const measure = () => {
      const wanted = Math.min(Math.ceil(page.documentElement.getBoundingClientRect().height) + (page.documentElement.scrollWidth > page.documentElement.clientWidth ? 20 : 0), 60_000);
      if (Math.abs(frame.offsetHeight - wanted) > 1) frame.style.height = `${wanted}px`;
    };
    this.watcher?.disconnect();
    this.watcher = new ResizeObserver(measure);
    this.watcher.observe(page.body);
    measure();
    page.addEventListener('click', (e) => {
      const link = (e.target as Element | null)?.closest?.('a[href^="mailto:" i]');
      if (!link) return;
      e.preventDefault();
      this.write.emit(link.getAttribute('href')!.slice(7));
    });
  }
}
