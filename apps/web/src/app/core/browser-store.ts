/** Small things that this browser remembers. It may be full, or forbidden: then the page works all the same. */
export function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* Then it is forgotten when the page is closed */
  }
}
