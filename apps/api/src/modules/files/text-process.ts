import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import { getDocumentProxy } from 'unpdf';
import { Words } from './words.ts';

/**
 * Finds the words in files, in a process of its own: they come from strangers, and reading them is the likeliest
 * place for a crash or worse. It gets the path of one file at a time, no settings and no passwords.
 */
const MOST_FILE = 100 * 1024 * 1024;
const MOST_TEXT = 20 * 1024 * 1024;
/** Unpacked, of one Office file. */
const MOST_UNPACKED = 100 * 1024 * 1024;
/** Then the words that were found so far have to do. */
const ENOUGH_MS = 15_000;

try {
  fs.writeFileSync('/proc/self/oom_score_adj', '1000');
} catch {
  // Not Linux
}
os.setPriority(15);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decoded = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{2,6}));/gi, (_all, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? ' ';
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
  });
const TAG = /<[^<>]*>/g;
/** Text without marks. Letters of one word can lie in several elements, so only some of these end a word. */
const plain = (xml: string, ends: RegExp) => decoded(xml.replace(TAG, (tag) => (ends.test(tag) ? ' ' : '')));

// ── Text ──

/** Step by step, because a search pattern takes for ever with many that have no end. */
function withoutScripts(html: string): string {
  const lower = html.replace(/[A-Z]+/g, (s) => s.toLowerCase()); // As long as before
  const kept: string[] = [];
  let at = 0;
  for (const start of lower.matchAll(/<(script|style)\b/g)) {
    if (start.index < at) continue;
    kept.push(html.slice(at, start.index), ' ');
    const end = lower.indexOf(`</${start[1]}`, start.index);
    if (end < 0) return kept.join('');
    at = end;
  }
  kept.push(html.slice(at));
  return kept.join('');
}

function readText(data: Buffer, words: Words): void {
  const start = data.subarray(0, MOST_TEXT);
  let text: string;
  if (start[0] === 0xff && start[1] === 0xfe) text = new TextDecoder('utf-16le').decode(start);
  else if (start[0] === 0xfe && start[1] === 0xff) text = new TextDecoder('utf-16be').decode(start);
  else {
    if (start.includes(0)) return; // Something else with the name of a text
    text = new TextDecoder().decode(start);
    // Old Windows programs
    if (text.includes('\ufffd') && data.length <= MOST_TEXT) text = new TextDecoder('windows-1252').decode(start);
  }
  if (/^\s*<(?:!doctype html|html)/i.test(text.slice(0, 1000))) {
    text = plain(withoutScripts(text), /^<\/?(?!(?:a|b|i|u|em|strong|span|font|small|sub|sup|mark)\b)/i);
  }
  words.add(text);
}

// ── Office ──

/** The parts of a ZIP file, by its list at the end. */
function partsOf(data: Buffer): Map<string, () => string> {
  let end = data.length - 22;
  for (const stop = Math.max(0, end - 65_536); end >= stop && data.readUInt32LE(end) !== 0x06054b50; ) end -= 1;
  if (end < 0 || data.readUInt32LE(end) !== 0x06054b50) throw new Error('No list of parts');
  let left = MOST_UNPACKED;
  const parts = new Map<string, () => string>();
  let at = data.readUInt32LE(end + 16);
  for (let n = data.readUInt16LE(end + 10); n > 0 && data.readUInt32LE(at) === 0x02014b50; n -= 1) {
    const [method, packed, nameLength, extra, note, start] = [data.readUInt16LE(at + 10), data.readUInt32LE(at + 20), data.readUInt16LE(at + 28), data.readUInt16LE(at + 30), data.readUInt16LE(at + 32), data.readUInt32LE(at + 42)];
    const name = data.toString('utf8', at + 46, at + 46 + nameLength);
    parts.set(name, () => {
      const from = start + 30 + data.readUInt16LE(start + 26) + data.readUInt16LE(start + 28);
      const raw = data.subarray(from, from + packed);
      const whole = method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: left });
      left = Math.max(1, left - whole.length);
      return whole.toString('utf8');
    });
    at += 46 + nameLength + extra + note;
  }
  return parts;
}

function readOffice(data: Buffer, words: Words): void {
  const parts = partsOf(data);
  const each = (names: RegExp, read: (xml: string) => string) => {
    for (const [name, open] of parts) if (names.test(name) && !words.full) words.add(read(open()));
  };
  if (parts.has('word/document.xml')) {
    // Without what was deleted while changes were recorded, and without the formulas of fields
    each(/^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/, (xml) =>
      plain(xml.replace(/<w:(delText|instrText)\b[^<>]*>[^<]*<\/w:\1>/g, ''), /^<(\/w:p\b|w:tab\b|w:br\b|w:cr\b)/));
  } else if (parts.has('ppt/presentation.xml')) {
    each(/^ppt\/(slides|notesSlides)\/[^/]+\.xml$/, (xml) => plain(xml, /^<(\/a:p\b|a:br\b|a:tab\b)/));
  } else if (parts.has('xl/workbook.xml')) {
    each(/^xl\/(sharedStrings|comments\d*)\.xml$/, (xml) => plain(xml, /^<\/(si|comment)\b/));
    // Numbers, dates and words that stand in the cell itself. The others are only numbers of a line in the list above.
    each(/^xl\/worksheets\/[^/]+\.xml$/, (xml) => {
      const found: string[] = [];
      for (const [, about, inside] of xml.matchAll(/<c\b([^<>]*)>((?:(?!<\/?c\b)[\s\S])*)<\/c>/g)) {
        if (!/\bt="s"/.test(about!)) found.push(plain(inside!.replace(/<f\b[^<>]*>[^<]*<\/f>/g, ''), /^<\/(v|is)\b/));
      }
      return found.join(' ');
    });
    each(/^xl\/workbook\.xml$/, (xml) => [...xml.matchAll(/<sheet\b[^<>]*\bname="([^"<>]*)"/g)].map((m) => decoded(m[1]!)).join(' '));
  } else if (parts.has('content.xml')) {
    each(/^content\.xml$/, (xml) => plain(xml, /^<(\/text:(p|h)\b|text:(s|tab|line-break)\b|\/table:table-cell\b)/));
  }
}

// ── PDF ──

/** Many PDF files hold the letters as they are drawn. These Tamil vowels are drawn before the letter that they follow. */
function tamil(text: string): string {
  return /(?:^|[^\u0b95-\u0bb9])[\u0bc6-\u0bc8][\u0b95-\u0bb9]/.test(text) ? text.replace(/([\u0bc6-\u0bc8])([\u0b95-\u0bb9])/g, '$2$1') : text;
}

async function readPdf(data: Buffer, words: Words, until: number): Promise<void> {
  const pdf = await getDocumentProxy(new Uint8Array(data), { isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  for (let n = 1; n <= pdf.numPages && !words.full && Date.now() < until; n += 1) {
    const page = await pdf.getPage(n);
    const { items } = (await page.getTextContent()) as { items: Array<{ str?: string; hasEOL?: boolean }> };
    const text = items.map((i) => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join('');
    words.add(tamil(text.replace(/(\p{L})-\n(?=\p{Ll})/gu, '$1'))); // Words that were divided at the end of a line
    page.cleanup();
  }
}

async function read(file: string): Promise<string[]> {
  const { size } = fs.statSync(file);
  if (!size) return [];
  const words = new Words();
  const head = Buffer.alloc(Math.min(size, 1024));
  const handle = fs.openSync(file, 'r');
  try {
    fs.readSync(handle, head, 0, head.length, 0);
    // By what is inside: the same content can have several names
    const kind = head.includes('%PDF-') ? 'pdf' : head.length > 3 && head.readUInt32LE(0) === 0x04034b50 ? 'office' : 'text';
    if (kind !== 'text' && size > MOST_FILE) return [];
    const data = Buffer.alloc(kind === 'text' ? Math.min(size, MOST_TEXT) : size);
    for (let at = 0; at < data.length; ) {
      const got = fs.readSync(handle, data, at, data.length - at, at);
      if (!got) break;
      at += got;
    }
    if (kind === 'pdf') await readPdf(data, words, Date.now() + ENOUGH_MS);
    else if (kind === 'office') readOffice(data, words);
    else readText(data, words);
  } finally {
    fs.closeSync(handle);
  }
  return [...words.all];
}

process.on('disconnect', () => process.exit());
process.on('message', ({ file }: { file: string }) => {
  read(file).then(
    (words) => process.send!({ words }),
    (err: unknown) => process.send!({ error: err instanceof Error ? err.message : 'unknown error' })
  );
});
process.send!({ ready: true });
