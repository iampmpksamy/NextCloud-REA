import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Who works in the current request, as far as locks are concerned: a browser or device, or a program with an app
 * password that names the locks it holds. Empty for work of the server itself, which holds none.
 */
export interface Holder {
  session?: string;
  app?: string;
  tokens?: Set<string>;
  /** Named by the part in Rust when it works for the office server: the lock of the document, shared by all who edit it together. */
  office?: string;
}
export const holder = new AsyncLocalStorage<Holder>();
