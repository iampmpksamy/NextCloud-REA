/** Conversations. That part of the server is crates/server/src/talk. */
export interface TalkSomebody {
  id: string;
  name: string;
}
export interface TalkMessage {
  id: string;
  /** Its place in the conversation */
  number: number;
  /** Counts up with every change in the conversation. See `TalkPage.mark`. */
  mark: number;
  /** `text`, or what happened */
  kind: 'text' | 'made' | 'added' | 'left' | 'removed' | 'named';
  /** Null: the account was removed */
  from: TalkSomebody | null;
  about: TalkSomebody | null;
  text: string;
  file: TalkSomebody | null;
  at: string;
  deleted: boolean;
}
export interface TalkEntry {
  id: string;
  group: boolean;
  /** Of a group, or of the other person */
  name: string;
  /** The other one of two */
  online: boolean;
  /** Up to 100 */
  unread: number;
  last: TalkMessage | null;
}
export interface TalkMember extends TalkSomebody {
  manages: boolean;
  /** The number of the last message that this person has seen */
  seen: number;
  online: boolean;
}
export interface TalkRoom {
  id: string;
  group: boolean;
  name: string;
  /** Whether the person who asks manages this group */
  manages: boolean;
  /** False: the other one of two is not there any more, so nothing can be sent */
  active: boolean;
  people: TalkMember[];
}
export interface TalkPage {
  /** From old to new; with `since` in the order of the changes */
  items: TalkMessage[];
  /** There are older ones */
  more: boolean;
  /** Whoever asks for what has changed since this one misses nothing */
  mark: number;
  /** Too much has changed: this is the newest page, and what was there before is to be forgotten */
  anew: boolean;
}
export type NewTalkRoom = { person: string } | { name: string; people: string[] };
export interface NewTalkMessage {
  /** Chosen by the page. Whoever does not know whether it arrived sends it again with the same one. */
  id: string;
  text: string;
  file?: string;
}
export interface SentTalkMessage {
  message: TalkMessage;
  /** The file could not be shared with everybody, so perhaps not all of them can open it */
  notShared: boolean;
}
/** What comes over the open line */
export type TalkNews =
  | { type: 'ready' }
  /** Every 25 seconds, so that the page notices when the line has died */
  | { type: 'alive' }
  | { type: 'message'; room: string; message: TalkMessage }
  /** Its name or its people have changed, or the person is not in it any more */
  | { type: 'room'; room: string }
  | { type: 'seen'; room: string; person: string; number: number }
  | { type: 'online'; person: string; online: boolean };
