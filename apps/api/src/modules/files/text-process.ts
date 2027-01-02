import fs from 'node:fs';
import os from 'node:os';
import zlib from 'node:zlib';
import { readPdf } from './pdf.ts';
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

/** The names of the signs from 160 to 255, in their order. */
const LATIN =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml';
const NAMED = new Map<string, string>([
  ...LATIN.split(' ').map((name, i): [string, string] => [name, String.fromCharCode(160 + i)]),
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"],
  ['OElig', 'Œ'], ['oelig', 'œ'], ['Scaron', 'Š'], ['scaron', 'š'], ['Yuml', 'Ÿ'], ['zwj', ''], ['zwnj', '']
]);
const decoded = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|(\w{2,8}));/g, (_all, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED.get(name) ?? ' ';
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
  });

interface Tag { name: string; close: boolean; empty: boolean; about: string; /** Up to the next tag. */ text: string }
/** Every tag with what follows it. The names without the part before the colon, which each program chooses itself. */
function* tagsOf(xml: string): Generator<Tag> {
  for (const [, close, name, about, text] of xml.matchAll(/<(\/?)(?:[\w.-]+:)?([\w.-]+)([^<>]*)>([^<]*)/g)) {
    yield { name: name!, close: close === '/', empty: about!.endsWith('/'), about: about!, text: text! };
  }
}
/** All text. Every tag ends a word, except those that only change how a part of it looks. */
function allText(xml: string, inline: RegExp, skip?: string): string {
  const found: string[] = [];
  let skipping = false;
  for (const { name, close, empty, text } of tagsOf(xml)) {
    if (name === skip && !empty) skipping = !close;
    if (skipping) continue;
    found.push(inline.test(name) ? '' : ' ', text);
  }
  return decoded(found.join(''));
}
/** Only what stands in <t>, as in all files of Microsoft Office. One word can lie in several of them. */
function officeText(xml: string, ends: RegExp): string {
  const found: string[] = [];
  for (const { name, close, empty, text } of tagsOf(xml)) {
    if (name === 't') found.push(close || empty ? '' : text);
    else if (ends.test(name)) found.push(' ');
  }
  return decoded(found.join(''));
}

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

/** More broken places than letters outside of English? One by one: a list of millions of letters alone would nearly fill the memory. */
function mostlyBroken(text: string): boolean {
  let more = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) more += 1;
    else if (code > 0x7f) more -= 1;
  }
  return more > 0;
}
function textOf(data: Buffer, cut: boolean): string {
  const as = (encoding: string) => new TextDecoder(encoding).decode(data, { stream: cut }); // A letter may be cut in half
  if (data[0] === 0xff && data[1] === 0xfe) return as('utf-16le');
  if (data[0] === 0xfe && data[1] === 0xff) return as('utf-16be');
  if (data.includes(0)) return ''; // Something else with the name of a text
  const text = as('utf-8');
  // Old Windows programs. A few broken places in a large file are something else.
  return mostlyBroken(text) ? as('windows-1252') : text;
}

function readText(data: Buffer, cut: boolean, words: Words): void {
  const text = textOf(data, cut);
  const html = /^\s*(?:<!--[^>]*>\s*)?<(?:!doctype html|html)/i.test(text.slice(0, 1000));
  words.add(html ? allText(`<html>${withoutScripts(text)}`, /^(?:a|b|i|u|em|strong|span|font|small|sub|sup|mark|wbr)$/i) : text);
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

/** Numbers, and words that stand in the cell itself. The others are only numbers of a line in the list of all words. */
function sheetText(xml: string): string {
  const found: string[] = [];
  let listed = false;
  for (const { name, close, empty, about, text } of tagsOf(xml)) {
    if (name === 'c') {
      listed = !close && /\bt="s"/.test(about);
      found.push(' ');
    } else if (!close && !empty && (name === 't' || (name === 'v' && !listed))) found.push(text);
  }
  return decoded(found.join(''));
}

function readOffice(data: Buffer, words: Words): void {
  const parts = partsOf(data);
  const names = [...parts.keys()];
  let wrong: unknown = null;
  const each = (which: RegExp, read: (xml: string) => string) => {
    for (const name of names) {
      if (!which.test(name) || words.full) continue;
      try {
        words.add(read(parts.get(name)!()));
      } catch (err) {
        wrong ??= err; // Damaged or too large. The other parts still count.
      }
    }
  };
  if (names.some((n) => /^word\/document\d*\.xml$/.test(n))) {
    each(/^word\/(document\d*|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/, (xml) => officeText(xml, /^(?:p|tab|br|cr|txbxContent)$/));
  } else if (parts.has('ppt/presentation.xml')) {
    each(/^ppt\/(slides|notesSlides)\/[^/]+\.xml$/, (xml) => officeText(xml, /^(?:p|br|tab)$/));
  } else if (parts.has('xl/workbook.xml')) {
    each(/^xl\/workbook\.xml$/, (xml) => decoded([...tagsOf(xml)].filter((t) => t.name === 'sheet').map((t) => /\bname="([^"]*)"/.exec(t.about)?.[1] ?? '').join(' ')));
    each(/^xl\/(sharedStrings|comments\d*)\.xml$/, (xml) => officeText(xml, /^(?:si|comment)$/));
    each(/^xl\/worksheets\/[^/]+\.xml$/, sheetText);
  } else if (parts.has('content.xml')) {
    // Without what was deleted while changes were recorded
    each(/^content\.xml$/, (xml) => allText(xml, /^(?:span|a|bookmark(?:-start|-end)?|soft-page-break)$/, 'tracked-changes'));
  }
  if (wrong && !words.all.size) throw wrong;
}

// ── All ──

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
    const until = Date.now() + ENOUGH_MS;
    if (kind === 'pdf') {
      await readPdf(data, (text) => {
        words.add(text);
        // Words that were divided at the end of a line, once more as a whole
        // eslint-disable-next-line no-control-regex
        for (const [, one, two] of text.matchAll(/(\p{L}+)[-\u00ad\u0002\ufffe]\r?\n?(\p{Ll}+)/gu)) words.add(one! + two!);
      }, () => !words.full && Date.now() < until);
    }
    else if (kind === 'office') readOffice(data, words);
    else readText(data, size > data.length, words);
  } finally {
    fs.closeSync(handle);
  }
  return [...words.all];
}

process.on('disconnect', () => process.exit());
process.on('message', ({ file }: { file: string }) => {
  read(file).then(
    (words) => process.send!({ words }),
    (err: unknown) => {
      if (err instanceof WebAssembly.RuntimeError) process.exit(1); // The reader of PDF files is of no use after this
      // The disk, and not the file
      const trouble = err instanceof Error && 'syscall' in err;
      process.send!({ [trouble ? 'trouble' : 'error']: err instanceof Error ? err.message : 'unknown error' });
    }
  );
});
process.send!({ ready: true });
