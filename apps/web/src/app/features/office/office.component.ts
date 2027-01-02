import { Location } from '@angular/common';
import { Component, ElementRef, HostListener, type OnDestroy, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer, type SafeResourceUrl, Title } from '@angular/platform-browser';
import { Router, RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { OfficeSession } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

interface Viewer {
  id: string;
  name: string;
}
const SLOW_MS = 30_000;
const SAVE_WITHIN_MS = 15_000;
const STORED_WITHIN_MS = 5_000;

/**
 * One document over the whole page. The editor is a page of the office server in a frame, under another address, so it
 * reaches nothing of this page. Both talk in messages: https://sdk.collaboraonline.com/docs/postmessage_api.html
 */
@Component({
  selector: 'app-office',
  standalone: true,
  imports: [RouterLink, DainasIconComponent],
  template: `
    <dialog #box [attr.aria-label]="'Document ' + name()" (cancel)="$event.preventDefault(); void back()" (close)="again()">
      <header>
        <button type="button" class="icon-button" aria-label="Back" title="Back" (click)="void back()"><dainas-icon name="arrowl" /></button>
        <div class="what">
          <h1>{{ name() || 'Document' }}</h1>
          <small role="status">{{ status() }}</small>
        </div>
        @if (people().length) {
          <ul aria-label="Here now">
            @for (p of people().slice(0, 4); track p.id) { <li class="avatar" [title]="p.name"><span aria-hidden="true">{{ initials(p.name) }}</span><span class="sr-only">{{ p.name }}</span></li> }
            @if (people().length > 4) { <li>and {{ people().length - 4 }} more</li> }
          </ul>
        }
        <a class="btn btn-secondary" [routerLink]="['/item', id()]" [queryParams]="{ show: 'versions' }">Versions</a>
        <a class="btn btn-primary" [routerLink]="['/item', id()]" [queryParams]="{ show: 'share' }"><dainas-icon name="share" [size]="18" /> Share</a>
      </header>
      @if (unsaved()) {
        <div class="alert-banner" data-tone="error" role="alert">
          <span>The last changes could not be saved. Copy what you need before you leave.</span>
          <button type="button" class="btn btn-secondary btn-sm" (click)="anyway()">Leave without them</button>
        </div>
      }
      @if (error()) {
        <div class="none" role="alert">
          <p>{{ error() }}</p>
          <p class="buttons">
            <button type="button" class="btn btn-secondary" (click)="open()">Try again</button>
            <a class="btn btn-primary" [href]="state.client.downloadUrl(id())" [attr.download]="name()"><dainas-icon name="download" [size]="18" /> Download</a>
          </p>
        </div>
      } @else if (session()) {
        <!-- The token goes in a form, because addresses are written into logs -->
        @for (s of [session()!]; track s.token) {
          <form #form method="post" target="office-editor" [action]="address()" hidden>
            <input type="hidden" name="access_token" [value]="s.token" /><input type="hidden" name="access_token_ttl" [value]="s.until" />
          </form>
          <iframe #frame name="office-editor" title="Editor" allow="clipboard-read; clipboard-write; fullscreen" allowfullscreen></iframe>
        }
      }
    </dialog>
  `,
  styles: [`
    dialog { width: 100vw; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: var(--dainas-bg-canvas); color: var(--dainas-text-primary); }
    dialog[open] { display: flex; flex-direction: column; }
    header { display: flex; align-items: center; gap: 0.75rem; min-height: 60px; padding: 0 1rem; background: var(--dainas-bg-surface); border-bottom: 1px solid var(--dainas-border-subtle); }
    .what { flex: 1; min-width: 0; }
    h1 { margin: 0; font-size: 1rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    small { color: var(--dainas-text-secondary); }
    ul { display: flex; align-items: center; gap: 0.5rem; margin: 0; padding: 0; list-style: none; font-size: 0.85rem; white-space: nowrap; }
    .avatar { display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: var(--dainas-bg-selected, var(--dainas-bg-subtle)); color: var(--dainas-text-primary); font-size: 0.75rem; font-weight: 600; }
    iframe { flex: 1; width: 100%; min-height: 0; border: 0; }
    .none { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.75rem; padding: 1rem; text-align: center; }
    .none p { margin: 0; }
    .buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; justify-content: center; }
    @media (max-width: 639px) {
      header { padding: 0 0.5rem; gap: 0.4rem; }
      ul { display: none; }
      .btn { padding-inline: 0.6rem; }
    }
  `]
})
export class OfficeComponent implements OnDestroy {
  readonly id = input.required<string>();
  readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly title = inject(Title);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');
  private readonly form = viewChild<ElementRef<HTMLFormElement>>('form');
  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');

  readonly name = signal('');
  readonly session = signal<OfficeSession | null>(null);
  /** Made by our own server out of the address that the administrator has set */
  readonly address = computed<SafeResourceUrl>(() => this.sanitizer.bypassSecurityTrustResourceUrl(this.session()!.url));
  readonly error = signal<string | null>(null);
  readonly people = signal<Viewer[]>([]);
  readonly unsaved = signal(false);
  private readonly ready = signal(false);
  /** Something is not in Files yet. The editor's own "not modified" comes earlier, before the file has reached our server. */
  private readonly changed = signal(false);
  private readonly saving = signal(false);
  private modified = false;
  /** The time that our server gave to the file last. The editor tells it again whenever somebody comes in. */
  private time = '';
  private readonly mayEdit = signal(false);
  readonly status = computed(() => {
    if (this.error()) return '';
    if (!this.ready()) return 'Opening…';
    if (!this.mayEdit()) return 'Only for viewing';
    if (this.saving()) return 'Saving…';
    return this.changed() ? 'Not saved yet' : 'All changes saved';
  });
  private slow: ReturnType<typeof setTimeout> | undefined;
  private late: ReturnType<typeof setTimeout> | undefined;
  private saved: ((ok: boolean) => void) | null = null;
  private leaving = false;
  private refused = false;

  constructor() {
    afterNextRender(() => this.box().nativeElement.showModal());
    effect(() => {
      this.id();
      untracked(() => void this.open());
    });
    let sent = '';
    effect(() => {
      const [form, token] = [this.form()?.nativeElement, this.session()?.token ?? ''];
      if (!form || token === sent) return;
      sent = token;
      form.submit();
    });
  }
  ngOnDestroy(): void {
    clearTimeout(this.slow);
    clearTimeout(this.late);
  }

  async open(): Promise<void> {
    const id = this.id();
    clearTimeout(this.slow);
    clearTimeout(this.late);
    this.time = '';
    this.modified = this.leaving = this.refused = false;
    for (const s of [this.ready, this.changed, this.unsaved]) s.set(false);
    this.error.set(null);
    this.people.set([]);
    this.session.set(null);
    try {
      const client = this.state.client;
      const [item, { mayEdit }] = await Promise.all([client.getItem(id), client.getDetails(id)]);
      if (id !== this.id()) return;
      this.name.set(item.name);
      this.title.setTitle(`${item.name} · 6DAiNAS Cloud`);
      const session = await client.openInOffice(id);
      if (id !== this.id()) return;
      this.mayEdit.set(mayEdit && session.writes);
      this.session.set(session);
      this.slow = setTimeout(() => this.broken('The office server does not answer. Try again in a moment, or download the file.'), SLOW_MS);
    } catch (err) {
      if (id === this.id()) this.error.set(err instanceof CloudApiError && err.statusCode === 404 && err.code !== 'NO_OFFICE' ? 'This file is not there, or it was not shared with you.' : this.state.errorText(err));
    }
  }
  private broken(text: string): void {
    clearTimeout(this.slow);
    this.session.set(null);
    this.changed.set(false);
    this.error.set(text);
  }

  // ── What the editor says ──

  @HostListener('window:message', ['$event'])
  onMessage(event: MessageEvent): void {
    const s = this.session();
    if (!s || event.origin !== s.address || event.source !== this.frame()?.nativeElement.contentWindow || typeof event.data !== 'string') return;
    let message: { MessageId?: unknown; Values?: Record<string, unknown> | unknown[] | null };
    try {
      message = JSON.parse(event.data) as typeof message;
    } catch {
      return;
    }
    const values = (message?.Values ?? {}) as Record<string, unknown>;
    switch (message?.MessageId) {
      case 'App_LoadingStatus':
        if (values['Status'] === 'Frame_Ready') this.say('Host_PostmessageReady');
        if (values['Status'] === 'Document_Loaded') {
          clearTimeout(this.slow);
          this.ready.set(true);
          void this.lookAgain();
          this.frame()?.nativeElement.focus();
        }
        if (values['Status'] === 'Failed') this.broken('The office server could not open this file. Download it to open it on your device.');
        break;
      case 'Doc_ModifiedStatus':
        // Whoever only looks is told too when others write
        if (!this.mayEdit()) break;
        clearTimeout(this.late);
        this.modified = values['Modified'] === true;
        if (this.modified) this.changed.set(true);
        // Undone until nothing was left, or saved and not stored: saving once more settles both
        else if (this.changed()) this.late = setTimeout(() => this.save(), STORED_WITHIN_MS);
        break;
      case 'Action_Save_Resp':
        if (values['success'] !== true) this.saved?.(false);
        break;
      // Our own server has the file and has answered with its new time
      case 'Doc_LastModifiedTime':
        if (!this.stored(String(values['LastModifiedTime'] ?? ''))) break;
        // Somebody else may have written more meanwhile. Alone, it is an earlier part of one's own text, and the rest comes after it.
        if (!this.modified || this.people().length > 1) this.saved?.(true);
        this.unsaved.set(false);
        if (this.modified) break;
        clearTimeout(this.late);
        this.changed.set(false);
        break;
      case 'Views_List':
        // One person can have the document open twice
        if (Array.isArray(message.Values)) this.people.set([...new Map((message.Values as Array<Record<string, unknown>>).map((v) => [String(v['UserId']), { id: String(v['UserId']), name: String(v['UserName']) }])).values()]);
        break;
      case 'UI_Close':
        void this.back();
        break;
    }
  }
  /** The editor comes back by itself when the rights were changed, and then shows what is allowed now. */
  private async lookAgain(): Promise<void> {
    const [id, session] = [this.id(), this.session()];
    const details = await this.state.client.getDetails(id).catch(() => null);
    if (!details || !session || session !== this.session()) return;
    this.mayEdit.set(details.mayEdit && session.writes);
    if (!this.mayEdit()) this.changed.set(false);
  }
  private stored(time: string): boolean {
    const [before, first] = [this.time, !this.time];
    this.time = time;
    return !first && time !== before;
  }
  private say(MessageId: string, Values: object | null = null): void {
    const s = this.session();
    if (s) this.frame()?.nativeElement.contentWindow?.postMessage(JSON.stringify({ MessageId, SendTime: Date.now(), Values }), s.address);
  }

  // ── Leaving ──

  /** Chromium closes a dialog at the third Escape, whatever the page says */
  again(): void {
    if (!this.leaving) this.box().nativeElement.showModal();
  }

  async back(): Promise<void> {
    if (!(await this.settled())) return;
    this.leaving = true;
    if (history.state?.navigationId > 1 && !this.refused) this.location.back();
    else this.toFolder();
  }
  anyway(): void {
    this.leaving = true;
    this.toFolder();
  }
  private toFolder(): void {
    void this.router.navigate(['/item', this.id()], { queryParams: { show: 'versions' }, replaceUrl: true });
  }
  /** Asked before any other way out, such as the button of the browser */
  async mayLeave(): Promise<boolean> {
    const ok = await this.settled();
    // The browser has gone back already, so another step back would be one too many
    if (!ok) this.refused = true;
    return ok;
  }
  private save(): void {
    this.say('Action_Save', { DontTerminateEdit: true, DontSaveIfUnmodified: false, Notify: true });
  }
  /** The office server saves by itself too, but only here the person can still do something when that fails. */
  private async settled(): Promise<boolean> {
    if (this.leaving || !this.changed() || !this.session()) return true;
    if (this.saving()) return false;
    this.saving.set(true);
    const ok = await new Promise<boolean>((resolve) => {
      const end = (answer: boolean) => {
        clearTimeout(timer);
        this.saved = null;
        resolve(answer);
      };
      const timer = setTimeout(() => end(false), SAVE_WITHIN_MS);
      this.saved = end;
      this.save();
    });
    this.saving.set(false);
    this.unsaved.set(!ok);
    return ok;
  }
  @HostListener('window:beforeunload', ['$event'])
  onUnload(event: Event): void {
    if (this.changed() && !this.leaving) event.preventDefault();
  }

  initials(name: string): string {
    return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('');
  }
}
