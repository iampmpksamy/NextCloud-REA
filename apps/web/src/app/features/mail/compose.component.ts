import { Location } from '@angular/common';
import { Component, DestroyRef, HostListener, type OnInit, effect, computed, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { CloudApiError, newId } from '@dainas/cloud-sdk';
import type { FileItem, Mailbox, MailAttached, MailLetter, MailPlace, MailSending } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatTime } from '../../core/format';
import { AskComponent } from '../files/ask.component';
import { DialogComponent } from '../files/dialog.component';
import { PickDialogComponent } from '../files/pick-dialog.component';
import { answer, draftFrom, draftText, emptyLetter, placeFrom } from './letters';
import { MailService } from './mail.service';

const SAVE_AFTER_MS = 2500;
const TRY_AGAIN_AFTER_MS = 5000;
const MOST_BYTES = 25 * 1024 * 1024;
type Field = 'to' | 'cc' | 'bcc' | 'subject' | 'text';

/** Writes a mail. What is written goes into the folder for drafts by itself, so it is there on every device. */
@Component({
  selector: 'app-compose',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, AskComponent, DialogComponent, PickDialogComponent],
  template: `
    <app-dialog [heading]="heading()" [wide]="true" [locked]="busy()" [unsaved]="unsaved" (closed)="leave(true)">
      @if (letter(); as l) {
        <!-- No button that submits: Enter in a field must not send anything -->
        <form (submit)="$event.preventDefault()" novalidate>
          <div class="form-field">
            <label for="mail-from">From</label>
            <select id="mail-from" name="from" class="form-input" [ngModel]="from()" (ngModelChange)="change($event)" [disabled]="tied() || busy()">
              @for (b of boxes(); track b.id) { <option [value]="b.id">{{ b.name ? b.name + ' <' + b.address + '>' : b.address }}</option> }
            </select>
            @if (tied() && boxes().length > 1) { <span class="field-hint">The attachments lie in this mailbox, so the sender stays the same.</span> }
          </div>
          <div class="form-field">
            <div class="line"><label for="mail-to">To</label>@if (!copies()) { <button type="button" class="link" (click)="copies.set(true)">Cc and Bcc</button> }</div>
            <input id="mail-to" name="to" type="text" inputmode="email" class="form-input" autocomplete="off" autocapitalize="off" spellcheck="false" [ngModel]="l.to" [readonly]="busy()" (ngModelChange)="set('to', $event)" aria-describedby="mail-to-hint" />
            <span class="field-hint" id="mail-to-hint">Put a comma between several addresses.</span>
          </div>
          @if (copies()) {
            <div class="field-pair">
              <div class="form-field"><label for="mail-cc">Cc</label><input id="mail-cc" name="cc" type="text" inputmode="email" class="form-input" autocomplete="off" autocapitalize="off" spellcheck="false" [ngModel]="l.cc" [readonly]="busy()" (ngModelChange)="set('cc', $event)" /></div>
              <div class="form-field"><label for="mail-bcc">Bcc, hidden from the others</label><input id="mail-bcc" name="bcc" type="text" inputmode="email" class="form-input" autocomplete="off" autocapitalize="off" spellcheck="false" [ngModel]="l.bcc" [readonly]="busy()" (ngModelChange)="set('bcc', $event)" /></div>
            </div>
          }
          <div class="form-field">
            <label for="mail-subject">Subject</label>
            <input id="mail-subject" name="subject" type="text" class="form-input" autocomplete="off" maxlength="500" [ngModel]="l.subject" [readonly]="busy()" (ngModelChange)="set('subject', $event)" />
          </div>
          <textarea id="mail-text" name="text" class="form-input" aria-label="Message" rows="10" [ngModel]="l.text" [readonly]="busy()" (ngModelChange)="set('text', $event)"></textarea>
          @if (l.attachments.length) {
            <ul class="rows" aria-label="Attachments">
              @for (a of l.attachments; track a) {
                <li><dainas-icon name="paperclip" [size]="18" /><span class="text">{{ a.name }}, {{ size(a.size) }}</span><button type="button" class="icon-button" [attr.aria-label]="'Remove ' + a.name" title="Remove" [disabled]="busy()" (click)="remove(a)"><dainas-icon name="close" [size]="18" /></button></li>
              }
            </ul>
            @if (tooLarge()) { <div class="alert-banner" data-tone="warning"><span>The attachments are larger than 25 MB together. Share a link to the files instead.</span></div> }
          }
          @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
          @if (conflict()) {
            <div class="alert-banner" data-tone="warning" role="alert">
              <span>This draft was changed in another window or program meanwhile. Both texts are still there.</span>
              <button type="button" class="btn btn-secondary btn-sm" (click)="apart()">Keep mine as a draft of its own</button>
              <button type="button" class="btn btn-secondary btn-sm" (click)="leave(true)">Drop mine</button>
            </div>
          }
          <div class="line">
            <div class="line">
              <button type="button" class="btn btn-primary" [disabled]="busy() || conflict()" (click)="send()"><dainas-icon name="send" [size]="18" /> Send</button>
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="picking.set(true)"><dainas-icon name="paperclip" [size]="18" /> Attach from files</button>
            </div>
            <small role="status">{{ status() }}</small>
            <div class="line">
              <button type="button" class="btn btn-secondary" [disabled]="busy() || conflict()" (click)="(stored() || unsaved()) ? asking.set(true) : leave()">Discard</button>
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="close()">Close</button>
            </div>
          </div>
        </form>
      } @else if (error()) {
        <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        <div class="dialog-actions"><button type="button" class="btn btn-secondary" (click)="leave()">Close</button></div>
      } @else { <p>Loading…</p> }
    </app-dialog>
    @if (picking()) { <app-pick-dialog heading="Attach from files" [files]="true" (closed)="picking.set(false)" (chosen)="attach($event)" /> }
    @if (empty()) { <app-ask heading="Send an empty mail?" text="It has neither a subject nor a text." action="Send" [work]="sendEmpty" (closed)="empty.set(false)" /> }
    @if (asking()) { <app-ask heading="Discard this draft?" text="What you wrote is gone for good." action="Discard" [work]="discard" (closed)="asking.set(false)" /> }
  `,
  styles: [`
    form { display: flex; flex-direction: column; gap: 0.9rem; }
    .line { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }
    textarea { min-height: 12rem; line-height: 1.5; resize: vertical; }
    .rows { margin: 0; padding: 0 0.75rem; list-style: none; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-sm); }
    .rows li { padding: 0.3rem 0; }
    small { color: var(--dainas-text-secondary); }
    .link { padding: 0 0.2rem; border: 0; background: none; color: var(--dainas-accent); font: inherit; font-size: 0.85rem; font-weight: 600; cursor: pointer; }
  `]
})
export class ComposeComponent implements OnInit {
  private readonly state = inject(CloudStateService);
  private readonly service = inject(MailService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  /** From the address: the mail that is answered, forwarded or continued */
  readonly box = input<string>();
  readonly folder = input<string>();
  readonly m = input<string>();
  readonly as = input<string>();
  readonly to = input<string>();
  /** The draft that this form has stored, so that it opens again when the page is loaded anew */
  readonly draft = input<string>();
  /** A mail that was called back */
  readonly back = input<string>();

  readonly boxes = signal<Mailbox[]>([]);
  readonly from = signal('');
  readonly letter = signal<MailLetter | null>(null);
  readonly copies = signal(false);
  readonly busy = signal(false);
  readonly picking = signal(false);
  readonly asking = signal(false);
  readonly error = signal<string | null>(null);
  readonly status = signal('');
  /** Where the draft lies, once there is one */
  readonly stored = signal<MailPlace | null>(null);
  readonly empty = signal(false);
  /** The same draft was changed somewhere else. Nothing is stored until the person has decided. */
  readonly conflict = signal(false);
  private readonly kind = signal('');
  private readonly dirty = signal(false);
  /** Counts what was typed, so that a stored text is not taken for the newest one. */
  private typed = 0;
  private saving: Promise<boolean> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private wait = TRY_AGAIN_AFTER_MS;
  /** See `MailLetter.form` */
  private form = newId();
  /** Nobody knows whether the server has taken this mail for sending. */
  private unsure = false;
  /** A draft may lie in this mailbox of which no answer told. */
  private tried = false;
  /** Drafts in the mailboxes from which the sender was changed */
  private old: Array<{ box: string } & Draft> = [];
  /** Runs while the server is asked to send. */
  private leaving: Promise<void> | null = null;
  /** A mail that was called back waits for this form. */
  private awaited = false;
  /** The page is about to go: its address belongs to the next one already. */
  private going = false;
  private opened: string | undefined;
  private started = false;
  /** Nothing more is stored: it was sent or thrown away. */
  private done = false;

  readonly size = formatBytes;
  readonly tied = computed(() => this.letter()?.attachments.some((a) => a.mail) ?? false);
  readonly tooLarge = computed(() => (this.letter()?.attachments ?? []).reduce((n, a) => n + a.size, 0) > MOST_BYTES);
  readonly heading = computed(() => ({ reply: 'Reply', all: 'Reply to all', forward: 'Forward', draft: 'Draft' })[this.kind()] ?? 'New message');
  readonly unsaved = (): boolean => this.dirty() && !this.done;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      // A draft has another number by now
      this.service.tell();
    });
    // Called back while another mail is being written
    effect(() => {
      const back = this.back();
      if (this.started && back && back !== this.opened) untracked(() => void this.instead());
    });
  }

  async ngOnInit(): Promise<void> {
    this.started = true;
    await this.load();
  }

  private async instead(): Promise<void> {
    this.opened = this.back();
    clearTimeout(this.timer);
    // First it has to be known what becomes of the mail that is here now
    this.awaited = true;
    const sending = this.leaving;
    await sending;
    this.awaited = false;
    if (sending && !this.done) {
      this.error.update((e) => `${e ?? 'This mail was not sent.'} The mail that you called back lies among the drafts.`);
      return;
    }
    if (!this.done && !(await this.mayLeave())) {
      this.error.set('The mail that you called back lies among the drafts. This one could not be saved, so it stays open.');
      return;
    }
    this.going = false;
    this.letter.set(null);
    this.stored.set(null);
    for (const s of [this.dirty, this.conflict, this.busy, this.picking, this.asking, this.empty]) s.set(false);
    this.error.set(null);
    this.status.set('');
    [this.done, this.unsure, this.tried, this.old, this.form] = [false, false, false, [], newId()];
    await this.load();
  }

  private async load(): Promise<void> {
    this.opened = this.back();
    const back = this.opened ? this.service.takeBack(this.opened) : null;
    const again = draftFrom(this.draft());
    try {
      const boxes = await this.state.client.listMailboxes();
      if (!boxes.length) return void this.router.navigate(['/settings/mail']);
      const wanted = back?.box ?? again?.box ?? this.box();
      const box = boxes.find((b) => b.id === wanted) ?? boxes[0]!;
      this.boxes.set(boxes);
      this.from.set(box.id);
      let letter = back?.letter ?? { ...emptyLetter(), ...mailto(this.to() ?? '') };
      const kind = back || again ? 'draft' : (this.as() ?? '');
      const place = again?.place ?? (this.folder() && this.m() ? placeFrom(this.folder()!, this.m()!) : null);
      if (!back && place && box.id === wanted && ['reply', 'all', 'forward', 'draft'].includes(kind)) {
        const message = await this.state.client.readMail(box.id, place);
        if (kind !== 'draft') letter = answer(message, place, kind as 'reply' | 'all' | 'forward', box.address);
        else if (message.draft) {
          letter = message.draft;
          this.stored.set(place);
        }
      }
      this.kind.set(kind);
      this.copies.set(!!(letter.cc || letter.bcc));
      this.letter.set(letter);
      if (back) {
        this.stored.set(back.place);
        this.form = back.form ?? this.form;
        this.tried = true;
      }
      setTimeout(() => {
        const field = document.getElementById(letter.to ? 'mail-text' : 'mail-to') as HTMLTextAreaElement | null;
        field?.focus();
        // Above what is quoted
        if (letter.to) field?.setSelectionRange(0, 0);
      });
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }

  // ── Writing ──

  set(field: Field, value: string): void {
    this.letter.update((l) => ({ ...l!, [field]: value }));
    this.touch();
  }
  attach(files: FileItem[]): void {
    this.picking.set(false);
    this.letter.update((l) => ({ ...l!, attachments: [...l!.attachments, ...files.filter((f) => !l!.attachments.some((a) => a.file === f.id)).map((f) => ({ file: f.id, name: f.name, size: f.size }))] }));
    this.touch();
  }
  remove(a: MailAttached): void {
    this.letter.update((l) => ({ ...l!, attachments: l!.attachments.filter((x) => x !== a) }));
    this.touch();
  }
  private touch(): void {
    this.typed += 1;
    this.dirty.set(true);
    this.status.set('');
    this.later(SAVE_AFTER_MS);
  }
  private later(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), ms);
  }

  /** Another mailbox: the draft moves there. */
  async change(box: string): Promise<void> {
    clearTimeout(this.timer);
    this.busy.set(true);
    await this.saving;
    const last = this.here();
    if (last.place || last.tried) this.old.push({ box: this.from(), ...last });
    // Back to one where a draft still lies
    const own = this.old.find((o) => o.box === box);
    this.old = this.old.filter((o) => o !== own);
    this.stored.set(own?.place ?? null);
    this.tried = own?.tried ?? false;
    this.from.set(box);
    // The mail that is answered lies in the other mailbox
    this.letter.update((l) => ({ ...l!, answers: null, replaces: own?.replaces ?? null }));
    this.conflict.set(false);
    this.busy.set(false);
    this.touch();
    await this.save();
  }
  /** Only once the draft lies in its new mailbox */
  private async tidy(): Promise<void> {
    const old = this.old;
    this.old = [];
    for (const o of old) await this.erase(o.box, o).catch(() => undefined);
  }
  private here(): Draft {
    const l = this.letter()!;
    return { id: l.id, place: this.stored(), replaces: l.replaces, tried: this.tried };
  }
  private async erase(box: string, { id, place, replaces, tried }: Draft): Promise<void> {
    // One of another program has no number of ours yet
    if (replaces) await this.state.client.changeMail(box, { folder: replaces.folder, validity: replaces.validity, uids: [replaces.uid], action: 'delete' });
    if (tried || (place && !replaces)) await this.state.client.discardMailDraft(box, { id, form: this.form, known: replaces ? null : place });
  }
  /** Both texts stay: this one becomes another draft. */
  async apart(): Promise<void> {
    this.another();
    this.conflict.set(false);
    this.touch();
    await this.save();
  }
  private another(): void {
    this.letter.update((l) => ({ ...l!, id: newId(), replaces: null }));
    this.stored.set(null);
    this.tried = false;
  }

  // ── Storing ──

  private save(): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.saving) return this.saving.then(() => (this.dirty() && !this.done ? this.save() : !this.dirty()));
    this.saving = this.store().finally(() => (this.saving = null));
    return this.saving;
  }
  private async store(): Promise<boolean> {
    const letter = this.letter();
    if (!letter || !this.dirty() || this.done) return true;
    if (this.conflict()) return false;
    const typed = this.typed;
    this.status.set('Saving…');
    const tried = this.tried;
    this.tried = true;
    try {
      const { place, attachments, savedAt } = await this.state.client.saveMailDraft(this.from(), this.complete(letter));
      this.stored.set(place);
      this.moved(letter, attachments);
      if (typed === this.typed) this.dirty.set(false);
      this.wait = TRY_AGAIN_AFTER_MS;
      this.status.set(this.dirty() ? '' : `Draft saved ${formatTime(new Date(savedAt))}`);
      this.remember(place);
      await this.tidy();
      return !this.dirty();
    } catch (err) {
      if (err instanceof CloudApiError && err.statusCode < 500) this.tried = tried;
      if (err instanceof CloudApiError && err.code === 'DRAFT_CHANGED') {
        this.status.set('');
        this.conflict.set(true);
        return false;
      }
      this.status.set(`Draft not saved. ${this.state.errorText(err)}`);
      // What the server has refused stays refused. Otherwise it is tried again, less and less often.
      if (!this.done && !(err instanceof CloudApiError && err.statusCode < 500)) {
        this.later(this.wait);
        this.wait = Math.min(this.wait * 2, 60_000);
      }
      return false;
    }
  }
  private complete(letter: MailLetter): MailLetter {
    return { ...letter, form: this.form, known: this.stored() };
  }
  /** Loading the page anew opens the draft as it is now. */
  private remember(place: MailPlace): void {
    if (this.going || this.done) return;
    const url = this.router.createUrlTree(['/mail/new'], { queryParamsHandling: 'merge', queryParams: { draft: draftText(this.from(), place), back: null } });
    this.location.replaceState(this.router.serializeUrl(url), '', history.state);
  }
  /** What lay in the old draft lies in the new one now. What was added or removed meanwhile stays so. */
  private moved(sent: MailLetter, now: MailAttached[]): void {
    const left = [...now];
    const next = new Map<MailAttached, MailAttached>();
    for (const a of sent.attachments) {
      const at = left.findIndex((n) => n.name === a.name && n.size === a.size && n.file === a.file);
      if (at >= 0) next.set(a, left.splice(at, 1)[0]!);
    }
    this.letter.update((l) => ({ ...l!, replaces: null, attachments: l!.attachments.map((a) => next.get(a) ?? a) }));
  }

  // ── Leaving ──

  async send(): Promise<void> {
    if (this.busy()) return;
    const l = this.letter()!;
    if (!l.subject.trim() && !l.text.trim() && !l.attachments.length) return this.empty.set(true);
    await this.sendNow();
  }
  readonly sendEmpty = (): Promise<null> => {
    setTimeout(() => void this.sendNow());
    return Promise.resolve(null);
  };
  private sendNow(): Promise<void> {
    return (this.leaving ??= this.hand().finally(() => (this.leaving = null)));
  }
  private async hand(): Promise<void> {
    clearTimeout(this.timer);
    this.error.set(null);
    this.busy.set(true);
    await this.saving;
    try {
      await this.deliver();
    } catch (err) {
      await this.notSent(err, true);
    }
    if (!this.done) this.busy.set(false);
  }
  private async deliver(): Promise<void> {
    const letter = this.letter()!;
    // Who sends it again has read how the last time ended
    if (this.service.ended(letter.id)) await this.service.heard(letter.id);
    this.tried = true;
    const { sending, attachments, place } = await this.state.client.sendMail(this.from(), this.complete(letter));
    if (attachments) this.moved(letter, attachments);
    this.left(sending, place ?? this.stored());
  }
  private left(sending: MailSending, place: MailPlace | null): void {
    this.done = true;
    this.service.follow({ box: this.from(), letter: this.letter()!, place, form: this.form }, sending);
    void this.tidy();
    if (!this.awaited) this.leave();
  }
  /** An error does not always mean that the mail stays here: the answer can be lost on its way back. */
  private async notSent(err: unknown, again: boolean): Promise<void> {
    const code = err instanceof CloudApiError ? err.code : '';
    if (code === 'DRAFT_CHANGED') return this.conflict.set(true);
    const other = code === 'MAIL_OTHER_TEXT';
    if (err instanceof CloudApiError && err.statusCode < 500 && !other) return this.error.set(this.state.errorText(err));
    const id = this.letter()!.id;
    try {
      const open = (await this.state.client.openMailSendings()).find((s) => s.id === id);
      const sending = open?.sending ?? (await this.became(id));
      this.unsure = false;
      if (!sending || sending.state === 'failed' || sending.state === 'cancelled') return this.error.set(this.state.errorText(err));
      if (!other) return this.left(sending, open?.about.place ?? this.stored());
      // What is on its way is an earlier form of this text
      if (again && (await this.state.client.callBackMail(id)).state === 'cancelled') return await this.deliver();
      this.another();
      this.touch();
      this.error.set('An earlier form of this mail has left already, or may have. Press “Send” again to send this one too, as another mail.');
    } catch (later) {
      this.unsure = true;
      this.error.set(`${this.state.errorText(later)} This mail may be on its way all the same. Press “Send” again to find out.`);
    }
  }
  /** Nothing if the server has never heard of it */
  private async became(id: string): Promise<MailSending | null> {
    try {
      return (await this.state.client.mailSending(id)).sending;
    } catch (err) {
      if (err instanceof CloudApiError && err.statusCode === 404) return null;
      throw err;
    }
  }
  async close(): Promise<void> {
    if (await this.mayLeave()) this.leave();
    else this.error.set('The draft could not be saved. Your text is still here. Discard it, or try again.');
  }
  /** Asked by the router too, for example before going back */
  async mayLeave(): Promise<boolean> {
    if (this.done || (!this.dirty() && !this.saving)) return true;
    this.going = true;
    const saved = await this.save();
    this.going = saved;
    return saved;
  }
  /** `anyway`: the question whether to throw away what is not saved has been answered. */
  leave(anyway = false): void {
    if (anyway) this.done = true;
    clearTimeout(this.timer);
    void this.router.navigate(['/mail'], { queryParamsHandling: 'merge', queryParams: { as: null, to: null, draft: null, back: null, ...(this.as() === 'draft' ? { m: null } : {}) } });
  }
  readonly discard = async (): Promise<string | null> => {
    clearTimeout(this.timer);
    this.done = true;
    await this.saving;
    try {
      if (this.unsure) {
        const became = await this.became(this.letter()!.id);
        const now = became?.state === 'waiting' ? await this.state.client.callBackMail(this.letter()!.id) : became;
        if (now && now.state !== 'cancelled' && now.state !== 'failed') {
          this.done = false;
          return 'This mail has left already, or is just leaving.';
        }
      }
      await this.erase(this.from(), this.here());
      void this.tidy();
      setTimeout(() => this.leave());
      return null;
    } catch (err) {
      this.done = false;
      if (err instanceof CloudApiError && err.code === 'DRAFT_CHANGED') this.conflict.set(true);
      return this.state.errorText(err);
    }
  };

  @HostListener('window:online')
  onOnline(): void {
    if (this.dirty() && !this.done && this.status().startsWith('Draft not saved')) void this.save();
  }
  @HostListener('window:beforeunload', ['$event'])
  onUnload(event: Event): void {
    if (this.unsaved()) event.preventDefault();
  }
}

/** What lies, or may lie, in a mailbox */
interface Draft {
  id: string;
  place: MailPlace | null;
  replaces: MailPlace | null;
  tried: boolean;
}

/** `anna@example.com?subject=…&body=…` from a link */
function mailto(address: string): Partial<MailLetter> {
  const [to = '', query = ''] = address.split(/\?(.*)/s);
  const more = new URLSearchParams(query.replaceAll('+', '%2B'));
  const clean = (text: string) => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  // Nothing is attached and nobody is added in secret because of a link
  return { to: clean(to), cc: more.get('cc') ?? '', subject: more.get('subject') ?? '', text: more.get('body') ?? '' };
}
