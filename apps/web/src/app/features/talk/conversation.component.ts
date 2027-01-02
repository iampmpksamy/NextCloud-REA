import { Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { FileItem, TalkMember, TalkMessage, TalkNews, TalkRoom, TalkSomebody } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { byDay } from '../../core/days';
import { formatTime } from '../../core/format';
import { viewOf } from '../../core/kinds';
import { OfficeService } from '../../core/office.service';
import { TransfersService } from '../../core/transfers.service';
import { DialogComponent } from '../files/dialog.component';
import { PickDialogComponent } from '../files/pick-dialog.component';
import { type Viewable, ViewerComponent } from '../files/viewer.component';
import { PeoplePickerComponent } from './people-picker.component';
import { CallService } from './call.service';
import { TalkService } from './talk.service';
import { clockOf, minutesBetween, plusMinutes, ZONE } from '../calendar/dates';
import { happened, initials, parts, timesOf } from './words';

type Open = { kind: 'people' } | { kind: 'add' } | { kind: 'remove'; who: TalkMember } | { kind: 'name' } | { kind: 'leave' } | { kind: 'delete' } | { kind: 'message'; message: TalkMessage } | { kind: 'meeting' };
const HEADINGS = { people: 'People', add: 'Add people', remove: 'Remove from the group', name: 'Rename group', leave: 'Leave group', delete: 'Delete group', message: 'Delete message', meeting: 'Plan a meeting' };
const BUTTONS = { people: '', add: 'Add', remove: 'Remove', name: 'Save', leave: 'Leave', delete: 'Delete', message: 'Delete', meeting: 'Plan meeting' };
/** Where files go that are sent from this computer */
const FOLDER = 'Talk';
const NEAR = 60;

/** One conversation. New messages appear at the end, and take neither the focus nor the place where somebody reads. */
@Component({
  selector: 'app-conversation',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, DialogComponent, PickDialogComponent, PeoplePickerComponent, ViewerComponent],
  template: `
    <header>
      <a routerLink="/talk" class="icon-button back" aria-label="All conversations"><dainas-icon name="arrowl" [size]="20" /></a>
      @if (room(); as r) {
        <span class="face" aria-hidden="true">{{ initials(r.name) }}</span>
        <div class="title"><h2>{{ r.name }}</h2><small>{{ about() }}</small></div>
        @if (call.room() === id()) { <a class="btn btn-primary btn-sm" [routerLink]="['/talk', id(), 'call']"><dainas-icon name="phone" [size]="18" /> Back to the call</a> }
        @else if (r.active && r.people.length > 1) { <button type="button" class="btn btn-primary btn-sm" (click)="ring()"><dainas-icon name="phone" [size]="18" /> {{ call.calls()[id()] ? 'Join call' : 'Call' }}</button> }
        @if (r.active && r.people.length > 1) { <button type="button" class="btn btn-secondary btn-sm" aria-label="Plan a meeting" title="Plan a meeting" (click)="plan()"><dainas-icon name="calendar" [size]="18" /></button> }
        @if (r.group) { <button type="button" class="btn btn-secondary btn-sm" (click)="show({ kind: 'people' })"><dainas-icon name="users" [size]="18" /> People</button> }
        @else { <button type="button" class="btn btn-secondary btn-sm" title="Out of the list, until the next message" (click)="putAway()">Hide</button> }
      }
    </header>
    @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="begin()">Try again</button></div> }
    @if (room(); as r) {
      @if (next(); as m) {
        <section class="next" aria-label="Next meeting">
          <dainas-icon name="calendar" [size]="18" /><span><strong>{{ m.text }}</strong><small>{{ goesOn(m) ? 'Now, ' : '' }}{{ timesOf(m.meeting!) }}</small></span>
          <button type="button" class="btn btn-secondary btn-sm" [attr.aria-disabled]="isAdded(m)" (click)="toCalendar(m)">{{ added().includes(m.id) ? 'In your calendar' : 'Add to my calendar' }}</button>
        </section>
      }
      <p class="hidden" role="status">{{ said() }}</p>
      <div class="log" #log role="log" tabindex="0" [attr.aria-label]="'Messages with ' + r.name" (scroll)="scrolled()">
        @if (more()) { <button type="button" class="btn btn-secondary btn-sm older" [disabled]="loading()" (click)="older()">Show older messages</button> }
        @for (d of days(); track d.key) {
          <p class="day">{{ d.label }}</p>
          @for (m of d.items; track m.number) {
            @if (m.kind !== 'text' && m.kind !== 'meeting') { <p class="note">{{ happened(m) }}, {{ time(m.at) }}</p> }
            @else {
              <article [class.own]="m.from?.id === me">
                <p class="who">{{ m.from?.id === me ? 'You' : (m.from?.name ?? 'Removed account') }}, <time [attr.datetime]="m.at">{{ time(m.at) }}</time></p>
                <div class="row">
                  @if (!m.deleted && (m.from?.id === me || mayCancel(m))) { <button type="button" class="icon-button remove" [attr.aria-label]="(m.meeting ? 'Cancel the meeting ' + m.text : 'Delete message of ' + time(m.at))" (click)="show({ kind: 'message', message: m })"><dainas-icon name="trash" [size]="16" /></button> }
                  <div class="bubble">
                    @if (m.deleted) { <em>{{ m.kind === 'meeting' ? 'Meeting cancelled' : 'Message deleted' }}</em> }
                    @if (m.kind === 'meeting') {
                      @if (!m.deleted) { <p class="text"><strong>{{ m.text }}</strong></p> <p class="times"><dainas-icon name="calendar" [size]="16" /> {{ timesOf(m.meeting!) }}</p>
                        @if (toCome(m) && m.id !== next()?.id) { <button type="button" class="btn btn-secondary btn-sm" [attr.aria-disabled]="isAdded(m)" [attr.aria-label]="(added().includes(m.id) ? 'In your calendar: ' : 'Add to my calendar: ') + m.text" (click)="toCalendar(m)">{{ added().includes(m.id) ? 'In your calendar' : 'Add to my calendar' }}</button> } }
                    } @else if (m.text) { <p class="text">@for (p of parts(m.text); track $index) {@if (p.link) {<a [href]="p.text" target="_blank" rel="noopener noreferrer">{{ p.text }}</a>} @else {{{ p.text }}}}</p> }
                    @if (m.file; as f) { <button type="button" class="file" [attr.aria-busy]="opening() === f.id" (click)="openFile(f)"><dainas-icon name="file" [size]="18" /><span>{{ f.name }}</span></button> }
                  </div>
                </div>
              </article>
            }
          }
        } @empty { @if (!waiting().length) { <p class="note">{{ loading() ? 'Loading…' : 'Nothing written yet.' }}</p> } }
        @if (readBy(); as text) { <p class="read">{{ text }}</p> }
        @for (o of waiting(); track o.id) {
          <article class="own">
            <p class="who">You, {{ time(o.at) }}</p>
            <div class="row"><div class="bubble" [class.wrong]="o.wrong">
              @if (o.text) { <p class="text">{{ o.text }}</p> }
              @if (o.file) { <span class="file"><dainas-icon name="file" [size]="18" /><span>{{ o.file.name }}</span></span> }
            </div></div>
            @if (o.wrong) {
              <p class="failed" role="alert">Not sent. {{ o.wrong }}</p>
              <p class="tries"><button type="button" class="btn btn-secondary btn-sm" (click)="talk.retry(o.id)">Try again</button> <button type="button" class="btn btn-secondary btn-sm" (click)="takeBack(o.id)">Edit</button> <button type="button" class="btn btn-secondary btn-sm" (click)="talk.discard(o)">Discard</button></p>
            } @else { <p class="read">Sending…</p> }
          </article>
        }
      </div>
      @if (below()) { <button type="button" class="btn btn-primary btn-sm new" (click)="toEnd()">New messages</button> }
      @if (call.over(); as o) { @if (o.room === id()) { <div class="alert-banner" data-tone="info" role="status"><span>{{ o.text }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="call.over.set(null)">Close</button></div> } }
      @if (notOpened(); as text) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ text }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="notOpened.set(null)">Close</button></div> }
      @if (notShared(); as name) { <div class="alert-banner" data-tone="warning" role="status"><span>“{{ name }}” could not be shared with everybody here. Perhaps not all of them can open it.</span><button type="button" class="btn btn-secondary btn-sm" (click)="talk.notShared.set(null)">Close</button></div> }
      @if (r.active) {
        <form (ngSubmit)="send()">
          @if (files().length) {
            <div class="files">
              <ul aria-label="Files to send">
                @for (f of files(); track f.id) { <li><dainas-icon name="paperclip" [size]="14" /> {{ f.name }} <button type="button" [attr.aria-label]="'Without ' + f.name" (click)="without(f)"><dainas-icon name="close" [size]="14" /></button></li> }
              </ul>
              <small>Everybody in this conversation will be able to open {{ files().length === 1 ? 'it' : 'them' }}.</small>
            </div>
          }
          <div class="write">
            <button type="button" class="icon-button" aria-label="Attach from my files" title="Attach from my files" (click)="picking.set(true)"><dainas-icon name="paperclip" [size]="20" /></button>
            <button type="button" class="icon-button" aria-label="Attach from this computer" title="Attach from this computer" (click)="file.click()"><dainas-icon name="upload" [size]="20" /></button>
            <input #file type="file" multiple hidden (change)="upload(file)" />
            <textarea #field name="text" rows="1" maxlength="10000" [attr.aria-label]="'Message ' + r.name" [placeholder]="'Message ' + r.name" aria-describedby="keys" [(ngModel)]="text" (ngModelChange)="keep()" (keydown)="key($event)"></textarea>
            <button type="submit" class="btn btn-primary submit" aria-label="Send"><dainas-icon name="send" [size]="20" /></button>
          </div>
          <small class="hidden" id="keys">Enter sends. Shift and Enter begin a new line.</small>
        </form>
      } @else { <p class="note">This person’s account is not active any more. You can still read what was written.</p> }
    } @else if (!error()) { <p class="note" role="status">Loading…</p> }

    @if (viewing(); as f) { <app-viewer [files]="[f]" [current]="f.id" [address]="contentOf" [pdfAddress]="pdfOf" (closed)="viewing.set(null)" /> }
    @if (picking()) { <app-pick-dialog heading="Attach files" [files]="true" (closed)="picking.set(false)" (chosen)="attach($event)" /> }
    @if (dialog(); as d) {
      <app-dialog [heading]="d.kind === 'message' && d.message.kind === 'meeting' ? 'Cancel meeting' : headings[d.kind]" [locked]="busy()" [unsaved]="unsaved" (closed)="dialog.set(null)">
        <form (ngSubmit)="save(d)">
          @switch (d.kind) {
            @case ('people') {
              <ul class="people">
                @for (p of room()!.people; track p.id) {
                  <li>
                    <span class="name">{{ p.name }}{{ p.id === me ? ' (you)' : '' }}<small>{{ [p.manages ? 'Manages the group' : '', p.online ? 'online' : ''].filter(given).join(', ') }}</small></span>
                    @if (room()!.manages && p.id !== me) { <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Remove ' + p.name" (click)="show({ kind: 'remove', who: p })">Remove</button> }
                  </li>
                }
              </ul>
              <div class="more">
                @if (room()!.manages) {
                  <button type="button" class="btn btn-secondary btn-sm" (click)="show({ kind: 'add' })">Add people</button>
                  <button type="button" class="btn btn-secondary btn-sm" (click)="show({ kind: 'name' })">Rename</button>
                  <button type="button" class="btn btn-secondary btn-sm" (click)="show({ kind: 'delete' })">Delete group</button>
                }
                <button type="button" class="btn btn-secondary btn-sm" (click)="show({ kind: 'leave' })">Leave</button>
              </div>
            }
            @case ('add') { <app-people-picker [(chosen)]="chosen" [without]="there()" /><p>They read what is written from now on, and nothing from before.</p> }
            @case ('remove') { <p>{{ d.who.name }} will not be able to read this conversation any more, also not what was written until now.</p> }
            @case ('name') {
              <div class="form-field">
                <label for="room-name">Name</label>
                <input id="room-name" name="name" type="text" class="form-input" maxlength="100" autocomplete="off" autofocus required [(ngModel)]="name" />
              </div>
            }
            @case ('leave') { <p>You will not be able to read “{{ room()!.name }}” any more. {{ room()!.people.length > 1 ? 'What you have written stays there for the others.' : 'Nobody else is in it, so it will be deleted.' }}</p> }
            @case ('delete') { <p>“{{ room()!.name }}” will be gone for everybody, with everything that was written in it. Files stay where they are. This cannot be undone.</p> }
            @case ('meeting') {
              <div class="form-field">
                <label for="meeting-title">Title</label>
                <input id="meeting-title" name="title" type="text" class="form-input" maxlength="100" autocomplete="off" autofocus required [(ngModel)]="name" />
              </div>
              <div class="field-pair">
                <div class="form-field"><label for="meeting-start">Starts</label><input id="meeting-start" name="start" type="datetime-local" class="form-input" required [ngModel]="start" (ngModelChange)="begins($event)" /></div>
                <div class="form-field"><label for="meeting-end">Ends</label><input id="meeting-end" name="end" type="datetime-local" class="form-input" required [(ngModel)]="end" /></div>
              </div>
              <label class="check"><input type="checkbox" name="mine" [(ngModel)]="mine" /> Put it into my calendar</label>
              <p class="hint">Everybody here sees it in this conversation, in their own time zone, and can put it into their calendar. The call is the one of this conversation. Nobody gets a mail, and it does not ring by itself.</p>
            }
            @case ('message') { <p>@if (d.message.kind === 'meeting') { Everybody here will read that “{{ d.message.text }}” is cancelled. It stays in the calendars of those who have put it there. } @else { It will be gone for everybody. That there was a message stays visible.{{ d.message.file ? ' The file stays shared with those who were here; you can end that among your files.' : '' }} }</p> }
          }
          @if (wrong()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ wrong() }}</span></div> }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="back(d)">{{ d.kind === 'people' ? 'Close' : d.kind === 'message' ? 'Keep it' : d.kind === 'meeting' ? 'Cancel' : 'Back' }}</button>
            @if (d.kind !== 'people') { <button type="submit" class="btn" [class.btn-primary]="d.kind === 'add' || d.kind === 'name' || d.kind === 'meeting'" [class.btn-danger]="d.kind !== 'add' && d.kind !== 'name' && d.kind !== 'meeting'" [disabled]="busy() || (d.kind === 'add' && !chosen().length)">{{ d.kind === 'message' && d.message.kind === 'meeting' ? 'Cancel meeting' : buttons[d.kind] }}</button> }
          </div>
        </form>
      </app-dialog>
    }
  `,
  styles: [`
    :host { display: flex; flex-direction: column; flex: 1; min-height: 0; position: relative; }
    header { display: flex; align-items: center; gap: 0.75rem; min-height: 64px; padding: 0.5rem 1rem; background: var(--dainas-bg-surface); border-bottom: 1px solid var(--dainas-border-subtle); }
    .back { display: none; }
    .face { flex-shrink: 0; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; background: var(--dainas-bg-hover); color: var(--dainas-accent); font-size: 0.8rem; font-weight: 700; }
    .title { flex: 1; min-width: 0; }
    h2 { margin: 0; font-size: 1rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    small { color: var(--dainas-text-secondary); }
    .alert-banner { margin: 0.5rem 1rem; }
    .log { flex: 1; min-height: 0; overflow-y: auto; padding: 1rem; display: flex; flex-direction: column; gap: 0.75rem; }
    .log > :first-child { margin-top: auto; }
    .log:focus-visible { outline-offset: -3px; }
    .older { align-self: center; }
    .next { display: flex; align-items: center; gap: 0.6rem; padding: 0.5rem 1rem; background: var(--dainas-accent-tint); border-bottom: 1px solid var(--dainas-border-subtle); }
    .next > span { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow-wrap: anywhere; }
    .next small { color: var(--dainas-text-primary); }
    .times { display: flex; align-items: center; gap: 0.4rem; margin: 0.25rem 0 0; }
    .times + .btn { margin-top: 0.5rem; }
    .btn[aria-disabled=true] { opacity: 0.6; cursor: default; }
    .hint { margin: 0.5rem 0 0; color: var(--dainas-text-secondary); font-size: 0.85rem; }
    .day, .note { align-self: center; margin: 0; color: var(--dainas-text-secondary); font-size: 0.8rem; text-align: center; overflow-wrap: anywhere; }
    .day { font-weight: 600; }
    article { align-self: flex-start; max-width: min(80%, 42rem); }
    .own { align-self: flex-end; }
    .who { margin: 0 0 0.25rem; color: var(--dainas-text-secondary); font-size: 0.78rem; font-weight: 600; }
    .own .who { text-align: right; }
    .row { display: flex; align-items: center; gap: 0.25rem; }
    .own .row { justify-content: flex-end; }
    .bubble { min-width: 0; padding: 0.6rem 0.8rem; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-md); background: var(--dainas-bg-surface); }
    .own .bubble { background: var(--dainas-accent-tint); }
    .bubble.wrong { border-color: var(--dainas-danger); }
    .text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    .text a { color: var(--dainas-accent); }
    em { color: var(--dainas-text-secondary); }
    .file { display: inline-flex; align-items: center; gap: 0.5rem; min-height: 32px; padding: 0; border: 0; background: none; color: var(--dainas-accent); font: inherit; font-weight: 600; text-align: left; overflow-wrap: anywhere; }
    button.file { cursor: pointer; }
    .text + .file { display: flex; margin-top: 0.35rem; }
    .remove { opacity: 0; width: 28px; height: 28px; }
    article:hover .remove, .remove:focus-visible { opacity: 1; }
    @media (hover: none) { .remove { opacity: 1; } }
    .read, .failed, .tries { margin: 0; text-align: right; color: var(--dainas-text-secondary); font-size: 0.8rem; }
    .failed { margin-top: 0.3rem; color: var(--dainas-danger); font-weight: 600; }
    .tries { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.4rem; margin-top: 0.3rem; }
    .new { position: absolute; left: 50%; bottom: 5.5rem; transform: translateX(-50%); box-shadow: var(--dainas-shadow-md); }
    form { background: var(--dainas-bg-surface); }
    :host > form { padding: 0.7rem 1rem; border-top: 1px solid var(--dainas-border-subtle); }
    .write { display: flex; align-items: flex-end; gap: 0.4rem; }
    .write .icon-button { height: 44px; }
    textarea { flex: 1; min-width: 0; min-height: 44px; max-height: 30vh; padding: 0.65rem 0.8rem; border: 1px solid var(--dainas-border-control); border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-surface); color: var(--dainas-text-primary); font: inherit; resize: none; field-sizing: content; }
    .submit { width: 44px; height: 44px; padding: 0; }
    .files { padding-bottom: 0.5rem; }
    .files ul { display: flex; flex-wrap: wrap; gap: 0.4rem; list-style: none; margin: 0 0 0.25rem; padding: 0; }
    .files li { display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.15rem 0.3rem 0.15rem 0.6rem; border-radius: 999px; background: var(--dainas-bg-hover); font-size: 0.85rem; overflow-wrap: anywhere; }
    .files button { display: grid; place-items: center; width: 24px; height: 24px; border: 0; border-radius: 50%; background: none; color: var(--dainas-text-secondary); cursor: pointer; }
    .people { list-style: none; margin: 0 0 0.75rem; padding: 0; max-height: 45vh; overflow-y: auto; }
    .people li { display: flex; align-items: center; gap: 0.75rem; min-height: 48px; border-bottom: 1px solid var(--dainas-border-subtle); }
    .name { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow-wrap: anywhere; }
    .more { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    @media (max-width: 860px) { .back { display: inline-flex; } article { max-width: 92%; } .face { display: none; } }
  `]
})
export class ConversationComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  private readonly transfers = inject(TransfersService);
  private readonly office = inject(OfficeService);
  readonly talk = inject(TalkService);
  readonly call = inject(CallService);
  readonly id = input.required<string>();
  readonly headings = HEADINGS;
  readonly buttons = BUTTONS;
  readonly initials = initials;
  readonly parts = parts;
  readonly given = Boolean;
  readonly me = this.state.user()!.id;

  readonly room = signal<TalkRoom | null>(null);
  readonly messages = signal<TalkMessage[]>([]);
  readonly more = signal(false);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly notOpened = signal<string | null>(null);
  /** Something new lies below what is in sight */
  readonly below = signal(false);
  readonly days = computed(() => byDay(this.messages()));
  /** Without what has arrived: that can be known from the line before the answer comes */
  readonly waiting = computed(() => this.talk.outgoing().filter((o) => o.room === this.id() && !o.discarded && !this.messages().some((m) => m.id === o.id)));
  readonly notShared = computed(() => (this.talk.notShared()?.room === this.id() ? this.talk.notShared()!.name : null));
  readonly there = computed(() => this.room()?.people.map((p) => p.id) ?? []);
  readonly about = computed(() => {
    const r = this.room()!;
    const online = r.people.filter((p) => p.online).length;
    return r.group ? `${r.people.length === 1 ? '1 person' : `${r.people.length} people`}, ${online} online` : r.people.some((p) => p.id !== this.me && p.online) ? 'Online' : 'Not online';
  });
  readonly readBy = computed(() => {
    const last = this.messages().at(-1);
    const r = this.room();
    if (!r || last?.from?.id !== this.me || (last.kind !== 'text' && last.kind !== 'meeting') || last.deleted) return '';
    const others = r.people.filter((p) => p.id !== this.me);
    const who = others.filter((p) => p.seen >= last.number);
    if (!who.length) return 'Sent';
    if (!r.group) return 'Read';
    return who.length === others.length ? 'Read by everybody' : who.length > 3 ? `Read by ${who.length} people` : `Read by ${who.map((p) => p.name).join(', ')}`;
  });

  readonly dialog = signal<Open | null>(null);
  readonly busy = signal(false);
  readonly wrong = signal<string | null>(null);
  readonly chosen = signal<TalkSomebody[]>([]);
  readonly picking = signal(false);
  readonly files = signal<TalkSomebody[]>([]);
  readonly viewing = signal<Viewable | null>(null);
  readonly opening = signal<string | null>(null);
  readonly contentOf = (id: string) => this.state.client.downloadUrl(id);
  readonly pdfOf = (id: string) => this.state.client.pdfUrl(id);
  name = '';
  text = '';
  start = '';
  end = '';
  mine = true;
  readonly timesOf = timesOf;
  /** Half a minute is exact enough for what goes on now */
  private readonly now = signal(Date.now());
  readonly next = computed(() => {
    const m = this.room()?.meeting;
    return m && Date.parse(m.meeting!.end) > this.now() ? m : null;
  });
  readonly adding = signal<string | null>(null);
  /** As far as this page knows */
  readonly added = signal<string[]>([]);
  /** For those who hear the page */
  readonly said = signal('');
  readonly unsaved = (): boolean => (this.dialog()?.kind === 'meeting' && this.name.trim() !== '') || (this.dialog()?.kind === 'name' && this.name.trim() !== this.room()?.name) || (this.dialog()?.kind === 'add' && this.chosen().length > 0);

  private readonly log = viewChild<ElementRef<HTMLElement>>('log');
  private readonly field = viewChild<ElementRef<HTMLTextAreaElement>>('field');
  /** The state of the conversation that this page knows completely */
  private mark = 0;
  private request = 0;
  private turn = 0;
  private catching = false;
  private missed = false;
  private seen = 0;
  /** What has changed in older messages while these were on their way here */
  private late: TalkMessage[] | null = null;
  /** The person looks at the newest message */
  private atEnd = true;

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.begin());
    });
    // The own message, on its way or refused, is always in sight
    effect(() => {
      if (this.waiting().length) untracked(() => this.toEnd());
    });
    // What is in sight stays there when the field below grows
    const sizes = new ResizeObserver(() => this.atEnd && this.toEnd());
    effect((done) => {
      const box = this.log()?.nativeElement;
      if (!box) return;
      sizes.observe(box);
      done(() => sizes.unobserve(box));
    });
    const deaf = this.talk.listen((news) => this.hear(news));
    const look = () => this.see();
    const clock = setInterval(() => {
      this.now.set(Date.now());
      // Perhaps there is another one after it. Until the server says so too, by its own clock.
      if (this.room()?.meeting && !this.next()) void this.again();
    }, 30_000);
    document.addEventListener('visibilitychange', look);
    inject(DestroyRef).onDestroy(() => {
      sizes.disconnect();
      clearInterval(clock);
      deaf();
      document.removeEventListener('visibilitychange', look);
      this.request += 1;
    });
  }

  happened(m: TalkMessage): string {
    return happened(m, this.me);
  }
  time(at: string): string {
    return formatTime(new Date(at));
  }

  // ── Reading ──

  async begin(): Promise<void> {
    const request = (this.request += 1);
    const id = this.id();
    const draft = this.talk.drafts.get(id);
    this.text = draft?.text ?? '';
    this.files.set(draft?.files ?? []);
    this.room.set(null);
    this.messages.set([]);
    this.dialog.set(null);
    this.picking.set(false);
    this.viewing.set(null);
    this.notOpened.set(null);
    this.error.set(null);
    this.below.set(false);
    this.loading.set(true);
    [this.mark, this.seen, this.atEnd, this.catching, this.missed, this.late] = [0, 0, true, false, false, null];
    try {
      const [room, page] = await Promise.all([this.state.client.getTalkRoom(id), this.state.client.listTalkMessages(id)]);
      if (request !== this.request) return;
      this.mark = page.mark;
      this.more.set(page.more);
      this.messages.set(page.items);
      this.seen = room.people.find((p) => p.id === this.me)?.seen ?? 0;
      this.room.set(room);
      this.toEnd();
      // Said on the line while this was on its way
      if (this.missed) {
        void this.catchUp();
        void this.again();
      }
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }

  private hear(news: TalkNews): void {
    if (news.type === 'ready') {
      if (!this.room() && !this.loading()) return void this.begin();
      void this.catchUp();
      return void this.again();
    }
    if (news.type === 'alive' || news.type === 'call' || news.type === 'signal') return;
    if (news.type === 'online') return this.change((p) => (p.id === news.person ? { ...p, online: news.online } : p));
    if (news.room !== this.id()) return;
    if (news.type === 'seen') return this.change((p) => (p.id === news.person ? { ...p, seen: Math.max(p.seen, news.number) } : p));
    if (news.type === 'room') return void this.again();
    if (!this.room()) return void (this.missed = true);
    // Each change has the next number. If one is left out, it was missed.
    if (news.message.mark > this.mark + 1) return void this.catchUp();
    this.mark = Math.max(this.mark, news.message.mark);
    this.take([news.message]);
  }
  private change(how: (p: TalkMember) => TalkMember): void {
    this.room.update((r) => r && { ...r, people: r.people.map(how) });
  }

  /** Its name and its people. Quietly: an error is told when somebody does something. */
  private async again(): Promise<void> {
    const request = this.request;
    const turn = (this.turn += 1);
    try {
      const room = await this.state.client.getTalkRoom(this.id(), true);
      // A slower answer to an earlier question is older
      if (request === this.request && turn === this.turn) this.room.set(room);
    } catch (err) {
      if (request !== this.request || !(err instanceof CloudApiError) || err.statusCode !== 404) return;
      this.room.set(null);
      this.dialog.set(null);
      this.error.set('You are not in this conversation any more, or it was deleted.');
    }
  }

  private async catchUp(): Promise<void> {
    if (!this.room() || this.catching) return void (this.missed = true);
    const request = this.request;
    this.catching = true;
    try {
      do {
        this.missed = false;
        const page = await this.state.client.listTalkMessages(this.id(), { since: this.mark }, true);
        if (request !== this.request) return;
        this.mark = page.anew ? page.mark : Math.max(this.mark, page.mark);
        if (page.anew) {
          this.messages.set([]);
          this.more.set(page.more);
        }
        this.take(page.items);
      } while (this.missed);
    } catch {
      // The next sign of the line asks again
    } finally {
      if (request === this.request) this.catching = false;
    }
  }

  private take(news: TalkMessage[]): void {
    if (!news.length) return;
    if (news.some((m) => m.kind === 'meeting')) {
      this.room.update((r) => r && { ...r, meeting: news.some((m) => m.deleted && m.id === r.meeting?.id) ? null : r.meeting });
      void this.again();
    }
    const all = new Map(this.messages().map((m) => [m.number, m]));
    const first = this.more() ? (this.messages()[0]?.number ?? 0) : 0;
    const last = this.messages().at(-1)?.number ?? 0;
    for (const m of news) {
      // A change of something older than what is shown comes with the older ones
      if (m.number < first) this.late?.push(m);
      else if ((all.get(m.number)?.mark ?? 0) <= m.mark) all.set(m.number, m);
    }
    this.messages.set([...all.values()].sort((a, b) => a.number - b.number));
    const added = this.messages().filter((m) => m.number > last);
    if (!added.length) return;
    // Whoever has written something has read what was there before
    for (const m of added) this.change((p) => (p.id === m.from?.id ? { ...p, seen: Math.max(p.seen, m.number) } : p));
    if (this.atEnd || added.some((m) => m.from?.id === this.me && (m.kind === 'text' || m.kind === 'meeting'))) this.toEnd();
    else this.below.set(true);
  }

  async older(): Promise<void> {
    const box = this.log()!.nativeElement;
    const request = this.request;
    this.loading.set(true);
    const late: TalkMessage[] = (this.late = []);
    try {
      const page = await this.state.client.listTalkMessages(this.id(), { before: this.messages()[0]!.number });
      if (request !== this.request) return;
      const [height, top] = [box.scrollHeight, box.scrollTop];
      this.late = null;
      this.messages.update((all) => [...page.items.map((m) => late.findLast((l) => l.number === m.number && l.mark > m.mark) ?? m), ...all]);
      this.more.set(page.more);
      // What was in sight stays there
      afterNextRender({ write: () => {
        box.scrollTop = top + box.scrollHeight - height;
        if (document.activeElement === document.body) box.focus({ preventScroll: true });
      } }, { injector: this.injector });
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }

  scrolled(): void {
    const box = this.log()!.nativeElement;
    this.atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR;
    if (this.atEnd) this.see();
  }
  toEnd(): void {
    this.atEnd = true;
    this.below.set(false);
    afterNextRender({ write: () => {
      const box = this.log()?.nativeElement;
      if (box) box.scrollTop = box.scrollHeight;
      this.see();
    } }, { injector: this.injector });
  }
  /** Only what was really in sight counts as read. */
  private see(): void {
    const last = this.messages().at(-1);
    if (!last || !this.room() || !this.atEnd || document.visibilityState !== 'visible') return;
    this.below.set(false);
    this.talk.read(this.id());
    if (last.number <= this.seen) return;
    const before = this.seen;
    this.seen = last.number;
    const id = this.id();
    void this.state.client.talkSeen(id, last.number).catch(() => {
      if (id === this.id() && this.seen === last.number) this.seen = before; // Said again with the next one
    });
  }

  /** With the rights that this person has now, whatever the message says. */
  async openFile(f: TalkSomebody): Promise<void> {
    if (this.opening()) return;
    this.opening.set(f.id);
    this.notOpened.set(null);
    try {
      const item = await this.state.client.getItem(f.id);
      if (viewOf(item)) this.viewing.set(item);
      else if (this.office.opens(item.name)) await this.router.navigate(['/office', item.id]);
      else Object.assign(document.createElement('a'), { href: this.contentOf(item.id), download: item.name }).click();
    } catch (err) {
      this.notOpened.set(err instanceof CloudApiError && err.statusCode === 404 ? `“${f.name}” is not there any more, or it is not shared with you.` : this.state.errorText(err));
    } finally {
      this.opening.set(null);
    }
  }

  // ── Writing ──

  keep(): void {
    if (this.text || this.files().length) this.talk.drafts.set(this.id(), { text: this.text, files: this.files() });
    else this.talk.drafts.delete(this.id());
  }
  key(event: KeyboardEvent): void {
    // While somebody chooses a word, for example in Tamil or Japanese, Enter belongs to that
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    this.send();
  }
  send(): void {
    const files = this.files();
    const text = this.text.trim() ? this.text : '';
    if (!text && !files.length) return;
    void this.talk.send(this.id(), text, files[0] ?? null);
    for (const f of files.slice(1)) void this.talk.send(this.id(), '', f);
    this.text = '';
    this.files.set([]);
    this.keep();
    this.field()?.nativeElement.focus();
  }
  takeBack(id: string): void {
    const o = this.talk.outgoing().find((x) => x.id === id)!;
    this.talk.discard(o);
    this.text = [o.text, this.text].filter(Boolean).join('\n');
    if (o.file) this.add(this.id(), o.file);
    this.keep();
    this.field()?.nativeElement.focus();
  }
  attach(files: FileItem[]): void {
    this.picking.set(false);
    for (const f of files) this.add(this.id(), f);
    this.field()?.nativeElement.focus();
  }
  without(f: TalkSomebody): void {
    this.files.update((all) => all.filter((x) => x.id !== f.id));
    this.keep();
    this.field()?.nativeElement.focus();
  }
  upload(field: HTMLInputElement): void {
    const files = [...(field.files ?? [])];
    field.value = '';
    const room = this.id();
    const tree = { files: files.map((file) => ({ file, folders: [FOLDER] })), folders: [] };
    this.transfers.addTree(tree, { spaceId: null, folderId: null, link: '/files' }, (stored) => {
      if (!stored) return;
      this.add(room, stored);
      // It now stands above the field. The list of uploads would lie over the button that sends.
      setTimeout(() => this.transfers.transfers().every((t) => t.state === 'done') && this.transfers.clear());
    });
    this.field()?.nativeElement.focus();
  }
  /** An upload can take so long that another conversation is open by then. */
  private add(room: string, { id, name }: TalkSomebody): void {
    const draft = this.talk.drafts.get(room) ?? { text: '', files: [] };
    if (draft.files.some((f) => f.id === id)) return;
    this.talk.drafts.set(room, { ...draft, files: [...draft.files, { id, name }] });
    if (room === this.id()) this.files.set(this.talk.drafts.get(room)!.files);
  }

  // ── The group ──

  show(d: Open): void {
    this.wrong.set(null);
    this.chosen.set([]);
    this.name = this.room()!.name;
    this.dialog.set(d);
  }
  async ring(): Promise<void> {
    void this.call.start(this.id());
    await this.router.navigate(['/talk', this.id(), 'call']);
  }
  /** A conversation of two. It comes back with the next message, or when somebody begins it again. */
  async putAway(): Promise<void> {
    const id = this.id();
    this.error.set(null);
    try {
      await this.state.client.removeFromTalkRoom(id, this.me);
      void this.talk.load(true);
      if (id === this.id()) await this.router.navigate(['/talk']);
    } catch (err) {
      if (id === this.id()) this.error.set(this.state.errorText(err));
    }
  }
  plan(): void {
    const hour = new Date();
    hour.setHours(hour.getHours() + 1, 0, 0, 0);
    this.start = clockOf(hour);
    this.end = plusMinutes(this.start, 30);
    this.mine = true;
    this.planned = crypto.randomUUID();
    this.begun = this.start;
    this.show({ kind: 'meeting' });
    this.name = '';
  }
  /** So that one that is sent again is not there twice */
  private planned = '';
  /** The last whole start. While one is typed, the field is empty. */
  private begun = '';
  /** The end goes along, so that it stays as long as it was. */
  begins(start: string): void {
    this.start = start;
    if (!start) return;
    if (this.end > this.begun) this.end = plusMinutes(start, minutesBetween(this.begun, this.end));
    this.begun = start;
  }
  goesOn(m: TalkMessage): boolean {
    return Date.parse(m.meeting!.start) <= this.now();
  }
  toCome(m: TalkMessage): boolean {
    return Date.parse(m.meeting!.end) > this.now();
  }
  /** The same as the server asks: whoever manages the group, and everybody once whoever planned it is not there. */
  mayCancel(m: TalkMessage): boolean {
    const r = this.room();
    return !!r && m.kind === 'meeting' && this.toCome(m) && (r.manages || !r.active || !r.people.some((p) => p.id === m.from?.id));
  }
  isAdded(m: TalkMessage): boolean {
    return this.adding() === m.id || this.added().includes(m.id);
  }
  /** Into the first calendar of this person, with the way back to this conversation. */
  async toCalendar(m: TalkMessage, id = this.id(), name = this.room()!.name): Promise<void> {
    if (this.isAdded(m)) return;
    this.adding.set(m.id);
    this.said.set('');
    if (id === this.id()) this.notOpened.set(null);
    try {
      const calendars = (await this.state.client.listCollections('calendars')).filter((c) => c.space.kind === 'personal');
      if (!calendars.length) throw new CloudApiError(404, 'NO_CALENDAR', 'You have no calendar of your own. Make one under Calendar.');
      const { start, end } = m.meeting!;
      const address = `${location.origin}/talk/${id}`;
      // Perhaps it is there from before, and this page does not know it any more
      const there = (await this.state.client.listEvents(start, end, ZONE)).items.some((e) => e.location === address && e.title === m.text && Date.parse(e.start) === Date.parse(start));
      const clock = (at: string) => clockOf(new Date(at));
      // When the clocks go back, an hour is there twice, and its time does not say which of them is meant
      const isClear = [start, end].every((at) => Date.parse(at) === new Date(clock(at)).getTime());
      const at = (moment: string) => (isClear ? clock(moment) : moment.slice(0, 16));
      if (!there) await this.state.client.createEvent({ calendarId: calendars[0]!.id, title: m.text, location: address, notes: `Meeting in Talk: ${name}`, allDay: false, start: at(start), end: at(end), timeZone: isClear ? ZONE : 'UTC', repeat: null, notify: false });
      this.added.update((all) => [...all, m.id]);
      this.said.set(`“${m.text}” is in your calendar.`);
    } catch (err) {
      if (id === this.id()) this.notOpened.set(`“${m.text}” is not in your calendar. ${this.state.errorText(err)}`);
    } finally {
      this.adding.set(null);
    }
  }
  back(d: Open): void {
    if (d.kind === 'people' || d.kind === 'message' || d.kind === 'meeting') this.dialog.set(null);
    else this.show({ kind: 'people' });
  }
  async save(d: Open): Promise<void> {
    if (this.busy() || d.kind === 'people') return;
    const id = this.id();
    const here = this.room()!.name;
    const client = this.state.client;
    this.busy.set(true);
    this.wrong.set(null);
    try {
      if (d.kind === 'add' || d.kind === 'name') {
        const room = await (d.kind === 'add' ? client.addToTalkRoom(id, this.chosen().map((p) => p.id)) : client.renameTalkRoom(id, this.name));
        if (id === this.id()) this.room.set(room);
      }
      if (d.kind === 'remove') await client.removeFromTalkRoom(id, d.who.id).then(() => this.again());
      if (d.kind === 'meeting') {
        const [start, end] = [new Date(this.start), new Date(this.end)];
        if (Number.isNaN(Number(start)) || Number.isNaN(Number(end))) return this.wrong.set('Enter when it starts and ends.');
        const { message } = await client.sendTalkMessage(id, { id: this.planned, text: this.name, meeting: { start: start.toISOString(), end: end.toISOString() } });
        this.hear({ type: 'message', room: id, message });
        if (id === this.id()) this.dialog.set(null);
        // A try before this one had arrived, and only its answer was lost
        if (message.meeting!.start !== start.toISOString() || message.meeting!.end !== end.toISOString()) {
          if (id === this.id()) this.notOpened.set(`“${message.text}” was planned already by your first try: ${timesOf(message.meeting!)}. If that is wrong, cancel it and plan another one.`);
          return;
        }
        // It is planned, also if this does not work
        if (this.mine) await this.toCalendar(message, id, here);
        return;
      }
      if (d.kind === 'message') {
        const message = await client.removeTalkMessage(id, d.message.id);
        this.hear({ type: 'message', room: id, message });
      }
      if (d.kind === 'leave' || d.kind === 'delete') {
        this.request += 1; // What the line says about it is no news here
        await (d.kind === 'leave' ? client.removeFromTalkRoom(id, this.me) : client.removeTalkRoom(id));
        void this.talk.load(true);
        this.dialog.set(null);
        if (id === this.id()) await this.router.navigate(['/talk']);
        return;
      }
      // With the button of the browser another one may be open by now
      if (id !== this.id()) return;
      if (d.kind === 'message') this.dialog.set(null);
      else this.show({ kind: 'people' });
    } catch (err) {
      if (id === this.id()) this.wrong.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
