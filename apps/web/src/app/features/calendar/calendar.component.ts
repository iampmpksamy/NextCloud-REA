import { Component, computed, DestroyRef, effect, type ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import type { Collection, EventEntry } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { recall, remember } from '../../core/browser-store';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatDate, formatTime } from '../../core/format';
import { CollectionsDialogComponent } from './collections-dialog.component';
import { dateOf, firstOfMonth, isKey, isLong, keyOf, monday, place, plusDays, plusMonths, timeText, touches, ZONE, zoneLabel } from './dates';
import { EventDialogComponent, type NewEvent } from './event-dialog.component';

const VIEWS = ['day', 'week', 'month', 'list'] as const;
type View = (typeof VIEWS)[number];
const VIEW_KEY = '6dainas.calendar.view';
const HIDDEN_KEY = '6dainas.calendar.hidden';
const HOUR = 56;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

function hiddenBefore(): string[] {
  try {
    const all: unknown = JSON.parse(recall(HIDDEN_KEY) ?? '[]');
    return Array.isArray(all) ? all.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Day, week, month and a list with the same content. View and date stand in the address. */
@Component({
  selector: 'app-calendar',
  standalone: true,
  imports: [DainasIconComponent, CollectionsDialogComponent, EventDialogComponent],
  template: `
    <div class="page">
      <div class="page-header">
        <h1 aria-live="polite">{{ heading() }}</h1>
        <div class="tools">
          <button type="button" class="btn btn-secondary square" [attr.aria-label]="'Earlier, by one ' + step()" (click)="move(-1)"><dainas-icon name="chevl" [size]="18" /></button>
          <button type="button" class="btn btn-secondary" (click)="go(undefined, today())">Today</button>
          <button type="button" class="btn btn-secondary square" [attr.aria-label]="'Later, by one ' + step()" (click)="move(1)"><dainas-icon name="chevr" [size]="18" /></button>
          <div class="segment" role="group" aria-label="View">
            @for (v of views; track v) { <button type="button" [attr.aria-pressed]="shown() === v" (click)="go(v)">{{ v[0]!.toUpperCase() + v.slice(1) }}</button> }
          </div>
          <button type="button" class="btn btn-primary" [disabled]="!calendars()?.length" (click)="add()"><dainas-icon name="plus" [size]="18" /> New event</button>
        </div>
      </div>
      <div class="filters" role="group" aria-label="Calendars">
        @for (c of calendars(); track c.id) {
          <label class="check" [attr.data-colour]="c.colour"><input type="checkbox" [checked]="!hidden().includes(c.id)" (change)="toggle(c.id)" /> <span class="dot"></span>{{ c.name }}@if (c.space.kind !== 'personal') {<small>{{ c.space.name }}</small>}</label>
        }
        <button type="button" class="btn btn-sm plain" (click)="managing.set(true)">Manage calendars</button>
        <small class="zone">Times shown in {{ zone }}</small>
      </div>
      @if (error()) {
        <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div>
      }
      @if (incomplete()) { <div class="alert-banner" data-tone="warning" role="status"><span>There is too much here to show all of it. Choose fewer days.</span></div> }

      @switch (shown()) {
        @case ('month') {
          <table class="month" [attr.aria-busy]="loading()">
            <caption class="hidden">{{ heading() }}</caption>
            <thead><tr>@for (d of weeks()[0]; track d) { <th scope="col">{{ weekday(d) }}</th> }</tr></thead>
            <tbody>
              @for (week of weeks(); track week[0]) {
                <tr>
                  @for (d of week; track d) {
                    @let all = eventsOf(d);
                    <td [class.other]="d.slice(0, 7) !== date().slice(0, 7)">
                      <button type="button" class="day-number" [class.today]="d === today()" [attr.aria-label]="long(d) + ', ' + (all.length === 1 ? '1 event' : all.length + ' events')" [attr.aria-current]="d === today() ? 'date' : null" (click)="go('day', d)">{{ +d.slice(8) }}@if (all.length) {<span class="few" aria-hidden="true">{{ all.length }}</span>}</button>
                      <ul>
                        @for (e of all.slice(0, all.length > 4 ? 3 : 4); track e.id + e.occurrence) {
                          <li><button type="button" class="chip" [class.off]="e.cancelled" [attr.data-colour]="colour(e)" [title]="label(e)" (click)="open(e)">@if (!long1(e)) {<span class="at">{{ clock(e) }}</span> }{{ e.title || 'No title' }}</button></li>
                        }
                        @if (all.length > 4) { <li><button type="button" class="chip more" (click)="go('day', d)">{{ all.length - 3 }} more<span class="hidden"> on {{ long(d) }}</span></button></li> }
                      </ul>
                    </td>
                  }
                </tr>
              }
            </tbody>
          </table>
        }
        @case ('list') {
          @for (d of filled(); track d) {
            <section class="surface-card day-list">
              <h2 [class.today]="d === today()">{{ long(d) }}</h2>
              <ul>
                @for (e of eventsOf(d); track e.id + e.occurrence) {
                  <li><button type="button" class="entry" [class.off]="e.cancelled" [attr.data-colour]="colour(e)" (click)="open(e)"><span class="dot"></span><span class="when">{{ text(e) }}</span><span class="what">{{ e.title || 'No title' }}@if (e.cancelled) { (cancelled)}@if (e.location) {<small>{{ e.location }}</small>}</span><small>{{ nameOf(e) }}</small></button></li>
                }
              </ul>
            </section>
          } @empty {
            <p class="surface-card" role="status">{{ loading() ? 'Loading…' : error() ? 'This could not be loaded.' : 'Nothing takes place in this month.' }}</p>
          }
        }
        @default {
          <div class="grid" #grid role="region" tabindex="0" [attr.aria-label]="heading() + ', by hours'" [attr.aria-busy]="loading()" [style.--days]="days().length">
            <div class="corner"></div>
            @for (d of days(); track d) {
              <div class="head">
                <h2 [class.today]="d === today()" [attr.aria-label]="long(d) + (d === today() ? ', today' : '')">{{ weekday(d) }} {{ +d.slice(8) }}</h2>
                <ul>
                  @for (e of wholeDay(d); track e.id + e.occurrence) { <li><button type="button" class="chip" [class.off]="e.cancelled" [attr.data-colour]="colour(e)" [title]="label(e)" (click)="open(e)">{{ e.title || 'No title' }}</button></li> }
                </ul>
              </div>
            }
            <div class="hours" aria-hidden="true">@for (h of hours; track h) { <span>{{ h ? hourText(h) : '' }}</span> }</div>
            @for (d of days(); track d) {
              <ul class="column" [attr.aria-label]="long(d)" (dblclick)="addAt($event, d)">
                @for (p of placed(d); track p.event.id + p.event.occurrence) {
                  <li [style.top.px]="p.from * hour / 60" [style.height.px]="(p.to - p.from) * hour / 60 - 2" [style.left.%]="p.column * 100 / p.columns" [style.width.%]="100 / p.columns">
                    <button type="button" class="box" [class.short]="p.to - p.from <= 30" [class.off]="p.event.cancelled" [attr.data-colour]="colour(p.event)" [title]="label(p.event)" (click)="open(p.event)"><strong>{{ p.event.title || 'No title' }}</strong><span>{{ text(p.event) }}</span>@if (p.event.location) {<span>{{ p.event.location }}</span>}</button>
                  </li>
                }
              </ul>
            }
          </div>
        }
      }
    </div>
    @if (dialog(); as d) { <app-event-dialog [what]="d" [calendars]="calendars()!" (closed)="dialog.set(null)" (saved)="dialog.set(null); load()" /> }
    @if (managing()) { <app-collections-dialog kind="calendars" [all]="calendars() ?? []" (closed)="managing.set(false)" (changed)="loadAll()" /> }
  `,
  styles: [`
    .page { display: flex; flex-direction: column; gap: 0.9rem; }
    .tools, .filters { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
    .filters { gap: 0.25rem 1.25rem; }
    .filters small { margin-left: 0.35rem; color: var(--dainas-text-muted); }
    .filters .check { gap: 0.4rem; font-size: 0.9rem; overflow-wrap: anywhere; }
    .filters .zone { margin-left: 0; }
    .square { padding: 0.55rem; }
    .plain { background: none; color: var(--dainas-accent); }
    .plain:hover { background: var(--dainas-bg-hover); }
    .dot { flex-shrink: 0; width: 10px; height: 10px; border-radius: 3px; background: var(--tone); }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    ul { list-style: none; margin: 0; padding: 0; }
    .today { color: var(--dainas-accent); }

    .chip, .box { display: block; width: 100%; min-width: 0; border: 0; border-left: 3px solid var(--tone); border-radius: 4px; background: color-mix(in srgb, var(--tone) 11%, var(--dainas-bg-surface)); color: var(--tone); font: inherit; font-size: 0.78rem; text-align: left; cursor: pointer; }
    .chip { padding: 0.2rem 0.4rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; min-height: 24px; }
    .chip:hover, .box:hover { background: color-mix(in srgb, var(--tone) 18%, var(--dainas-bg-surface)); }
    .chip .at { margin-right: 0.35rem; font-weight: 400; }
    .chip.more { border-color: transparent; background: none; color: var(--dainas-text-secondary); }
    .off { text-decoration: line-through; }

    .grid { display: grid; grid-template-columns: 3.6rem repeat(var(--days), minmax(0, 1fr)); max-height: calc(100vh - 220px); min-height: 360px; overflow: auto; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-md); background: var(--dainas-bg-surface); }
    .head, .corner { position: sticky; top: 0; z-index: 2; background: var(--dainas-bg-surface); border-bottom: 1px solid var(--dainas-border-subtle); }
    .head { padding: 0.55rem 0.3rem; min-width: 0; }
    .head h2 { margin: 0 0 0.2rem 0.3rem; font-size: 0.875rem; }
    .head li + li { margin-top: 2px; }
    .hours span { display: block; height: 56px; padding-right: 0.5rem; text-align: right; font-size: 0.75rem; line-height: 1; transform: translateY(-0.4rem); color: var(--dainas-text-muted); }
    .column { position: relative; height: 1344px; border-left: 1px solid var(--dainas-border-subtle); background: repeating-linear-gradient(to bottom, transparent 0 55px, var(--dainas-border-subtle) 55px 56px); }
    .column li { position: absolute; padding: 1px 2px; }
    .box { display: flex; flex-direction: column; height: 100%; padding: 0.2rem 0.45rem; overflow: hidden; line-height: 1.25; }
    .box.short { flex-direction: row; gap: 0.4rem; white-space: nowrap; }
    .box strong { display: block; overflow-wrap: anywhere; }
    .box span { display: block; color: var(--dainas-text-secondary); }

    .month { width: 100%; table-layout: fixed; border-collapse: collapse; background: var(--dainas-bg-surface); }
    .month th { padding: 0.5rem; font-size: 0.8rem; text-align: left; color: var(--dainas-text-secondary); }
    .month td { height: 7.4rem; padding: 0.25rem; vertical-align: top; border: 1px solid var(--dainas-border-subtle); }
    .month td.other { background: var(--dainas-bg-canvas); }
    .month li + li { margin-top: 2px; }
    .day-number { min-width: 28px; height: 28px; padding: 0 0.3rem; border: 0; border-radius: 999px; background: none; color: var(--dainas-text-primary); font: inherit; font-size: 0.82rem; cursor: pointer; }
    .day-number:hover { background: var(--dainas-bg-hover); }
    .day-number.today { background: var(--dainas-accent); color: var(--dainas-text-on-accent); font-weight: 700; }
    .few { display: none; }

    .day-list h2 { margin: 0 0 0.4rem; font-size: 1rem; }
    .entry { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.2rem 0.75rem; width: 100%; padding: 0.55rem 0.4rem; border: 0; border-radius: var(--dainas-radius-sm); background: none; color: var(--dainas-text-primary); font: inherit; font-size: 0.9rem; text-align: left; cursor: pointer; }
    .entry:hover { background: var(--dainas-bg-hover); }
    .entry .when { min-width: 7.5rem; color: var(--dainas-text-secondary); }
    .entry .what { flex: 1 1 10rem; min-width: 0; font-weight: 600; overflow-wrap: anywhere; }
    .entry small { color: var(--dainas-text-muted); font-weight: 400; }
    .entry .what small { display: block; }

    @media (max-width: 720px) {
      .month ul { display: none; }
      .month td { height: 3.6rem; padding: 0.1rem; text-align: center; }
      .month th { padding: 0.3rem 0; text-align: center; font-size: 0.7rem; }
      .few { display: block; font-size: 0.68rem; line-height: 1; }
      .day-number { height: 40px; width: 100%; border-radius: var(--dainas-radius-sm); }
      .grid { grid-template-columns: 3.2rem repeat(var(--days), minmax(6.5rem, 1fr)); }
    }
  `]
})
export class CalendarComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly view = input<string>();
  readonly day = input<string>();
  readonly views = VIEWS;
  readonly hours = range(24);
  readonly hour = HOUR;
  readonly zone = zoneLabel(ZONE);
  readonly text = timeText;
  readonly long1 = isLong;
  readonly calendars = signal<Collection[] | null>(null);
  readonly events = signal<EventEntry[]>([]);
  readonly hidden = signal<string[]>(hiddenBefore());
  readonly incomplete = signal(false);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly managing = signal(false);
  readonly dialog = signal<NewEvent | EventEntry | null>(null);
  readonly today = signal(keyOf(new Date()));
  private readonly grid = viewChild<ElementRef<HTMLElement>>('grid');
  private request = 0;

  readonly shown = computed((): View => {
    const asked = this.view() ?? recall(VIEW_KEY) ?? (innerWidth < 720 ? 'list' : 'week');
    return VIEWS.find((v) => v === asked) ?? 'week';
  });
  readonly date = computed(() => {
    const d = this.day();
    return isKey(d) ? d : this.today();
  });
  readonly step = computed(() => (this.shown() === 'list' ? 'month' : this.shown()));
  /** Every day that is shown. */
  readonly days = computed((): string[] => {
    const date = this.date();
    if (this.shown() === 'day') return [date];
    if (this.shown() === 'week') return range(7).map((i) => plusDays(monday(date), i));
    const first = firstOfMonth(date);
    const next = plusMonths(first, 1);
    if (this.shown() === 'list') return range(31).map((i) => plusDays(first, i)).filter((d) => d < next);
    const start = monday(first);
    return range(plusDays(start, 35) < next ? 42 : 35).map((i) => plusDays(start, i));
  });
  readonly weeks = computed(() => range(this.days().length / 7).map((w) => this.days().slice(w * 7, w * 7 + 7)));
  readonly visible = computed(() => this.events().filter((e) => !this.hidden().includes(e.calendarId)));
  private readonly byDay = computed(() => new Map(this.days().map((d) => [d, this.visible().filter((e) => touches(e, d)).sort((a, b) => Number(isLong(b)) - Number(isLong(a)))])));
  readonly filled = computed(() => this.days().filter((d) => this.eventsOf(d).length));
  readonly heading = computed(() => {
    if (this.shown() === 'day') return formatDate(dateOf(this.date()), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const month = (key: string) => formatDate(dateOf(key), { month: 'long', year: 'numeric' });
    if (this.shown() !== 'week') return month(this.date());
    const [a, b] = [this.days()[0]!, this.days()[6]!];
    return a.slice(0, 7) === b.slice(0, 7) ? month(a) : `${month(a)} – ${month(b)}`;
  });
  private readonly byId = computed(() => new Map((this.calendars() ?? []).map((c) => [c.id, c])));

  constructor() {
    void this.loadCalendars();
    effect(() => {
      this.days();
      untracked(() => void this.load());
    });
    // The working day is what people want to see first
    effect(() => {
      const box = this.grid()?.nativeElement;
      if (box) box.scrollTop = 7.75 * HOUR;
    });
    const again = () => {
      if (document.visibilityState !== 'visible') return;
      this.today.set(keyOf(new Date()));
      void this.load();
    };
    document.addEventListener('visibilitychange', again);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('visibilitychange', again));
  }

  async loadCalendars(): Promise<void> {
    try {
      this.calendars.set(await this.state.client.listCollections('calendars'));
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }
  loadAll(): void {
    void this.loadCalendars();
    void this.load();
  }

  async load(): Promise<void> {
    const request = (this.request += 1);
    const days = this.days();
    this.loading.set(true);
    try {
      const found = await this.state.client.listEvents(dateOf(days[0]!).toISOString(), dateOf(plusDays(days.at(-1)!, 1)).toISOString(), ZONE);
      if (request !== this.request) return;
      this.events.set(found.items);
      this.incomplete.set(found.incomplete);
      this.error.set(null);
      if (!this.calendars()) void this.loadCalendars();
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }

  go(view: View = this.shown(), day = this.date()): void {
    remember(VIEW_KEY, view);
    void this.router.navigate(['/calendar'], { queryParams: { view, day } });
  }
  move(by: number): void {
    const step = this.step();
    this.go(undefined, step === 'month' ? plusMonths(this.date(), by) : plusDays(this.date(), by * (step === 'week' ? 7 : 1)));
  }
  toggle(id: string): void {
    this.hidden.update((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all, id]));
    remember(HIDDEN_KEY, JSON.stringify(this.hidden()));
  }

  eventsOf(day: string): EventEntry[] {
    return this.byDay().get(day) ?? [];
  }
  wholeDay(day: string): EventEntry[] {
    return this.eventsOf(day).filter(isLong);
  }
  placed(day: string) {
    return place(this.eventsOf(day), day);
  }
  weekday(day: string): string {
    return formatDate(dateOf(day), { weekday: 'short' });
  }
  long(day: string): string {
    return formatDate(dateOf(day), { weekday: 'long', day: 'numeric', month: 'long' });
  }
  hourText(hour: number): string {
    return formatTime(new Date(2026, 0, 5, hour));
  }
  clock(e: EventEntry): string {
    return formatTime(new Date(e.start));
  }
  label(e: EventEntry): string {
    return [e.title || 'No title', timeText(e), e.location, this.nameOf(e), e.cancelled ? 'cancelled' : ''].filter(Boolean).join(', ');
  }
  colour(e: EventEntry): string {
    return this.byId().get(e.calendarId)?.colour ?? 'grey';
  }
  nameOf(e: EventEntry): string {
    return this.byId().get(e.calendarId)?.name ?? '';
  }

  open(e: EventEntry): void {
    this.dialog.set(e);
  }
  add(): void {
    // The next full hour, or nine o'clock on another day
    const now = new Date();
    const seen = this.days().includes(this.today()) && this.shown() !== 'day' ? this.today() : this.date();
    this.startAt(seen, seen === this.today() ? Math.min(now.getHours() + 1, 23) * 60 : 540);
  }
  addAt(event: MouseEvent, day: string): void {
    const box = event.currentTarget as HTMLElement;
    if (event.target !== box || !this.calendars()?.length) return;
    this.startAt(day, Math.min(Math.floor(((event.clientY - box.getBoundingClientRect().top) / HOUR) * 2) * 30, 1410));
  }
  private startAt(day: string, minutes: number): void {
    const two = (n: number) => String(n).padStart(2, '0');
    this.dialog.set({ isNew: true, start: `${day}T${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`, calendarId: (this.calendars() ?? []).find((c) => !this.hidden().includes(c.id))?.id ?? this.calendars()![0]!.id });
  }
}
