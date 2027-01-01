import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  ChangeEventSchema, ChangeTaskSchema, CreateEventSchema, CreateTaskSchema, type EventDetails, type EventEntry, type EventList, EventRangeSchema, RemoveEventSchema, type Task
} from '@dainas/shared-types';
import { conflict, fail } from '../../common/errors';
import { Turns } from '../../common/turns';
import { AuditService } from '../system/audit.service';
import { Database } from '../../database/database.service';
import { MailService } from '../mail/mail.service';
import { CollectionsService, type Entry } from './collections.service';
import {
  atZone, type Budget, changeEvent, changeTask, dueOf, endLikeStart, type EventChange, findOccurrence, finish, guestsOf, invitation, isDone, isRepeating, type Item, mailOf, momentFor, newCalendar, newEvent, NotPossible, type Occurrence,
  occurrences, priorityOf, readItem, removeOccurrence, repeatOf, shown, spanOf
} from './items';
import { line, param, type Part } from './lines';
import { DAY, isZone, readTime, readWall, type Time, toWall, writeWall } from './zones';

/** For one question. What does not fit is left out, and the page says so. */
const MOST_STEPS = 400_000;
const MOST_MS = 3000;
const MOST_DATES = 5000;
/** Somebody could otherwise send mail to the whole world from here. */
const MAILS_PER_DAY = 300;

const day = (wall: number) => new Date(wall).toISOString().slice(0, 10);
const clock = (wall: number) => new Date(wall).toISOString().slice(0, 16);
const iso = (ms: number) => new Date(ms).toISOString();
const local = (text: string) => Date.parse(text.length === 10 ? `${text}T00:00:00Z` : `${text}:00Z`);

/** Its name for the pages: the time it has by the rule, as it stands in the text. */
const nameOf = (t: Time | null) => (t ? (t.day ? writeWall(t.wall, true) : `${writeWall(t.zone.name === null ? t.wall : t.zone.toMoment(t.wall))}${t.zone.name === null ? '' : 'Z'}`) : null);

@Injectable()
export class CalendarService {
  private readonly logger = new Logger(CalendarService.name);
  private readonly turns = new Turns(2, 6);
  private readonly sent = new Map<string, { day: number; mails: number }>();

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(CollectionsService) private readonly collections: CollectionsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  // ── Events ──

  events(userId: string, query: unknown): Promise<EventList> {
    const { from, to, zone } = EventRangeSchema.parse(query);
    return this.turns.run(userId, async () => {
      const budget: Budget = { steps: MOST_STEPS };
      const items: EventEntry[] = [];
      let [busy, since] = [0, performance.now()];
      for await (const entry of this.collections.between(userId, new Date(from), new Date(to))) {
        const item = readItem(entry.data);
        for (const o of occurrences(item, Date.parse(from), Date.parse(to), zone, budget)) {
          if (items.length >= MOST_DATES) budget.cut = true;
          else items.push(this.entryOf(entry, item, o, zone));
        }
        const now = performance.now();
        if (items.length >= MOST_DATES || busy + now - since > MOST_MS) {
          budget.cut = true;
          break;
        }
        // Others want to get an answer in between
        if (now - since > 20) {
          busy += now - since;
          await new Promise((next) => setImmediate(next));
          since = performance.now();
        }
      }
      items.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.title.localeCompare(b.title)));
      return { items, incomplete: Boolean(budget.cut) };
    });
  }

  private entryOf(entry: Entry, item: Item, o: Occurrence, zone: string): EventEntry {
    const allDay = o.start.day;
    return {
      id: entry.id,
      occurrence: isRepeating(item) ? nameOf(o.original) : null,
      calendarId: entry.collectionId,
      title: shown.line(o.part, 'SUMMARY', 500),
      location: shown.line(o.part, 'LOCATION', 1000),
      allDay,
      start: allDay ? day(o.start.wall) : iso(momentFor(o.start, zone)),
      end: allDay ? day(Math.max(o.start.wall, o.end.wall - DAY)) : iso(momentFor(o.end, zone)),
      cancelled: line(o.part, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED'
    };
  }

  /** The date that is meant. Without a name: the first. */
  private at(item: Item, name: string | null, zone: string): Occurrence {
    if (name) {
      const wall = readWall(name);
      const time = wall === null ? null : atZone(wall, name.endsWith('Z') ? 'UTC' : null, !name.includes('T'));
      const found = time && findOccurrence(item, time, zone);
      return found ?? fail(HttpStatus.NOT_FOUND, 'NO_SUCH_DATE', 'This event does not take place on this date any more.');
    }
    const part = item.master ?? item.exceptions[0]!;
    return { part, ...spanOf(item, part)!, original: null };
  }

  async event(userId: string, id: string, occurrence: string | null, zone: string): Promise<EventDetails> {
    const [entry, me] = await Promise.all([this.collections.entry(userId, 'event', id), this.whoIs(userId)]);
    return this.detailsOf(entry, occurrence, zone, me);
  }

  private detailsOf(entry: Entry, occurrence: string | null, zone: string, me: { email: string | null }): EventDetails {
    const item = readItem(entry.data);
    const o = this.at(item, occurrence, zone);
    const { day: allDay } = o.start;
    const organizer = line(o.part, 'ORGANIZER');
    const host = mailOf(organizer);
    return {
      ...this.entryOf(entry, item, o, zone),
      occurrence: occurrence && o.original ? nameOf(o.original) : null,
      version: entry.version,
      notes: shown.notes(o.part),
      localStart: allDay ? day(o.start.wall) : clock(o.start.wall),
      localEnd: allDay ? day(Math.max(o.start.wall, o.end.wall - DAY)) : clock(endLikeStart(o)),
      timeZone: allDay ? null : o.start.zone.name,
      repeat: item.master ? repeatOf(item.master, spanOf(item, item.master)!.start) : item.exceptions.length ? 'other' : null,
      guests: guestsOf(o.part),
      organizer: organizer ? { email: host ?? '', name: param(organizer, 'CN') ?? '', isMe: host !== null && host === me.email } : null
    };
  }

  private async whoIs(userId: string): Promise<{ email: string | null; name: string }> {
    const [r] = await this.db.query('SELECT email, display_name FROM users WHERE id = $1', [userId]);
    return { email: (r?.['email'] as string | null)?.toLowerCase() ?? null, name: String(r?.['display_name'] ?? '') };
  }

  private changeOf(input: ReturnType<typeof CreateEventSchema.parse>, me: { email: string | null; name: string }, stored?: Item): EventChange {
    const zone = input.allDay ? null : input.timeZone;
    // A name that only the other program knows is described in its own text
    const own = zone && !isZone(zone) ? (stored?.zoneOf(zone).name === zone ? stored.zoneOf(zone) : fail(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'This time zone is not known.')) : null;
    const at = (wall: number): Time => (own ? { wall, day: false, zone: own } : atZone(wall, zone, input.allDay));
    const end = local(input.end) + (input.allDay ? DAY : 0);
    if (Array.isArray(input.guests) && input.guests.length && !me.email) conflict('NO_ADDRESS', 'Guests have to know whom to answer. Add a mail address to your account first, in Settings, Account.');
    return {
      title: input.title,
      location: input.location,
      notes: input.notes,
      start: at(local(input.start)),
      end: at(end),
      repeat: input.repeat,
      guests: input.guests === 'keep' ? 'keep' : input.guests.filter((g, i, all) => g.email.toLowerCase() !== me.email && all.findIndex((o) => o.email.toLowerCase() === g.email.toLowerCase()) === i),
      organizer: me.email ? { email: me.email, name: me.name } : null
    };
  }

  async createEvent(userId: string, body: unknown): Promise<EventDetails> {
    const input = CreateEventSchema.parse(body);
    const me = await this.whoIs(userId);
    const item = newEvent(this.changeOf(input, me));
    const text = finish(item);
    const entry = await this.withMail(userId, input.notify ? guestsOf(item.master!).length : 0, () =>
      this.collections.hold(userId, 'calendar', input.calendarId, (tx, held) => this.collections.put(tx, held, `${item.uid}.ics`, text, null)));
    if (input.notify) this.tellGuests(me, item, null, this.at(item, null, zoneFor(input)), zoneFor(input));
    return this.detailsOf(entry, null, zoneFor(input), me);
  }

  /** All of it is worked out before anything is locked. Whether the state is still the one that was seen is checked under the lock. */
  async changeEvent(userId: string, id: string, body: unknown): Promise<EventDetails> {
    const input = ChangeEventSchema.parse(body);
    const me = await this.whoIs(userId);
    const old = await this.collections.entry(userId, 'event', id);
    mustBe(old, input.version);
    const item = readItem(old.data);
    const change = this.changeOf(input, me, item);
    const moving = old.collectionId !== input.calendarId;
    const o = input.occurrence ? this.at(item, input.occurrence, input.viewZone) : null;
    // What is changed: one date, or what all have in common
    const part = (input.scope === 'this' ? o?.part : null) ?? item.master ?? this.at(item, null, input.viewZone).part;
    const host = mailOf(line(part, 'ORGANIZER'));
    if (change.guests !== 'keep' && host && host !== me.email) fail(HttpStatus.FORBIDDEN, 'NOT_THE_HOST', 'Only whoever made this event can change its guests.');
    if (input.scope === 'this' && input.repeat !== 'keep') fail(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'How it repeats can be changed only for all dates.');
    if (moving && input.scope === 'this') conflict('ALL_DATES_MOVE', 'Only all dates together can go to another calendar.');
    const guestsBefore = guestsOf(part);
    try {
      changeEvent(item, change, o, input.scope, input.viewZone);
    } catch (err) {
      if (err instanceof NotPossible) fail(HttpStatus.UNPROCESSABLE_ENTITY, 'NOT_POSSIBLE', err.message);
      throw err;
    }
    const text = finish(item);
    // Which date it was, it may now have by another name
    const shownDate = input.scope === 'this' ? input.occurrence : null;
    const after = this.at(item, shownDate, input.viewZone);
    const mails = input.notify && isHost(me, after.part) ? new Set([...guestsOf(after.part), ...guestsBefore].map((g) => g.email)).size : 0;
    const entry = await this.withMail(userId, mails, () =>
      this.collections.hold(userId, 'calendar', moving ? [old.collectionId, input.calendarId] : old.collectionId, async (tx, from, all) => {
        if (!moving) return this.collections.put(tx, from, old.name, text, input.version);
        await this.collections.drop(tx, from, old.name, input.version);
        return this.collections.put(tx, all[1]!, old.name, text, null);
      }));
    if (input.notify) this.tellGuests(me, item, guestsBefore, after, zoneFor(input));
    return this.detailsOf(entry, shownDate, input.viewZone, me);
  }

  async removeEvent(userId: string, id: string, body: unknown): Promise<void> {
    const input = RemoveEventSchema.parse(body);
    const me = await this.whoIs(userId);
    const old = await this.collections.entry(userId, 'event', id);
    mustBe(old, input.version);
    const item = readItem(old.data);
    const o = this.at(item, input.occurrence, input.viewZone);
    const single = input.scope === 'this' && o.original !== null;
    const part = single ? o.part : (item.master ?? o.part);
    const told: Array<{ guests: Array<{ email: string }>; at: Occurrence; content: string }> = [];
    if (input.notify && isHost(me, part)) {
      const at = single ? o : this.at(item, null, input.viewZone);
      told.push({ guests: guestsOf(part), at, content: invitation(item, 'CANCEL', single ? o : undefined) });
      // Some were asked for one date only
      const known = new Set(guestsOf(part).map((g) => g.email));
      for (const p of single ? [] : item.exceptions) {
        const original = readTime(line(p, 'RECURRENCE-ID'), item.zoneOf);
        const guests = isHost(me, p) ? guestsOf(p).filter((g) => !known.has(g.email)) : [];
        const one: Occurrence = { part: p, ...spanOf(item, p)!, original };
        if (guests.length) told.push({ guests, at: one, content: invitation(item, 'CANCEL', one) });
      }
    }
    const empty = single && removeOccurrence(item, o, input.viewZone);
    await this.withMail(userId, told.reduce((n, t) => n + t.guests.length, 0), () =>
      this.collections.hold(userId, 'calendar', old.collectionId, async (tx, held) => {
        if (single && !empty) await this.collections.put(tx, held, old.name, finish(item), input.version);
        else await this.collections.drop(tx, held, old.name, input.version);
      }));
    for (const { guests, at, content } of told) {
      const title = shown.line(at.part, 'SUMMARY', 500) || 'Event';
      this.send(guests, `Cancelled: ${title}`, `${me.name} has cancelled this event.\n\n${title}\n${whenText(at, input.viewZone)}`, { method: 'CANCEL', content, replyTo: { name: me.name, address: me.email! } });
    }
  }

  // ── Mail to guests ──

  /** Counts the mails before the change is stored, and takes them back if it is not. What was sent stands in the audit log, so a restart forgets nothing. */
  private async withMail<T>(userId: string, mails: number, store: () => Promise<T>): Promise<T> {
    if (!mails) return store();
    if (!(await this.mail.isReady())) conflict('NO_MAIL', 'This server cannot send mail yet. Save without telling the guests, or ask an administrator to set it up.');
    const today = Math.floor(Date.now() / DAY);
    if (this.sent.get(userId)?.day !== today) {
      const [r] = await this.db.query(`SELECT COALESCE(SUM(target::int), 0) AS n FROM audit_events WHERE user_id = $1 AND action = 'calendar.mail' AND at >= $2`, [userId, new Date(today * DAY)]);
      // Somebody else may have asked at the same moment
      if (this.sent.get(userId)?.day !== today) this.sent.set(userId, { day: today, mails: Number(r!['n']) });
    }
    const so = this.sent.get(userId)!;
    if (so.mails + mails > MAILS_PER_DAY) fail(HttpStatus.TOO_MANY_REQUESTS, 'TOO_MANY_MAILS', `You can send up to ${MAILS_PER_DAY} invitations a day. Save without telling the guests, or try again tomorrow.`);
    so.mails += mails;
    try {
      const stored = await store();
      await this.audit.record(userId, 'calendar.mail', String(mails)).catch((err: unknown) => this.logger.error('Sent invitations were not written down.', err));
      return stored;
    } catch (err) {
      so.mails -= mails;
      throw err;
    }
  }

  /** Those who are new get an invitation, those who stay the new state, and those who are gone are told so. About one date, if only this was changed. */
  private tellGuests(me: { email: string | null; name: string }, item: Item, before: Array<{ email: string }> | null, at: Occurrence, zone: string): void {
    const { part } = at;
    if (!me.email || !isHost(me, part)) return;
    const now = guestsOf(part);
    const [title, place, notes] = [shown.line(part, 'SUMMARY', 500) || 'Event', shown.line(part, 'LOCATION', 1000), shown.notes(part)];
    const text = [`${me.name} ${before ? 'has changed this event' : 'invites you'}.`, '', title, whenText(at, zone), ...(place ? [`Where: ${place}`] : []), ...(notes ? ['', notes.slice(0, 2000)] : []), '', `Answer to ${me.email}.`].join('\n');
    const replyTo = { name: me.name, address: me.email };
    this.send(now, `${before ? 'Changed' : 'Invitation'}: ${title}`, text, { method: 'REQUEST', content: invitation(item, 'REQUEST', at), replyTo });
    const gone = (before ?? []).filter((b) => !now.some((n) => n.email === b.email));
    if (gone.length) this.send(gone, `Cancelled: ${title}`, `${me.name} has taken you off this event.\n\n${title}\n${whenText(at, zone)}`, { method: 'CANCEL', content: invitation(item, 'CANCEL', at), replyTo });
  }

  private send(to: Array<{ email: string }>, subject: string, text: string, event: Parameters<MailService['send']>[3]): void {
    if (!to.length) return;
    this.mail.inBackground(async () => {
      let lost = 0;
      // One after the other, and nobody sees the addresses of the others in the head of the mail
      for (const { email } of to) await this.mail.send(email, subject.slice(0, 200), text, event).catch(() => (lost += 1));
      if (lost) this.logger.warn(`${lost} of ${to.length} invitations were not sent.`);
    });
  }

  // ── Tasks ──

  async tasks(userId: string, zone: string): Promise<{ items: Task[]; incomplete: boolean }> {
    return this.turns.run(userId, async () => {
      const items: Task[] = [];
      let since = performance.now();
      for await (const entry of this.collections.tasks(userId, new Date(Date.now() - 30 * DAY))) {
        if (items.length === 3000) return { items, incomplete: true };
        items.push(this.taskOf(entry, zone));
        if (performance.now() - since > 20) {
          await new Promise((next) => setImmediate(next));
          since = performance.now();
        }
      }
      return { items, incomplete: false };
    });
  }

  private taskOf(entry: Entry, zone: string): Task {
    const item = readItem(entry.data);
    const part = item.master ?? item.exceptions[0]!;
    const due = dueOf(item, part);
    const moment = due && !due.day ? momentFor(due, zone) : 0;
    const done = isDone(part);
    return {
      id: entry.id,
      calendarId: entry.collectionId,
      version: entry.version,
      title: shown.line(part, 'SUMMARY', 500),
      notes: shown.notes(part),
      due: due && (due.day ? day(due.wall) : iso(moment)),
      dueLocal: due && (due.day ? day(due.wall) : clock(toWall(moment, zone))),
      priority: priorityOf(part),
      doneAt: done ? iso(readWall(line(part, 'COMPLETED')?.value) ?? 0) : null,
      repeats: Boolean(line(part, 'RRULE'))
    };
  }

  async createTask(userId: string, body: unknown): Promise<Task> {
    const input = CreateTaskSchema.parse(body);
    const item = newCalendar('task');
    changeTask(item, { title: input.title, notes: input.notes, priority: input.priority, ...(input.due ? { due: atZone(local(input.due), input.timeZone, input.due.length === 10) } : {}) });
    const entry = await this.collections.hold(userId, 'calendar', input.calendarId, (tx, held) => this.collections.put(tx, held, `${item.uid}.ics`, finish(item), null));
    return this.taskOf(entry, input.timeZone);
  }

  async changeTask(userId: string, id: string, body: unknown): Promise<Task> {
    const { calendarId, timeZone, version, due, ...rest } = ChangeTaskSchema.parse(body);
    const old = await this.collections.entry(userId, 'task', id);
    mustBe(old, version);
    const item = readItem(old.data);
    changeTask(item, { ...rest, ...(due === undefined ? {} : { due: due === null ? null : atZone(local(due), timeZone, due.length === 10) }) } as Parameters<typeof changeTask>[1]);
    const to = calendarId ?? old.collectionId;
    const entry = await this.collections.hold(userId, 'calendar', [old.collectionId, to], async (tx, from, all) => {
      if (to !== old.collectionId) await this.collections.drop(tx, from, old.name, version);
      return this.collections.put(tx, all[1]!, old.name, finish(item), to === old.collectionId ? version : null);
    });
    return this.taskOf(entry, timeZone);
  }

  async removeTask(userId: string, id: string, version: string): Promise<void> {
    const old = await this.collections.entry(userId, 'task', id);
    await this.collections.hold(userId, 'calendar', old.collectionId, (tx, held) => this.collections.drop(tx, held, old.name, version));
  }
}

/** What is worked out here begins with the state that the person has seen. Under the lock it is compared once more. */
function mustBe(old: Entry, version: string): void {
  if (old.version !== version) conflict('CHANGED_MEANWHILE', 'This was changed in the meantime. Load it again, so that nothing gets lost.');
}
/** Only then mail goes out in this person's name. */
const isHost = (me: { email: string | null }, part: Part) => me.email !== null && mailOf(line(part, 'ORGANIZER')) === me.email;
const zoneFor = (input: { timeZone: string | null }) => input.timeZone ?? 'UTC';
function whenText(span: { start: Time; end: Time }, zone: string): string {
  const { start, end } = span;
  const show = (wall: number, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options }).format(wall);
  const date: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
  if (start.day) {
    const last = end.wall - DAY;
    return `When: ${show(start.wall, date)}${last > start.wall ? ` to ${show(last, date)}` : ''}`;
  }
  const clockOnly: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  const sameDay = Math.floor(start.wall / DAY) === Math.floor(end.wall / DAY);
  return `When: ${show(start.wall, date)}, ${show(start.wall, clockOnly)} to ${sameDay ? '' : `${show(end.wall, date)}, `}${show(end.wall, clockOnly)} (${start.zone.name ?? zone})`;
}
