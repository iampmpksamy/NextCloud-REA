import { Component, computed, inject, input, type OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import { type Collection, type CreateEvent, type EventDetails, type EventEntry, type EventGuest, MOST_GUESTS, type RepeatInput } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { DialogComponent } from '../files/dialog.component';
import { dateOf, minutesBetween, newName, plusMinutes, ZONE, zoneLabel } from './dates';

export interface NewEvent {
  isNew: true;
  start: string;
  calendarId: string;
}
type Every = 'day' | 'week' | 'month' | 'year';
const ANSWERS: Record<EventGuest['answer'], string> = { yes: 'going', no: 'not going', maybe: 'maybe', none: 'no reply' };
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((name, i) => ({ name, n: (i + 1) % 7 }));

let zones: Array<{ id: string; label: string }> | undefined;
/** Worked out once: it takes a moment for 400 of them. */
const allZones = () => (zones ??= [...new Set([ZONE, 'UTC', ...Intl.supportedValuesOf('timeZone').map(newName)])].map((id) => ({ id, label: zoneLabel(id) })).sort((a, b) => a.label.localeCompare(b.label)));

/** One event, or one date of it. */
@Component({
  selector: 'app-event-dialog',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, DialogComponent],
  template: `
    <app-dialog [heading]="removing() ? 'Delete event' : isNew() ? 'New event' : 'Edit event'" [wide]="true" [locked]="busy()" [unsaved]="unsaved" (closed)="closed.emit()">
      @if (!isNew() && !details()) {
        <p role="status">{{ error() ?? 'Loading…' }}</p>
        <div class="dialog-actions"><button type="button" class="btn btn-secondary" (click)="closed.emit()">Close</button></div>
      } @else {
        <form (ngSubmit)="removing() ? remove() : save(mayTell())">
          @if (several()) {
            <fieldset>
              <legend>This event repeats. {{ removing() ? 'Delete' : 'Change' }}</legend>
              <label class="check"><input type="radio" name="scope" value="this" [(ngModel)]="scope" /> Only this date</label>
              <label class="check"><input type="radio" name="scope" value="all" [(ngModel)]="scope" /> All dates</label>
            </fieldset>
          }
          @if (removing()) {
            <p>“{{ title || 'No title' }}” will be gone in every app that shows this calendar. This cannot be undone.</p>
            @if (hasGuests()) { <label class="check"><input type="checkbox" name="tell" [(ngModel)]="tell" /> Tell the guests by mail</label> }
          } @else {
            <div class="form-field">
              <label for="event-title">Title</label>
              <input id="event-title" name="title" type="text" class="form-input" maxlength="500" autocomplete="off" autofocus [(ngModel)]="title" />
            </div>
            <label class="check"><input type="checkbox" name="all-day" [ngModel]="allDay" (ngModelChange)="wholeDay($event)" /> All day</label>
            <div class="field-pair">
              <div class="form-field">
                <label for="event-start">Starts</label>
                <input id="event-start" name="start" [type]="allDay ? 'date' : 'datetime-local'" class="form-input" required [ngModel]="start" (ngModelChange)="begin($event)" />
              </div>
              <div class="form-field">
                <label for="event-end">Ends</label>
                <input id="event-end" name="end" [type]="allDay ? 'date' : 'datetime-local'" class="form-input" required [(ngModel)]="end" [attr.aria-invalid]="late() ? 'true' : null" [attr.aria-describedby]="late() ? 'event-late' : null" />
                @if (late()) { <span class="wrong" id="event-late">The end is before the start.</span> }
              </div>
              <div class="form-field">
                <label for="event-zone">Time zone</label>
                @if (allDay) {
                  <select id="event-zone" class="form-input" disabled><option>The same date everywhere</option></select>
                } @else {
                  <select id="event-zone" name="zone" class="form-input" [(ngModel)]="zone">
                    @if (floating) { <option value="">Wherever you are</option> }
                    @for (z of zones; track z.id) { <option [value]="z.id">{{ z.label }}</option> }
                  </select>
                }
              </div>
              <div class="form-field">
                <label for="event-calendar">Calendar</label>
                <select id="event-calendar" name="calendar" class="form-input" [(ngModel)]="calendarId" [disabled]="onlyThis()">
                  @for (c of calendars(); track c.id) { <option [value]="c.id">{{ c.name }}{{ c.space.kind === 'personal' ? '' : ' (' + c.space.name + ')' }}</option> }
                </select>
              </div>
            </div>
            <div class="form-field">
              <label for="event-place">Place</label>
              <input id="event-place" name="place" type="text" class="form-input" maxlength="1000" autocomplete="off" [(ngModel)]="location" />
            </div>

            <div class="form-field">
              <label for="event-guest">Guests</label>
              @if (guests().length) {
                <ul class="guests" aria-label="Guests">
                  @for (g of guests(); track g.email) {
                    <li class="guest" [title]="g.email"><span>{{ g.name || g.email }}, {{ answer(g) }}</span>@if (isHost()) {<button type="button" [attr.aria-label]="'Remove ' + (g.name || g.email)" (click)="takeOff(g)"><dainas-icon name="close" [size]="14" /></button>}</li>
                  }
                </ul>
              }
              @if (!isHost()) {
                <span class="field-hint">{{ host() }} made this event. Only they can change the guests, and your changes are not sent to them.</span>
              } @else if (email() === null) {
                <span class="field-hint" id="guest-hint">Guests have to know whom to answer. <a routerLink="/settings/account/mail">Add a mail address</a> to your account first.</span>
              } @else {
                <div class="line">
                  <input id="event-guest" name="guest" type="text" inputmode="email" class="form-input" placeholder="name@example.com" maxlength="254" autocomplete="off" [(ngModel)]="guest" (keydown.enter)="invite($event)" [attr.aria-describedby]="guestWrong() ? 'guest-wrong' : null" />
                  <button type="button" class="btn btn-secondary" (click)="invite($event)">Add</button>
                </div>
                @if (!mailReady()) { <span class="field-hint">This server cannot send mail yet, so nobody is told. An administrator can set it up.</span> }
                @if (guestWrong()) { <span class="wrong" id="guest-wrong" role="alert">{{ guestWrong() }}</span> }
              }
            </div>

            @if (!onlyThis()) {
              @if (otherRule() && keepRule()) {
                <p>Repeats by a rule of another app. <button type="button" class="btn btn-secondary btn-sm" (click)="keepRule.set(false); repeats.set(false)">Do not repeat any more</button></p>
              } @else {
                <label class="check"><input type="checkbox" name="repeats" [ngModel]="repeats()" (ngModelChange)="repeats.set($event); keepRule.set(false)" /> Repeat</label>
              }
              @if (repeats()) {
                <fieldset class="repeat" (change)="keepRule.set(false)">
                  <legend class="hidden">How it repeats</legend>
                  <div class="line">
                    <label for="repeat-interval">Every</label>
                    <input id="repeat-interval" name="interval" type="number" min="1" max="999" class="form-input few" [(ngModel)]="interval" />
                    <select name="every" class="form-input unit" aria-label="Unit" [(ngModel)]="every"><option value="day">days</option><option value="week">weeks</option><option value="month">months</option><option value="year">years</option></select>
                  </div>
                  @if (every === 'week') {
                    <div class="line" role="group" aria-label="On these days">
                      @for (d of weekdays; track d.n) { <label class="check"><input type="checkbox" [name]="'on-' + d.n" [checked]="days().includes(d.n)" (change)="turn(d.n)" /> {{ d.name }}</label> }
                    </div>
                  }
                  <div class="line">
                    <label for="repeat-ends">Ends</label>
                    <select id="repeat-ends" name="ends" class="form-input unit" [(ngModel)]="ends"><option value="never">never</option><option value="until">on a date</option><option value="count">after a number of times</option></select>
                    @if (ends === 'until') { <input name="until" type="date" class="form-input unit" aria-label="Last day" required [(ngModel)]="until" /> }
                    @if (ends === 'count') { <input name="count" type="number" min="1" max="5000" class="form-input few" aria-label="Number of times" required [(ngModel)]="count" /> }
                  </div>
                </fieldset>
              }
            }
            <div class="form-field">
              <label for="event-notes">Notes</label>
              <textarea id="event-notes" name="notes" class="form-input" rows="3" maxlength="20000" [(ngModel)]="notes"></textarea>
            </div>
          }

          @if (meanwhile()) {
            <div class="alert-banner" data-tone="warning" role="alert">
              <span>Somebody changed this event in the meantime. Nothing of yours is stored yet. The new state takes the place of what you typed.</span>
              <button type="button" class="btn btn-secondary btn-sm" (click)="load()">Show the new state</button>
              @if (!removing()) { <button type="button" class="btn btn-secondary btn-sm" (click)="insist()">Save mine instead</button> }
            </div>
          } @else if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
          <div class="dialog-actions">
            @if (removing()) {
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="removing.set(false)">Back</button>
              <button type="submit" class="btn btn-danger" [disabled]="busy()">Delete</button>
            } @else {
              @if (!isNew()) { <button type="button" class="btn delete" [disabled]="busy()" (click)="error.set(null); removing.set(true)">Delete</button> }
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="closed.emit()">Cancel</button>
              @if (mayTell()) { <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="save(false)">Save</button> }
              <button type="submit" class="btn btn-primary" [disabled]="busy()">{{ mayTell() ? 'Save and notify' : 'Save' }}</button>
            }
          </div>
        </form>
      }
    </app-dialog>
  `,
  styles: [`
    fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
    legend { padding: 0; font-size: 0.85rem; font-weight: 600; }
    .line { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
    .line input[type='text'] { flex: 1 1 12rem; width: auto; }
    .few { width: 5rem; }
    .unit { width: auto; }
    .repeat { display: flex; flex-direction: column; gap: 0.6rem; padding: 0.75rem; border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-subtle); font-size: 0.875rem; }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .guests { display: flex; flex-wrap: wrap; gap: 0.4rem; list-style: none; margin: 0; padding: 0; }
    .guest { display: inline-flex; align-items: center; gap: 0.25rem; max-width: 100%; padding: 0.15rem 0.5rem; border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-hover); color: var(--dainas-text-secondary); font-size: 0.8rem; font-weight: 600; overflow-wrap: anywhere; }
    .guest button { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border: 0; border-radius: 4px; background: none; color: inherit; cursor: pointer; }
    .wrong { font-size: 0.8rem; color: var(--dainas-danger); }
    .delete { margin-right: auto; background: none; color: var(--dainas-danger); }
    textarea { resize: vertical; }
  `]
})
export class EventDialogComponent implements OnInit {
  private readonly state = inject(CloudStateService);
  readonly what = input.required<NewEvent | EventEntry>();
  readonly calendars = input.required<Collection[]>();
  readonly closed = output<void>();
  readonly saved = output<void>();
  readonly zones = allZones().map((z) => ({ ...z }));
  readonly weekdays = DAYS;

  readonly details = signal<EventDetails | null>(null);
  readonly isNew = computed(() => 'isNew' in this.what());
  /** Undefined: not known yet. */
  readonly email = signal<string | null | undefined>(undefined);
  readonly mailReady = signal(true);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly meanwhile = signal(false);
  readonly removing = signal(false);
  readonly guests = signal<EventGuest[]>([]);
  readonly guestsChanged = signal(false);
  readonly guestWrong = signal<string | null>(null);
  readonly repeats = signal(false);
  readonly keepRule = signal(false);
  readonly days = signal<number[]>([]);
  readonly several = computed(() => Boolean(this.details()?.occurrence));
  readonly otherRule = computed(() => this.details()?.repeat === 'other');
  readonly isHost = computed(() => !this.details()?.organizer || this.details()!.organizer!.isMe);
  readonly host = computed(() => this.details()?.organizer?.name || this.details()?.organizer?.email || 'Somebody else');
  /** Also when the last one was taken off: that person wants to know it. */
  readonly hasGuests = computed(() => this.mailReady() && this.isHost() && (this.guests().length > 0 || (this.details()?.guests.length ?? 0) > 0));

  scope: 'this' | 'all' = 'this';
  title = '';
  location = '';
  notes = '';
  allDay = false;
  start = '';
  end = '';
  zone = ZONE;
  floating = false;
  calendarId = '';
  guest = '';
  tell = true;
  every: Every = 'week';
  interval = 1;
  ends: 'never' | 'until' | 'count' = 'never';
  until = '';
  count = 10;
  /** The last start that was complete. While a date is typed there is none for a moment. */
  private from = '';
  private times: [string, string] = ['T09:00', 'T10:00'];
  private notify = false;
  private before = '';
  readonly unsaved = (): boolean => !this.removing() && this.before !== '' && this.before !== this.typed();

  /** An address that was typed and not added yet counts too. */
  mayTell(): boolean {
    return this.hasGuests() || (this.mailReady() && this.isHost() && this.guest.trim() !== '');
  }
  private typed(): string {
    return JSON.stringify([this.title, this.location, this.notes, this.allDay, this.start, this.end, this.zone, this.calendarId, this.guest, this.guests(), this.repeats(), this.keepRule(), this.every, this.interval, this.ends, this.until, this.count, this.days()]);
  }

  ngOnInit(): void {
    const what = this.what();
    if ('isNew' in what) {
      Object.assign(this, { start: what.start, end: plusMinutes(what.start, 60), calendarId: what.calendarId });
      this.days.set([dateOf(what.start).getDay()]);
      this.from = what.start;
      this.before = this.typed();
    } else void this.load();
    this.state.client.getSecurity().then(
      (a) => {
        this.email.set(a.email);
        this.mailReady.set(a.mailReady);
      },
      () => undefined
    );
  }

  async load(): Promise<void> {
    const what = this.what() as EventEntry;
    this.error.set(null);
    try {
      const d = await this.state.client.getEvent(what.id, what.occurrence, ZONE);
      this.meanwhile.set(false);
      this.fill(d);
    } catch (err) {
      this.meanwhile.set(false);
      this.error.set(this.state.errorText(err));
    }
  }

  private fill(d: EventDetails): void {
    this.floating = !d.allDay && d.timeZone === null;
    // The name stays as it came, also an old one
    const same = this.zones.find((z) => z.id === d.timeZone) ?? this.zones.find((z) => z.id === newName(d.timeZone ?? ''));
    if (same) same.id = d.timeZone!;
    else if (d.timeZone) this.zones.unshift({ id: d.timeZone, label: zoneLabel(d.timeZone) });
    Object.assign(this, { title: d.title, location: d.location, notes: d.notes, allDay: d.allDay, start: d.localStart, end: d.localEnd, zone: d.allDay ? ZONE : (d.timeZone ?? ''), calendarId: d.calendarId });
    this.guests.set(d.guests);
    this.guestsChanged.set(false);
    this.repeats.set(d.repeat !== null);
    this.keepRule.set(true);
    const rule = d.repeat && d.repeat !== 'other' ? d.repeat : null;
    Object.assign(this, { every: rule?.every ?? 'week', interval: rule?.interval ?? 1, ends: rule?.until ? 'until' : rule?.count ? 'count' : 'never', until: rule?.until ?? '', count: rule?.count ?? 10 });
    this.days.set(rule?.days.length ? rule.days : [dateOf(d.localStart).getDay()]);
    this.details.set(d);
    this.from = this.start;
    this.guest = '';
    this.before = this.typed();
  }

  answer(g: EventGuest): string {
    return ANSWERS[g.answer];
  }
  onlyThis(): boolean {
    return this.several() && this.scope === 'this';
  }
  late(): boolean {
    return Boolean(this.start && this.end && this.end < this.start);
  }
  wholeDay(on: boolean): void {
    this.allDay = on;
    // Switched on and off again, it is as it was
    if (on && this.start && this.end) this.times = [this.start.slice(10), this.end.slice(10)];
    const turned = (d: string, time: string) => (d ? d.slice(0, 10) + (on ? '' : time) : '');
    [this.start, this.end, this.from] = [turned(this.start, this.times[0]), turned(this.end, this.times[1]), turned(this.from, this.times[0])];
  }
  /** The end goes along, so that it stays as long as it was. */
  begin(start: string): void {
    this.start = start;
    if (!start) return;
    if (this.from && this.end >= this.from) {
      const full = (d: string) => (this.allDay ? `${d}T00:00` : d);
      this.end = plusMinutes(full(start), minutesBetween(full(this.from), full(this.end))).slice(0, this.allDay ? 10 : 16);
    }
    if (this.from) {
      const [was, is] = [dateOf(this.from).getDay(), dateOf(start).getDay()];
      // A rule that stays moves along on the server, with all its days
      if (this.keepRule()) this.days.update((all) => all.map((d) => (d + is - was + 7) % 7));
      else if (this.days().length === 1 && this.days()[0] === was) this.days.set([is]);
    }
    this.from = start;
  }
  turn(day: number): void {
    this.days.update((all) => (all.includes(day) ? all.filter((d) => d !== day) : [...all, day]));
  }
  invite(event: Event): void {
    event.preventDefault(); // Enter would save the event
    const email = this.guest.trim();
    if (!email) return;
    const wrong = !/^[^\s@,;<>"]+@[^\s@,;<>"]+$/.test(email) ? 'This is no mail address.' : this.guests().length >= MOST_GUESTS ? `Up to ${MOST_GUESTS} people can be invited.` : null;
    this.guestWrong.set(wrong);
    if (wrong) return;
    if (!this.guests().some((g) => g.email.toLowerCase() === email.toLowerCase())) this.guests.update((all) => [...all, { email, name: '', answer: 'none' }]);
    this.guestsChanged.set(true);
    this.guest = '';
  }
  takeOff(g: EventGuest): void {
    this.guests.update((all) => all.filter((x) => x !== g));
    this.guestsChanged.set(true);
    document.getElementById('event-guest')?.focus();
  }

  private rule(): RepeatInput | 'keep' | null {
    if (this.details() && (this.keepRule() || this.onlyThis())) return 'keep';
    if (!this.repeats()) return null;
    return {
      every: this.every,
      interval: this.interval,
      days: this.every === 'week' ? this.days() : [],
      until: this.ends === 'until' ? this.until : null,
      count: this.ends === 'count' ? this.count : null
    };
  }

  save(notify: boolean): Promise<void> {
    // Somebody who typed an address and did not press "Add" means it
    if (this.guest.trim()) {
      this.invite(new Event('submit'));
      if (this.guestWrong()) return Promise.resolve();
    }
    this.notify = notify;
    if (!this.start || !this.end) {
      this.error.set('Enter when it starts and ends.');
      return Promise.resolve();
    }
    if (this.late()) {
      document.getElementById('event-end')?.focus();
      return Promise.resolve();
    }
    const event: CreateEvent = {
      calendarId: this.calendarId, title: this.title, location: this.location, notes: this.notes, allDay: this.allDay, start: this.start, end: this.end,
      timeZone: this.allDay || !this.zone ? null : this.zone, repeat: this.rule(), notify,
      guests: this.guestsChanged() ? this.guests().map(({ email, name }) => ({ email, name })) : 'keep'
    };
    const d = this.details();
    return this.run(async () => {
      if (d) await this.state.client.changeEvent(d.id, { ...event, scope: d.occurrence ? this.scope : 'all', occurrence: d.occurrence, viewZone: ZONE, version: d.version });
      else await this.state.client.createEvent(event);
    });
  }

  /** Over what somebody else has stored, after a word about it. */
  async insist(): Promise<void> {
    const d = this.details()!;
    try {
      const now = await this.state.client.getEvent(d.id, d.occurrence, ZONE);
      this.details.set({ ...d, version: now.version });
      this.meanwhile.set(false);
      await this.save(this.notify);
    } catch (err) {
      this.meanwhile.set(false);
      this.error.set(this.state.errorText(err));
    }
  }

  remove(): Promise<void> {
    const d = this.details()!;
    return this.run(() => this.state.client.removeEvent(d.id, { scope: d.occurrence ? this.scope : 'all', occurrence: d.occurrence, viewZone: ZONE, version: d.version, notify: this.tell && this.hasGuests() }));
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    this.meanwhile.set(false);
    try {
      await action();
      this.saved.emit();
    } catch (err) {
      if (err instanceof CloudApiError && err.code === 'CHANGED_MEANWHILE') this.meanwhile.set(true);
      else this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
