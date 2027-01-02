/** Documents in an office server beside ours. That part of the server is crates/server/src/office. */
export interface OfficeKinds {
  /** By the ending of the name. Empty: this server has no office server. */
  kinds: Record<string, 'edit' | 'view'>;
}
export interface OfficeSession {
  /** Scheme, name and port of the office server: messages of the editor come from there. */
  address: string;
  /** Takes the token in a form, so that it is in no address */
  url: string;
  token: string;
  /** In milliseconds since 1970 */
  until: number;
  writes: boolean;
}
