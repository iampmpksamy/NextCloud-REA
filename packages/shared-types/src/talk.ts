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
  /** `text`, a planned `meeting` with its title as the text, or what happened */
  kind: 'text' | 'meeting' | 'cancelled' | 'made' | 'added' | 'left' | 'removed' | 'named' | 'call' | 'missed';
  /** Null: the account was removed */
  from: TalkSomebody | null;
  about: TalkSomebody | null;
  /** Of a `call`: how many seconds it took */
  text: string;
  file: TalkSomebody | null;
  /** In UTC */
  meeting: { start: string; end: string } | null;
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
  /** The next one that is planned, or the one that goes on now */
  meeting: TalkMessage | null;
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
  /** Then the text is its title. As `toISOString` writes it. */
  meeting?: { start: string; end: string };
}
export interface SentTalkMessage {
  message: TalkMessage;
  /** The file could not be shared with everybody, so perhaps not all of them can open it */
  notShared: boolean;
}
/** Somebody in a call, with one page */
export interface TalkPart extends TalkSomebody {
  peer: string;
  /** Grows with everybody who joins. Of two, the one with the higher number begins to connect. */
  place: number;
  muted: boolean;
  camera: boolean;
  sharing: boolean;
  hand: boolean;
  /** Its line is lost. It has half a minute to come back. */
  away: boolean;
}
export interface TalkCall {
  room: string;
  id: string;
  by: TalkSomebody;
  since: string;
  /** Somebody else is or was there */
  answered: boolean;
  people: TalkPart[];
  /** The ids of the people for whom it rings */
  ringing: string[];
}
export interface JoinTalkCall {
  /** Chosen by the page */
  peer: string;
  /** From `ready` */
  line: string;
  muted: boolean;
  camera: boolean;
  /** The id of the call that is answered. Without it one begins, or the one that is there is joined. */
  call?: string;
  /** The page was in that call already, and only its line was lost */
  again?: boolean;
}
export interface JoinedTalkCall {
  call: TalkCall;
  /** For RTCPeerConnection. Empty without a TURN server. */
  ice: Array<{ urls: string[]; username: string; credential: string }>;
}
/** What a page says on the line */
export type TalkSaid =
  | { type: 'signal'; room: string; to: string; data: unknown }
  | { type: 'me'; room: string; muted: boolean; camera: boolean; sharing: boolean; hand: boolean };
/** What comes over the open line */
export type TalkNews =
  /** `line`: its name, for calls. Missing if the page asks by itself, because there is no line. */
  | { type: 'ready'; line?: string }
  /** Every 25 seconds, so that the page notices when the line has died */
  | { type: 'alive' }
  | { type: 'message'; room: string; message: TalkMessage }
  /** Its name or its people have changed, or the person is not in it any more */
  | { type: 'room'; room: string }
  | { type: 'seen'; room: string; person: string; number: number }
  /** How the call in a conversation is now. Null: it is over. `why`: `missed`, `declined` or `ended`. */
  | { type: 'call'; room: string; call: TalkCall | null; why: string }
  /** From another browser in the same call */
  | { type: 'signal'; room: string; from: string; place: number; data: unknown }
  | { type: 'online'; person: string; online: boolean };
