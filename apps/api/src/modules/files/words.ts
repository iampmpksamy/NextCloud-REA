/** Also imported by the process that reads files, so nothing else is needed here. */

/** Longer ones are no words but data. */
const LONGEST = 64;
/** PostgreSQL stores less than 1 MiB for one file. */
const MOST_BYTES = 900_000;
/** With an end, because millions of letters without a space are too much for a search pattern. */
const WORD = /[\p{L}\p{M}\p{N}]{1,65}/gu;

/** The same for files and for what somebody types. Every script, also where letters are built of several signs. */
export function wordsOf(text: string): string[] {
  const plain = text
    .normalize('NFKC') // Full letters instead of the joined ones of printed books
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '') // Signs that nobody sees inside a word
    .toLowerCase();
  return plain.match(WORD) ?? [];
}

/** Each word once. */
export class Words {
  readonly all = new Set<string>();
  private bytes = 0;
  full = false;

  add(text: string): void {
    for (const word of wordsOf(text)) {
      if (this.full || word.length > LONGEST || this.all.has(word)) continue;
      this.bytes += Buffer.byteLength(word) + 4;
      if (this.bytes > MOST_BYTES) this.full = true;
      else this.all.add(word);
    }
  }
}

/** For PostgreSQL. Words that begin like the ones that were typed count too. Null: nothing to look for. */
export function queryOf(text: string): string | null {
  const words = [...new Set(wordsOf(text))];
  if (words.some((w) => w.length > LONGEST)) return null; // Never kept, so no file can have all of them
  // One letter or digit alone begins nearly every file
  return words.length ? words.map((w) => `'${w}'${/^[a-z0-9]$/.test(w) ? '' : ':*'}`).join(' & ') : null;
}
