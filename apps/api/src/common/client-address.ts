import { AsyncLocalStorage } from 'node:async_hooks';

/** The address of whoever sent the current request, for the audit log. Empty for work of the server itself. */
export const clientAddress = new AsyncLocalStorage<string | undefined>();
