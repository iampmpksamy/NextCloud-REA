import { z } from 'zod';
import type { SearchHit } from './schemas';
import { ZoneSchema } from './work';

// Notes, photos, music and what has happened: other views of the files.

/** Notes are Markdown files in a folder of this name, at the top of a space. */
export const NOTES_FOLDER = 'Notes';
export const NOTE_ENDING = '.md';
/** `readOnly`: shared for viewing only. */
export type NoteItem = SearchHit & { favourite: boolean; readOnly: boolean };

const Place = z.union([z.literal('mine'), z.uuid().transform((id) => id.toLowerCase())]).optional();
export const TimelineSchema = z.strictObject({ zone: ZoneSchema, where: Place, after: z.string().max(100).regex(/^\d{1,18}_[0-9a-f-]{36}$/).optional() });
export type TimelineQuery = z.input<typeof TimelineSchema>;
/** A photo or video. `at`: when it was taken, or the date of the file where no camera has written it. */
export type TimelineItem = SearchHit & { at: string };
export interface Timeline {
  items: TimelineItem[];
  /** For the next part. Null: this was all. */
  next: string | null;
}

export const MEDIA_TYPES = ['audio', 'video'] as const;
export const MediaSchema = z.strictObject({ type: z.enum(MEDIA_TYPES), offset: z.coerce.number().int().min(0).max(100_000).default(0) });

export const ACTIVITY_TYPES = ['added', 'changed', 'shared'] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
export const ACTIVITY_DAYS = ['7', '30', '90'] as const;
export const ActivitySchema = z.strictObject({ zone: ZoneSchema, days: z.enum(ACTIVITY_DAYS).default('7'), type: z.enum(ACTIVITY_TYPES).optional(), person: z.uuid().transform((id) => id.toLowerCase()).optional() });
export type ActivityQuery = z.input<typeof ActivitySchema>;
export interface ActivityEvent {
  what: ActivityType;
  at: string;
  /** Null: unknown, or nobody that a guest should hear about. */
  who: { id: string; displayName: string } | null;
  item: SearchHit;
  /** More than one: so many in the same folder, and `item` is the last of them. */
  files: number;
  /** Only `shared`: with whom. Null: with the person who asks. */
  to?: { kind: 'person' | 'space' | 'link'; name: string } | null;
}
export interface ActivityList {
  items: ActivityEvent[];
  /** There is more in this time. */
  incomplete: boolean;
  /** Everybody from the workspaces of whoever asks, for the filter. */
  people: Array<{ id: string; displayName: string }>;
}
