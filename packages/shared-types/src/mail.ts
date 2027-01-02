/** Mail is read and sent by the part of the server that is written in Rust (`crates/server`), which checks what it gets by itself. */

export interface MailServerAddress {
  host: string;
  port: number;
  security: 'tls' | 'starttls';
}
export interface MailboxInput {
  address: string;
  name: string;
  imap: MailServerAddress;
  smtp: MailServerAddress;
  username: string;
  /** Left out: the stored one stays. */
  password?: string;
}
export interface Mailbox extends Omit<MailboxInput, 'password'> {
  id: string;
  /** Lost together with the key of the server. */
  needsPassword: boolean;
}
export type MailRole = 'inbox' | 'drafts' | 'sent' | 'archive' | 'junk' | 'trash';
export interface MailFolder {
  id: string;
  name: string;
  role: MailRole | null;
}
export interface MailFolders {
  folders: MailFolder[];
  /** In the inbox */
  unseen: number;
}
export interface MailParty {
  name: string;
  address: string;
}
/** Where a mail lies. With another `validity` the numbers of the folder mean other mails. */
export interface MailPlace {
  folder: string;
  validity: number;
  uid: number;
}
export interface MailEntry {
  uid: number;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  size: number;
  from: MailParty | null;
  to: MailParty[];
  subject: string;
  preview: string;
  date: string;
}
export interface MailList {
  validity: number;
  count: number;
  messages: MailEntry[];
  more: boolean;
}
export interface MailEnclosure {
  part: number;
  name: string;
  type: string;
  size: number;
}
export interface MailMessage {
  uid: number;
  seen: boolean;
  flagged: boolean;
  from: MailParty | null;
  to: MailParty[];
  cc: MailParty[];
  bcc: MailParty[];
  replyTo: MailParty[];
  subject: string;
  date: string;
  /** Cleaned by the server. Still shown only in a closed frame. */
  html: string;
  text: string;
  /** The formatting was too much, only the words are shown. */
  simplified: boolean;
  /** How many pictures of other servers it has */
  remoteImages: number;
  attachments: MailEnclosure[];
  /** Those that the text shows itself */
  pictures: MailEnclosure[];
  messageId: string | null;
  references: string[];
  /** In the folder for drafts: what goes back into the form */
  draft: MailLetter | null;
}
/** A file of the person, or a part of a mail. */
export interface MailAttached {
  file?: string;
  mail?: MailPlace;
  part?: number;
  name: string;
  size: number;
}
export interface MailLetter {
  id: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  attachments: MailAttached[];
  inReplyTo: string | null;
  references: string[];
  /** This one gets marked as answered. */
  answers: MailPlace | null;
  /** A draft of another program that this one continues */
  replaces: MailPlace | null;
  /** Another one each time the form opens. Together with `known`, the draft as the form knows it, it shows whether the same draft was changed elsewhere. */
  form?: string | null;
  known?: MailPlace | null;
}
export type MailSending =
  | { state: 'preparing' | 'sending' | 'cancelled' | 'unsure' }
  | { state: 'waiting'; left: number }
  | { state: 'sent'; kept: boolean }
  | { state: 'failed'; code: string; message: string };
/** A mail on its way, for a page that was loaded anew */
export interface MailOpenSending {
  id: string;
  about: { account: string; place: MailPlace | null; subject: string };
  sending: MailSending;
}
export interface MailChange {
  folder: string;
  validity: number;
  uids: number[];
  action: 'seen' | 'unseen' | 'flag' | 'unflag' | 'move' | 'archive' | 'delete';
  to?: string;
}
