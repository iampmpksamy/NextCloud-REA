import { Component, DestroyRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink, RouterOutlet } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { Mailbox, MailChange, MailEnclosure, MailEntry, MailFolder, MailMessage, MailPlace, MailRole } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatFull } from '../../core/format';
import { type Place, TransfersService } from '../../core/transfers.service';
import { AskComponent } from '../files/ask.component';
import { PickDialogComponent } from '../files/pick-dialog.component';
import { folderName, hasOthers, nameOf, placeFrom, placeText, shortWhen } from './letters';
import { MailBodyComponent } from './mail-body.component';
import { MailService } from './mail.service';

const TABS: MailRole[] = ['inbox', 'sent', 'drafts'];
/** From here there is no way back. */
const FINAL: Array<MailRole | null> = ['trash', 'junk', 'drafts'];
const LOOK_EVERY_MS = 60_000;
const SEARCH_AFTER_MS = 500;

const signedOut = (err: unknown): boolean => err instanceof CloudApiError && err.statusCode === 401;

/** The mailboxes that were connected. Which folder and which mail is open stands in the address. */
@Component({
  selector: 'app-mail',
  standalone: true,
  imports: [FormsModule, RouterLink, RouterOutlet, DainasIconComponent, AskComponent, PickDialogComponent, MailBodyComponent],
  template: `
    @if (boxes()?.length === 0) {
      <div class="page-stack narrow">
        <h1>Mail</h1>
        <div class="surface-card stack">
          <p>Read and write with the mail address you already have. The mails stay with your provider.</p>
          <div><a class="btn btn-primary" routerLink="/settings/mail">Connect a mailbox</a></div>
        </div>
      </div>
    } @else {
      <div class="two-panes" [class.chosen]="place()">
        <div class="side">
          <div class="page-header">
            <h1>Mail</h1>
            <a class="btn btn-secondary square" aria-label="New message" title="New message" routerLink="/mail/new" queryParamsHandling="merge" [queryParams]="{ box: current()?.id, as: null, to: null }"><dainas-icon name="plus" [size]="18" /></a>
          </div>
          @if ((boxes()?.length ?? 0) > 1) {
            <select class="form-input" aria-label="Mailbox" [ngModel]="current()?.id" (ngModelChange)="go({ box: $event })">
              @for (b of boxes(); track b.id) { <option [value]="b.id">{{ b.address }}</option> }
            </select>
          }
          <div class="line">
            <div class="segment" role="group" aria-label="Folder">
              @for (f of tabs(); track f.id) { <button type="button" [attr.aria-pressed]="f.id === where()?.id" (click)="go({ folder: f.id })">{{ label(f) }}@if (f.role === 'inbox' && unseen()) { <span class="count" [attr.aria-label]="unseen() + ' unread'">{{ unseen() }}</span> }</button> }
            </div>
            <a routerLink="/settings/mail">Mailbox</a>
          </div>
          @if (others().length) {
            <select class="form-input" aria-label="Other folders" [ngModel]="isTab() ? '' : where()?.id" (ngModelChange)="$event && go({ folder: $event })">
              <option value="">Other folders</option>
              @for (f of others(); track f.id) { <option [value]="f.id">{{ label(f) }}</option> }
            </select>
          }
          <input type="search" class="form-input" aria-label="Search mail" placeholder="Search mail" autocomplete="off" maxlength="200" [ngModel]="words()" (ngModelChange)="look($event)" (keydown.enter)="look(words(), true)" />
          @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}@if (needsPassword()) { <a routerLink="/settings/mail">Open the settings</a> }</span><button type="button" class="btn btn-secondary btn-sm" (click)="start()">Try again</button></div> }
          <p class="note" role="status">{{ note() }}</p>
          @if (entries()?.length) {
            <ul class="side-list" aria-label="Mails">
              @for (m of entries(); track m.uid) {
                <li>
                  <a [attr.data-uid]="m.uid" [routerLink]="isDrafts() ? '/mail/new' : '/mail'" [queryParams]="link(m)" [attr.aria-current]="m.uid === place()?.uid ? 'true' : null" [class.unseen]="!m.seen">
                    <span class="first"><strong>{{ who(m) }}</strong><small>{{ short(m.date) }}</small></span>
                    <span class="subject">@if (!m.seen) { <span class="dot"></span><span class="sr-only">Unread: </span> }{{ m.subject || 'No subject' }}@if (m.flagged) { <dainas-icon name="star" [size]="14" [filled]="true" /><span class="sr-only"> starred</span> }</span>
                    <small class="preview">{{ m.preview }}</small>
                  </a>
                </li>
              }
              @if (more()) { <li><button type="button" class="btn btn-sm wide" [disabled]="busy()" (click)="older()">{{ busy() ? 'Loading…' : 'Show more' }}</button></li> }
            </ul>
          } @else if (!error()) {
            <p class="surface-card" role="status">{{ !entries() ? 'Loading…' : searched() ? 'No mail fits these words.' : 'There is nothing in this folder.' }}</p>
          }
        </div>

        <div class="main">
          @if (place()) { <div class="back"><a class="btn btn-secondary btn-sm" routerLink="/mail" queryParamsHandling="merge" [queryParams]="{ m: null }"><dainas-icon name="chevl" [size]="18" /> All mails</a></div> }
          @if (message(); as m) {
            <div class="head">
              <h2 id="mail-title" tabindex="-1">{{ m.subject || 'No subject' }}</h2>
              <div class="tools">
                @if (where()?.role !== 'archive') { <button type="button" class="icon-button" aria-label="Archive" title="Archive" [disabled]="busy()" (click)="put('archive')"><dainas-icon name="inbox" /></button> }
                <button type="button" class="icon-button" aria-label="Delete" title="Delete" [disabled]="busy()" (click)="isFinal() ? asking.set({ place: place()!, subject: m.subject }) : put('delete')"><dainas-icon name="trash" /></button>
                <button type="button" class="icon-button" [attr.aria-pressed]="m.flagged" aria-label="Star" title="Star" [disabled]="busy()" (click)="mark(m.flagged ? 'unflag' : 'flag')"><dainas-icon name="star" [filled]="m.flagged" /></button>
                <button type="button" class="icon-button" aria-label="Mark as unread" title="Mark as unread" [disabled]="busy()" (click)="unread()"><dainas-icon name="mail" /></button>
                <select class="form-input" aria-label="Move to" [disabled]="busy()" ngModel="" #to="ngModel" (ngModelChange)="$event && put('move', $event); to.reset('')">
                  <option value="">Move to…</option>
                  @for (f of targets(); track f.id) { <option [value]="f.id">{{ label(f) }}</option> }
                </select>
              </div>
            </div>
            @if (wrong()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ wrong() }}</span></div> }
            <div class="sender">
              <span class="avatar" aria-hidden="true">{{ letters(m) }}</span>
              <div>
                <strong>{{ name(m.from) }}</strong>
                <small>{{ m.from?.address ?? 'The address is missing' }}, to {{ people(m.to) || 'nobody named' }}</small>
                @if (m.cc.length) { <small>Cc {{ people(m.cc) }}</small> }
              </div>
              <small>{{ when(m.date) }}</small>
            </div>
            @if (m.simplified) { <div class="alert-banner" data-tone="warning"><span>The formatting of this mail is too much for this page. You see only its words.</span></div> }
            @if (m.remoteImages && !images()) {
              <div class="blocked"><dainas-icon name="info" /><span>Remote images are blocked so the sender cannot see that you opened this.</span><button type="button" [disabled]="busy()" (click)="showImages()">Show images</button></div>
            }
            <div class="paper"><app-mail-body [html]="m.html" (write)="writeTo($event)" /></div>
            @for (a of m.attachments; track a.part) {
              <div class="surface-card enclosure">
                <dainas-icon name="file" />
                <span>{{ a.name }}, {{ size(a.size) }}</span>
                <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Save ' + a.name + ' to files'" [disabled]="fetching()" (click)="saving.set(a)">Save to files</button>
                <a class="btn btn-sm" [href]="address(a)" [attr.aria-label]="'Download ' + a.name" download>Download</a>
              </div>
            }
            <div class="line actions">
              <a class="btn btn-primary" routerLink="/mail/new" queryParamsHandling="merge" [queryParams]="{ as: 'reply', to: null }"><dainas-icon name="arrowl" [size]="18" /> Reply</a>
              @if (several()) { <a class="btn btn-secondary" routerLink="/mail/new" queryParamsHandling="merge" [queryParams]="{ as: 'all', to: null }">Reply to all</a> }
              <a class="btn btn-secondary" routerLink="/mail/new" queryParamsHandling="merge" [queryParams]="{ as: 'forward', to: null }">Forward</a>
            </div>
          } @else {
            <p class="surface-card nobody" role="status">{{ wrong() ?? (place() ? 'Loading…' : 'Choose a mail from the list.') }}</p>
          }
        </div>
      </div>
      @if (asking(); as a) { <app-ask heading="Delete this mail for good?" [text]="'“' + (a.subject || 'No subject') + '” is not kept in the trash. Nobody can bring it back.'" action="Delete" [work]="erase" (closed)="asking.set(null)" /> }
      @if (saving(); as a) { <app-pick-dialog [heading]="'Save “' + a.name + '”'" (closed)="saving.set(null)" (place)="keep(a, $event)" /> }
    }
    <router-outlet />
  `,
  styles: [`
    h1, h2 { margin: 0; }
    .stack p { margin: 0; }
    .square { padding: 0.5rem; }
    .wide { width: 100%; }
    .line { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
    .line > a:not(.btn) { padding: 0.3rem 0.4rem; font-weight: 600; font-size: 0.9rem; text-decoration: none; }
    .count { margin-left: 0.35rem; padding: 0 0.35rem; border-radius: 999px; background: var(--dainas-accent-tint); color: var(--dainas-accent); font-size: 0.75rem; }
    .note { margin: 0; font-size: 0.85rem; color: var(--dainas-text-secondary); }
    .note:empty { display: none; }
    .side-list { max-height: calc(100vh - 330px); min-height: 12rem; }
    .side-list li { content-visibility: auto; contain-intrinsic-size: auto 88px; }
    .side-list a { display: flex; flex-direction: column; gap: 0.2rem; padding: 0.7rem 1rem; color: var(--dainas-text-primary); font-size: 0.9rem; text-decoration: none; }
    .side-list a:hover { background: var(--dainas-bg-hover); }
    .side-list a[aria-current] { background: var(--dainas-accent-tint); box-shadow: inset 3px 0 var(--dainas-accent); }
    .side-list a span, .preview { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .side-list strong { font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
    .unseen strong, .unseen .subject { font-weight: 700; }
    .first { display: flex; justify-content: space-between; gap: 0.5rem; }
    .dot { display: inline-block; width: 8px; height: 8px; margin-right: 0.4rem; border-radius: 50%; background: var(--dainas-accent); }
    .subject dainas-icon { margin-left: 0.3rem; vertical-align: -2px; color: var(--dainas-accent); }
    small { color: var(--dainas-text-secondary); }
    .main { display: flex; flex-direction: column; gap: 1rem; min-width: 0; }
    .head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 0.5rem 1rem; }
    h2 { flex: 1 1 14rem; font-size: 1.3rem; overflow-wrap: anywhere; }
    h2:focus { outline: none; }
    .tools { display: flex; align-items: center; gap: 0.15rem; }
    .tools select { width: auto; max-width: 9rem; margin-left: 0.3rem; padding: 0.35rem 0.5rem; font-size: 0.85rem; }
    .tools [aria-pressed='true'] { color: var(--dainas-accent); }
    .sender { display: flex; align-items: center; gap: 0.75rem; overflow-wrap: anywhere; }
    .sender div { display: flex; flex-direction: column; flex: 1; min-width: 0; }
    .avatar { display: grid; place-items: center; flex-shrink: 0; width: 40px; height: 40px; border-radius: 50%; background: var(--dainas-accent-tint); color: var(--dainas-accent); font-size: 0.8rem; font-weight: 700; }
    .blocked { display: flex; align-items: center; gap: 0.75rem; padding: 0.7rem 1rem; border-radius: var(--dainas-radius-md); background: var(--dainas-accent-tint); font-size: 0.9rem; }
    .blocked span { flex: 1; }
    .blocked dainas-icon { color: var(--dainas-accent); }
    .blocked button { padding: 0.3rem; border: 0; background: none; color: var(--dainas-accent); font: inherit; font-weight: 600; cursor: pointer; }
    .paper { padding: 1rem; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-md); background: #fff; }
    .enclosure { display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; padding: 0.7rem 1rem; }
    .enclosure span { flex: 1 1 10rem; min-width: 0; overflow-wrap: anywhere; }
    .enclosure dainas-icon { color: var(--dainas-accent); }
    .actions { justify-content: flex-start; }
    .back { display: none; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    @media (max-width: 860px) {
      .back { display: block; }
      .side-list { max-height: none; }
      .nobody { display: none; }
      .chosen .nobody { display: block; }
    }
  `]
})
export class MailComponent {
  private readonly state = inject(CloudStateService);
  private readonly service = inject(MailService);
  private readonly transfers = inject(TransfersService);
  private readonly router = inject(Router);
  /** From the address */
  readonly box = input<string>();
  readonly folder = input<string>();
  readonly m = input<string>();

  readonly boxes = signal<Mailbox[] | null>(null);
  readonly folders = signal<MailFolder[]>([]);
  readonly unseen = signal(0);
  readonly entries = signal<MailEntry[] | null>(null);
  readonly more = signal(false);
  readonly words = signal('');
  /** The words that the list belongs to */
  readonly searched = signal('');
  readonly message = signal<MailMessage | null>(null);
  readonly images = signal(false);
  readonly busy = signal(false);
  readonly fetching = signal(false);
  /** Which mail is asked about, whatever opens meanwhile */
  readonly asking = signal<{ place: MailPlace; subject: string } | null>(null);
  readonly saving = signal<MailEnclosure | null>(null);
  readonly error = signal<string | null>(null);
  readonly needsPassword = signal(false);
  readonly wrong = signal<string | null>(null);
  readonly note = signal('');
  private validity = 0;
  /** Where the focus goes when the mail that had it closes */
  private last: { uid: number; at: number } | null = null;
  private lists = 0;
  private opens = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  readonly current = computed(() => this.boxes()?.find((b) => b.id === this.box()) ?? this.boxes()?.[0]);
  readonly where = computed(() => this.folders().find((f) => f.id === this.folder()) ?? this.folders().find((f) => f.role === 'inbox') ?? this.folders()[0]);
  readonly tabs = computed(() => TABS.map((role) => this.folders().find((f) => f.role === role)).filter((f) => f !== undefined));
  readonly isTab = computed(() => this.tabs().some((f) => f.id === this.where()?.id));
  readonly others = computed(() => this.folders().filter((f) => !this.tabs().includes(f)));
  readonly targets = computed(() => this.folders().filter((f) => f.id !== this.where()?.id && f.role !== 'drafts'));
  readonly isDrafts = computed(() => this.where()?.role === 'drafts');
  readonly isFinal = computed(() => FINAL.includes(this.where()?.role ?? null));
  /** Drafts open in the form and not beside the list. */
  readonly place = computed(() => {
    const folder = this.where();
    return folder && folder.role !== 'drafts' && this.m() ? placeFrom(folder.id, this.m()!) : null;
  }, { equal: (a, b) => a?.folder === b?.folder && a?.validity === b?.validity && a?.uid === b?.uid });
  readonly several = computed(() => !!this.message() && hasOthers(this.message()!, this.current()?.address ?? ''));

  readonly label = folderName;
  readonly name = nameOf;
  readonly short = (iso: string) => shortWhen(iso);
  readonly when = formatFull;
  readonly size = formatBytes;

  constructor() {
    void this.start();
    effect(() => {
      const box = this.current()?.id;
      untracked(() => {
        // Those of another mailbox can have the same names
        this.folders.set([]);
        if (box) void this.loadFolders(box);
      });
    });
    // Its own signal: another list with the same folder in it begins nothing anew
    const where = computed(() => this.where()?.id);
    effect(() => {
      const [box, folder] = [this.current()?.id, where()];
      untracked(() => {
        // What is still on its way belongs to another list
        this.lists += 1;
        clearTimeout(this.timer);
        this.entries.set(null);
        this.more.set(false);
        this.words.set('');
        this.searched.set('');
        if (box && folder) void this.load();
      });
    });
    effect(() => {
      const place = this.place();
      untracked(() => {
        this.asking.set(null);
        this.saving.set(null);
        void this.open(place);
        if (place) this.last = { uid: place.uid, at: this.entries()?.findIndex((m) => m.uid === place.uid) ?? -1 };
        else if (this.last) this.focusList();
      });
    });
    let seen = this.service.changed();
    effect(() => {
      const now = this.service.changed();
      if (now === seen) return;
      seen = now;
      untracked(() => void this.refresh());
    });
    const look = () => document.visibilityState === 'visible' && void this.refresh(true);
    const every = setInterval(look, LOOK_EVERY_MS);
    document.addEventListener('visibilitychange', look);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(every);
      clearTimeout(this.timer);
      document.removeEventListener('visibilitychange', look);
    });
  }

  go(to: { box: string } | { folder: string }): void {
    this.note.set('');
    void this.router.navigate(['/mail'], { queryParams: { box: this.current()?.id, ...to } });
  }
  link(m: MailEntry): Record<string, string | null | undefined> {
    return { box: this.current()?.id, folder: this.where()?.id, m: placeText({ folder: '', validity: this.validity, uid: m.uid }), as: this.isDrafts() ? 'draft' : null };
  }
  who(m: MailEntry): string {
    if (['sent', 'drafts'].includes(this.where()?.role ?? '')) return m.to.length ? `To ${m.to.map(nameOf).join(', ')}` : 'No recipient yet';
    return nameOf(m.from);
  }
  people(all: MailMessage['to']): string {
    const own = this.current()?.address.toLowerCase();
    return all.map((p) => (p.address.toLowerCase() === own ? 'you' : nameOf(p))).join(', ');
  }
  letters(m: MailMessage): string {
    return nameOf(m.from).split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join('');
  }

  // ── Loading ──

  async start(): Promise<void> {
    this.error.set(null);
    try {
      const boxes = await this.state.client.listMailboxes();
      const same = this.current()?.id;
      this.boxes.set(boxes);
      if (same && same === this.current()?.id) {
        await this.loadFolders(same);
        await this.load();
      }
    } catch (err) {
      this.fail(err);
    }
  }
  private fail(err: unknown): void {
    this.error.set(this.state.errorText(err));
    this.needsPassword.set(err instanceof CloudApiError && ['MAIL_PASSWORD_NEEDED', 'MAIL_SIGN_IN_REFUSED'].includes(err.code));
  }

  private async loadFolders(box: string, unasked = false): Promise<void> {
    try {
      const { folders, unseen } = await this.state.client.mailFolders(box, unasked);
      if (box !== this.current()?.id) return;
      // The list is not loaded anew because of the same folders
      if (JSON.stringify(folders) !== JSON.stringify(this.folders())) this.folders.set(folders);
      this.unseen.set(unseen);
    } catch (err) {
      if (box !== this.current()?.id || (unasked && signedOut(err))) return;
      this.folders.set([]);
      this.fail(err);
    }
  }

  /** `quietly`: what was loaded further down stays. `unasked`: nobody has done anything for it. */
  async load(quietly = false, unasked = false): Promise<void> {
    const [box, folder, search] = [this.current()?.id, this.where()?.id, this.words().trim()];
    if (!box || !folder) return;
    const request = (this.lists += 1);
    try {
      const list = await this.state.client.listMail(box, folder, { search, quietly: unasked });
      if (request !== this.lists) return;
      // What was loaded further down stays
      const last = list.messages.at(-1)?.uid ?? 0;
      const older = quietly && list.more && search === this.searched() && this.validity === list.validity ? (this.entries() ?? []).filter((m) => m.uid < last) : [];
      this.validity = list.validity;
      this.entries.set([...list.messages, ...older]);
      if (!older.length) this.more.set(list.more);
      this.searched.set(search);
      this.error.set(null);
      this.needsPassword.set(false);
    } catch (err) {
      if (request === this.lists && !(unasked && signedOut(err))) this.fail(err);
    }
  }
  async refresh(unasked = false): Promise<void> {
    const box = this.current()?.id;
    if (!box || this.busy()) return;
    await this.loadFolders(box, unasked);
    await this.load(true, unasked);
  }
  async older(): Promise<void> {
    const [box, folder, last] = [this.current()?.id, this.where()?.id, this.entries()?.at(-1)];
    if (!box || !folder || !last) return;
    const request = (this.lists += 1);
    this.busy.set(true);
    try {
      const list = await this.state.client.listMail(box, folder, { search: this.searched(), before: last.uid, validity: this.validity });
      if (request !== this.lists) return;
      this.entries.update((all) => [...(all ?? []), ...list.messages]);
      this.more.set(list.more);
    } catch (err) {
      if (request !== this.lists) return;
      // The provider has numbered everything anew
      if (err instanceof CloudApiError && err.code === 'FOLDER_CHANGED') return void this.load();
      this.fail(err);
    } finally {
      this.busy.set(false);
    }
  }
  /** Every search goes to the provider, so it waits until nobody types any more. */
  look(words: string, now = false): void {
    this.words.set(words);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void (words.trim() !== this.searched() && this.load()), now ? 0 : SEARCH_AFTER_MS);
  }

  private async open(place: MailPlace | null, images = false): Promise<void> {
    const request = (this.opens += 1);
    const box = this.current()?.id;
    this.wrong.set(null);
    if (!images) {
      this.message.set(null);
      this.images.set(false);
    }
    if (!place || !box) return;
    try {
      const message = await this.state.client.readMail(box, place, images);
      if (request !== this.opens) return;
      this.message.set(message);
      this.images.set(images);
      if (images) return;
      setTimeout(() => document.getElementById('mail-title')?.focus({ preventScroll: true }));
      if (!message.seen) await this.change(place, 'seen').then(() => this.show(place.uid, { seen: true }), () => undefined);
    } catch (err) {
      if (request === this.opens) this.wrong.set(this.state.errorText(err));
    }
  }
  async showImages(): Promise<void> {
    this.busy.set(true);
    await this.open(this.place(), true);
    this.busy.set(false);
  }

  // ── Changing ──

  private change(place: MailPlace, action: MailChange['action'], to?: string): Promise<{ erased: boolean }> {
    return this.state.client.changeMail(this.current()!.id, { folder: place.folder, validity: place.validity, uids: [place.uid], action, ...(to ? { to } : {}) });
  }
  /** In the list and beside it */
  private show(uid: number, what: { seen?: boolean; flagged?: boolean }): void {
    const before = this.entries()?.find((m) => m.uid === uid);
    if (before && what.seen !== undefined && before.seen !== what.seen && this.where()?.role === 'inbox') this.unseen.update((n) => Math.max(0, n + (what.seen ? -1 : 1)));
    this.entries.update((all) => all?.map((m) => (m.uid === uid ? { ...m, ...what } : m)) ?? null);
    if (this.place()?.uid === uid) this.message.update((m) => (m ? { ...m, ...what } : m));
  }
  async mark(action: 'flag' | 'unflag'): Promise<void> {
    const place = this.place()!;
    await this.doing(async () => {
      await this.change(place, action);
      if (this.inList(place)) this.show(place.uid, { flagged: action === 'flag' });
    });
  }
  async unread(): Promise<void> {
    const place = this.place()!;
    await this.doing(async () => {
      await this.change(place, 'unseen');
      if (!this.still(place)) return;
      this.show(place.uid, { seen: false });
      await this.router.navigate(['/mail'], { queryParamsHandling: 'merge', queryParams: { m: null } });
    });
  }
  async put(action: 'archive' | 'delete' | 'move', to?: string): Promise<void> {
    const place = this.place()!;
    await this.doing(async () => {
      const { erased } = await this.change(place, action, to);
      const target = action === 'move' ? folderName(this.folders().find((f) => f.id === to)!) : action === 'archive' ? 'Archive' : 'Trash';
      await this.gone(place, erased ? 'Deleted.' : `Moved to “${target}”.`);
    });
  }
  readonly erase = async (): Promise<string | null> => {
    const { place } = this.asking()!;
    try {
      await this.change(place, 'delete');
      setTimeout(() => void this.gone(place, 'Deleted.'));
      return null;
    } catch (err) {
      return this.state.errorText(err);
    }
  };
  private async doing(work: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.wrong.set(null);
    this.note.set('');
    try {
      await work();
    } catch (err) {
      this.wrong.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
  /** The list still shows the folder of this mail. */
  private inList(place: MailPlace): boolean {
    return place.folder === this.where()?.id && place.validity === this.validity;
  }
  /** This mail is still the one that is open. */
  private still(place: MailPlace): boolean {
    const now = this.place();
    return this.inList(place) && now?.uid === place.uid && now.validity === place.validity;
  }
  /** Goes on with the next mail of the list, unless the person has gone somewhere else meanwhile. */
  private async gone(place: MailPlace, note: string): Promise<void> {
    this.note.set(note);
    if (!this.inList(place)) return;
    const open = this.still(place);
    const all = this.entries() ?? [];
    const at = all.findIndex((m) => m.uid === place.uid);
    if (at >= 0 && !all[at]!.seen) this.show(place.uid, { seen: true });
    const next = at >= 0 && !matchMedia('(max-width: 860px)').matches ? (all[at + 1] ?? all[at - 1]) : undefined;
    this.entries.set(all.filter((m) => m.uid !== place.uid));
    if (open) await this.router.navigate(['/mail'], { queryParamsHandling: 'merge', queryParams: { m: next ? placeText({ ...place, uid: next.uid }) : null } });
    // Folders can be new, for example the first archive
    await this.loadFolders(this.current()!.id);
  }

  /** Back from a mail to the list: to the entry of this mail, or to the one that is in its place now. */
  private focusList(): void {
    const { uid, at } = this.last!;
    this.last = null;
    setTimeout(() => {
      if (document.activeElement !== document.body) return;
      const all = [...document.querySelectorAll<HTMLElement>('.side-list a[data-uid]')];
      const next = all.find((a) => a.dataset['uid'] === String(uid)) ?? all[Math.min(Math.max(at, 0), all.length - 1)];
      (next ?? document.querySelector<HTMLElement>('input[aria-label="Search mail"]'))?.focus();
    });
  }

  // ── Attachments ──

  address(a: MailEnclosure): string {
    return this.state.client.mailPartUrl(this.current()!.id, this.place()!, a.part);
  }
  async keep(a: MailEnclosure, to: Place): Promise<void> {
    const [box, place] = [this.current()!.id, this.place()!];
    this.saving.set(null);
    this.fetching.set(true);
    this.wrong.set(null);
    try {
      const data = await this.state.client.readMailPart(box, place, a.part);
      this.transfers.add([new File([data], a.name, { type: a.type })], to);
    } catch (err) {
      this.wrong.set(`“${a.name}” was not saved. ${this.state.errorText(err)}`);
    } finally {
      this.fetching.set(false);
    }
  }
  writeTo(address: string): void {
    void this.router.navigate(['/mail/new'], { queryParamsHandling: 'merge', queryParams: { to: address, as: null } });
  }
}

