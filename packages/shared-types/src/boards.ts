import type { SpaceKind } from './schemas';

/** Lists with cards. That part of the server is crates/server/src/boards.rs. */
export interface BoardEntry {
  id: string;
  name: string;
  space: { id: string; kind: SpaceKind; name: string };
  cards: number;
  /** Name and deleting of the board. Everybody in a workspace may change what is inside. */
  canManage: boolean;
}
export interface BoardCard {
  id: string;
  title: string;
  label: string;
  /** A day, such as 2027-01-31 */
  due: string | null;
  /** Ids of members */
  people: string[];
  /** The notes themselves come with `getCard` */
  hasNotes: boolean;
  version: string;
}
export interface BoardList {
  id: string;
  name: string;
  /** What lies here is finished */
  done: boolean;
  cards: BoardCard[];
}
export interface Board extends Omit<BoardEntry, 'cards'> {
  /** Marks what the page has. Who shows it again gets the board only if something changed. */
  state: string;
  /** The board, list or card that was just made */
  made?: string;
  people: Array<{ id: string; name: string }>;
  lists: BoardList[];
}
export interface NewCard {
  list: string;
  title: string;
  notes?: string;
  label?: string;
  due?: string | null;
  people?: string[];
}
/** Only what changes. */
export type ChangeCard = Partial<Omit<NewCard, 'list'>> & { version: string };
