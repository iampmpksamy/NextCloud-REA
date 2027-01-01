import { z } from 'zod';
import type { SpaceKind } from './schemas';

// Calendars, tasks and contacts. What is stored are iCalendar and vCard texts; these are the parts of them that the pages show.

const Id = z.uuid().transform((id) => id.toLowerCase());
// eslint-disable-next-line no-control-regex
const oneLine = (most: number) => z.string().trim().max(most).regex(/^[^\u0000-\u001f\u007f]*$/, 'This has signs that cannot be shown.');
// eslint-disable-next-line no-control-regex
const longText = z.string().max(20_000).transform((t) => t.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ''));
const realDate = (d: string) => !Number.isNaN(Date.parse(`${d.slice(0, 10)}T00:00:00Z`)) && new Date(`${d.slice(0, 10)}T00:00:00Z`).toISOString().startsWith(d.slice(0, 10));
const between = (d: string) => d >= '1900' && d < '2200';
const WRONG_DATE = 'This date does not exist, or lies too far away.';
/** A date, or a time on the clock: what it means is said by the time zone beside it. */
const DateOrTime = z.string().regex(/^\d{4}-\d{2}-\d{2}(T([01]\d|2[0-3]):[0-5]\d)?$/, WRONG_DATE).refine((d) => realDate(d) && between(d), WRONG_DATE);
const DateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, WRONG_DATE).refine((d) => realDate(d) && between(d), WRONG_DATE);
export const ZoneSchema = z.string().max(60).refine((zone) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return /^[A-Za-z]/.test(zone);
  } catch {
    return false;
  }
}, 'This time zone is not known.');
const Version = z.string().regex(/^[0-9a-f]{64}$/);

export const COLLECTION_COLOURS = ['blue', 'green', 'orange', 'purple', 'red', 'teal', 'pink', 'grey'] as const;
export type CollectionColour = (typeof COLLECTION_COLOURS)[number];
/** As other programs show them. The pages have their own, for light and dark. */
export const COLOUR_VALUES: Record<CollectionColour, string> = { blue: '#0369b7', green: '#0f7a4b', orange: '#b45309', purple: '#7c3aed', red: '#c81e1e', teal: '#0e7490', pink: '#be185d', grey: '#64748b' };

export const CreateCollectionSchema = z.strictObject({ name: oneLine(100).min(1, 'Enter a name.'), colour: z.enum(COLLECTION_COLOURS).default('blue'), spaceId: Id.optional() });
export type CreateCollection = z.input<typeof CreateCollectionSchema>;
export const ChangeCollectionSchema = z.strictObject({ name: oneLine(100).min(1, 'Enter a name.').optional(), colour: z.enum(COLLECTION_COLOURS).optional() });
export type ChangeCollection = z.input<typeof ChangeCollectionSchema>;
/** As they stand in the addresses. */
export type CollectionKind = 'calendars' | 'address-books';
/** A calendar or an address book. */
export interface Collection {
  id: string;
  name: string;
  colour: CollectionColour;
  space: { id: string; kind: SpaceKind; name: string };
  items: number;
  /** Name, colour and deleting. Everybody in a workspace may change what is inside. */
  canManage: boolean;
}

export const RepeatSchema = z.strictObject({
  every: z.enum(['day', 'week', 'month', 'year']),
  interval: z.number().int().min(1).max(999).default(1),
  days: z.array(z.number().int().min(0).max(6)).max(7).transform((d) => [...new Set(d)].sort()).default([]),
  until: DateOnly.nullable().default(null),
  count: z.number().int().min(1).max(5000).nullable().default(null)
}).refine((r) => r.until === null || r.count === null, 'Choose a last day or a number, not both.');
export type RepeatInput = z.input<typeof RepeatSchema>;
export type RepeatRule = z.output<typeof RepeatSchema>;

export const MOST_GUESTS = 50;
const EventFields = {
  calendarId: Id,
  title: oneLine(500).default(''),
  location: oneLine(1000).default(''),
  notes: longText.default(''),
  allDay: z.boolean(),
  /** All day: dates, and `end` is the last day. Otherwise times in `timeZone`. */
  start: DateOrTime,
  end: DateOrTime,
  /** Another name only if it stands in the event already. */
  timeZone: z.string().min(1).max(200).nullable(),
  repeat: z.union([RepeatSchema, z.literal('keep'), z.null()]).default(null),
  guests: z.union([z.array(z.strictObject({ email: z.email().max(254), name: oneLine(200).default('') })).max(MOST_GUESTS, `Up to ${MOST_GUESTS} people can be invited.`), z.literal('keep')]).default('keep'),
  /** Mail to the guests. Never without this. */
  notify: z.boolean().default(false)
};
const fits = (e: { allDay: boolean; start: string; end: string }) => e.start.length === (e.allDay ? 10 : 16) && e.end.length === e.start.length;
const inOrder = (e: { start: string; end: string }) => e.end >= e.start;
const LATE = { message: 'The end is before the start.', path: ['end'] };
export const CreateEventSchema = z.strictObject(EventFields).refine(fits, 'Dates for all day, otherwise times.').refine(inOrder, LATE);
export type CreateEvent = z.input<typeof CreateEventSchema>;
const Scope = { scope: z.enum(['all', 'this']).default('all'), occurrence: z.string().max(40).nullable().default(null), viewZone: ZoneSchema.default('UTC') };
export const ChangeEventSchema = z.strictObject({ ...EventFields, ...Scope, version: Version }).refine(fits, 'Dates for all day, otherwise times.').refine(inOrder, LATE);
export type ChangeEvent = z.input<typeof ChangeEventSchema>;
export const RemoveEventSchema = z.strictObject({ ...Scope, version: Version, notify: z.boolean().default(false) });
export type RemoveEvent = z.input<typeof RemoveEventSchema>;
export const EventRangeSchema = z.strictObject({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }), zone: ZoneSchema })
  .refine((r) => Date.parse(r.to) > Date.parse(r.from) && Date.parse(r.to) - Date.parse(r.from) <= 400 * 86_400_000, 'Ask for up to 400 days.');

/** One date of an event. */
export interface EventEntry {
  id: string;
  /** Which of several dates. Null: there is only one. */
  occurrence: string | null;
  calendarId: string;
  title: string;
  location: string;
  allDay: boolean;
  /** All day: dates, and `end` is the last day. Otherwise moments in UTC. */
  start: string;
  end: string;
  cancelled: boolean;
}
export interface EventList {
  items: EventEntry[];
  /** Something was too much to be worked out. */
  incomplete: boolean;
}
export interface EventGuest {
  email: string;
  name: string;
  answer: 'yes' | 'no' | 'maybe' | 'none';
}
export interface EventDetails extends EventEntry {
  version: string;
  notes: string;
  /** Times of the clock in `timeZone`, as they are changed. */
  localStart: string;
  localEnd: string;
  timeZone: string | null;
  /** `other`: another app made a rule that this page cannot show. */
  repeat: RepeatRule | 'other' | null;
  guests: EventGuest[];
  organizer: { email: string; name: string; isMe: boolean } | null;
}

export const PRIORITIES = ['high', 'normal', 'low'] as const;
export type TaskPriority = (typeof PRIORITIES)[number];
const Due = DateOrTime.nullable();
export const CreateTaskSchema = z.strictObject({ calendarId: Id, title: oneLine(500).min(1, 'Enter what has to be done.'), notes: longText.default(''), due: Due.default(null), timeZone: ZoneSchema, priority: z.enum(PRIORITIES).default('normal') });
export type CreateTask = z.input<typeof CreateTaskSchema>;
/** Only what changes. */
export const ChangeTaskSchema = z.strictObject({
  calendarId: Id.optional(), title: oneLine(500).min(1, 'Enter what has to be done.').optional(), notes: longText.optional(), due: Due.optional(), timeZone: ZoneSchema, priority: z.enum(PRIORITIES).optional(), done: z.boolean().optional(), version: Version
});
export type ChangeTask = z.input<typeof ChangeTaskSchema>;
export interface Task {
  id: string;
  calendarId: string;
  version: string;
  title: string;
  notes: string;
  /** A date, or a moment in UTC. */
  due: string | null;
  /** The same as a date or time of the clock in the zone of whoever asks. */
  dueLocal: string | null;
  priority: TaskPriority;
  doneAt: string | null;
  repeats: boolean;
}

export const WAY_KINDS = ['home', 'work', 'mobile', 'other'] as const;
export type WayKind = (typeof WAY_KINDS)[number];
/** `key`: one that is there already. It keeps everything that the pages do not show. */
const Key = z.number().int().min(0).max(100_000).nullable().default(null);
const Way = z.strictObject({ key: Key, kind: z.enum(WAY_KINDS).default('other'), value: oneLine(300).min(1, 'Something is empty. Fill it in, or take it away.') });
const Address = z.strictObject({ key: Key, kind: z.enum(WAY_KINDS).default('other'), street: oneLine(300).default(''), city: oneLine(200).default(''), region: oneLine(200).default(''), postcode: oneLine(50).default(''), country: oneLine(100).default('') });
const Birthday = z.string().regex(/^(\d{4}|-)-\d{2}-\d{2}$/, WRONG_DATE).refine((d) => realDate(d.startsWith('--') ? `2000-${d.slice(2)}` : d), WRONG_DATE);
const ContactFields = {
  bookId: Id,
  given: oneLine(200).default(''),
  family: oneLine(200).default(''),
  company: oneLine(300).default(''),
  job: oneLine(300).default(''),
  emails: z.array(Way).max(30).default([]),
  phones: z.array(Way).max(30).default([]),
  addresses: z.array(Address).max(20).default([]),
  /** With a year, or `--05-04` without one. */
  birthday: Birthday.nullable().default(null),
  website: oneLine(1000).default(''),
  notes: longText.default('')
};
const isSomebody = (c: { given: string; family: string; company: string; emails: unknown[]; phones: unknown[] }) => Boolean(c.given || c.family || c.company || c.emails.length || c.phones.length);
export const CreateContactSchema = z.strictObject(ContactFields).refine(isSomebody, 'Enter a name.');
export type CreateContact = z.input<typeof CreateContactSchema>;
export const ChangeContactSchema = z.strictObject({ ...ContactFields, version: Version }).refine(isSomebody, 'Enter a name.');
export type ChangeContact = z.input<typeof ChangeContactSchema>;
export const RemoveEntrySchema = z.strictObject({ version: Version });
/** As lists show it. */
export interface ContactEntry {
  id: string;
  bookId: string;
  name: string;
  company: string;
  job: string;
  emails: string[];
  phones: string[];
}
export interface ContactWay {
  key: number;
  kind: WayKind;
  /** A name that another app has given it. */
  label: string | null;
  value: string;
}
export interface ContactAddress {
  key: number;
  kind: WayKind;
  label: string | null;
  street: string;
  city: string;
  region: string;
  postcode: string;
  country: string;
}
export interface ContactDetails {
  id: string;
  bookId: string;
  version: string;
  name: string;
  given: string;
  family: string;
  company: string;
  job: string;
  emails: ContactWay[];
  phones: ContactWay[];
  addresses: ContactAddress[];
  birthday: string | null;
  website: string;
  notes: string;
  /** A small picture as `data:` address. Those that lie on other servers are never loaded. */
  photo: string | null;
}
