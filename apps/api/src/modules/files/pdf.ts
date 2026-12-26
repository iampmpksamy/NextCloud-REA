import { PDFiumLibrary } from '@hyzyla/pdfium';

/** The functions of PDFium that are used here. Numbers are addresses in its own memory. */
interface Pdfium {
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  HEAPF64: Float64Array;
  HEAPU16: Uint16Array;
  _malloc(bytes: number): number;
  _free(at: number): void;
  _FPDF_LoadMemDocument(at: number, bytes: number, password: number): number;
  _FPDF_CloseDocument(doc: number): void;
  _FPDF_GetPageCount(doc: number): number;
  _FPDF_LoadPage(doc: number, n: number): number;
  _FPDF_ClosePage(page: number): void;
  _FPDFText_LoadPage(page: number): number;
  _FPDFText_ClosePage(text: number): void;
  _FPDFText_CountChars(text: number): number;
  _FPDFText_GetText(text: number, from: number, count: number, to: number): number;
  _FPDFText_GetUnicode(text: number, i: number): number;
  _FPDFText_IsGenerated(text: number, i: number): number;
  _FPDFText_GetTextObject(text: number, i: number): number;
  _FPDFPageObj_CountMarks(object: number): number;
  _FPDFPageObj_GetMark(object: number, i: number): number;
  _FPDFPageObjMark_GetParamStringValue(mark: number, key: number, to: number, bytes: number, needed: number): number;
  _FPDFText_GetFontSize(text: number, i: number): number;
  _FPDFText_GetCharBox(text: number, i: number, left: number, right: number, bottom: number, top: number): number;
  _FPDFPage_CountObjects(page: number): number;
  _FPDFPage_GetObject(page: number, i: number): number;
  _FPDFPageObj_GetType(object: number): number;
  _FPDFPageObj_GetBounds(object: number, left: number, bottom: number, right: number, top: number): number;
}
interface Letter { sign: string; left: number; right: number; bottom: number; top: number; size: number }
interface Piece { left: number; right: number; bottom: number; top: number }

const TEXT_OBJECT = 1;
const MOST_CHARS = 200_000;
const MOST_PIECES = 20_000;
/** From Hindi to Sinhala. Several signs make one letter there, and PDFium divides words between them. */
const INDIC = /[\u0900-\u0dff]/;
const ARABIC = /^[\u0600-\u08ff\ufb50-\ufdff\ufe70-\ufefc]+$/;
const SPECIAL = /[\u0600-\u0dff\ufb50-\ufefc]/;

let ready: Promise<Pdfium> | null = null;
const pdfium = () => (ready ??= PDFiumLibrary.init().then((library) => (library as unknown as { module: Pdfium }).module));

/** The largest empty part between two letters. A piece without any width is a space. */
function isDivided(pieces: Piece[], a: Letter, b: Letter): boolean {
  if (b.left < a.left - a.size) return true; // The next line
  if (b.left <= a.right) return false;
  const [bottom, top] = [Math.min(a.bottom, b.bottom) - 1, Math.max(a.top, b.top) + 1];
  let at = a.right;
  let widest = 0;
  for (const p of pieces) {
    if (p.left >= b.left) break;
    if (p.top < bottom || p.bottom > top) continue;
    if (p.right - p.left < 0.01 && p.left > a.right - a.size / 10) return true; // Letters may reach over it a little
    if (p.right <= at) continue;
    widest = Math.max(widest, p.left - at);
    at = Math.max(at, p.right);
  }
  return Math.max(widest, b.left - at) > a.size / 4;
}

/**
 * A program can say which text a group of shapes stands for. PDFium gives this text for the group, but where two
 * groups overlap a little, as in Tamil with some fonts, it gives each of them again and again.
 */
function repeated(m: Pdfium, text: number, at: number): (i: number) => boolean {
  const key = at + 40; // Behind the places that bySight uses
  m.HEAPU8.set(Buffer.from('ActualText\0'), key);
  const groupOf = (object: number): number => {
    for (let n = m._FPDFPageObj_CountMarks(object) - 1; n >= 0; n -= 1) {
      const mark = m._FPDFPageObj_GetMark(object, n);
      if (m._FPDFPageObjMark_GetParamStringValue(mark, key, 0, 0, at + 32)) return mark;
    }
    return 0; // Other marks, such as those of a paragraph, say nothing about the text
  };
  const done = new Set<number>();
  let [object, group, again] = [0, 0, false];
  return (i) => {
    const now = m._FPDFText_GetTextObject(text, i);
    if (now === object) return again;
    object = now;
    const next = now ? groupOf(now) : 0;
    if (next !== group) again = done.has(next);
    group = next;
    if (next) done.add(next);
    return again;
  };
}

/** By where the letters stand, for scripts in which their order in the file says too little. */
function bySight(m: Pdfium, page: number, text: number, count: number, at: number): string {
  const pieces: Piece[] = [];
  for (let i = 0, n = Math.min(m._FPDFPage_CountObjects(page), MOST_PIECES); i < n; i += 1) {
    const object = m._FPDFPage_GetObject(page, i);
    if (m._FPDFPageObj_GetType(object) !== TEXT_OBJECT) continue;
    m._FPDFPageObj_GetBounds(object, at, at + 4, at + 8, at + 12);
    const [left, bottom, right, top] = m.HEAPF32.subarray(at / 4, at / 4 + 4) as unknown as [number, number, number, number];
    pieces.push({ left, right, bottom, top });
  }
  pieces.sort((a, b) => a.left - b.left);

  const isRepeated = repeated(m, text, at);
  let found = '';
  let word: Letter[] = [];
  const end = (sign: string) => {
    // Written from right to left, whatever the order in the file is
    if (ARABIC.test(word.map((l) => l.sign).join(''))) word.sort((a, b) => b.left - a.left);
    found += word.map((l) => l.sign).join('') + sign;
    word = [];
  };
  for (let i = 0; i < count; i += 1) {
    const sign = String.fromCodePoint(m._FPDFText_GetUnicode(text, i) || 32);
    const last = word.at(-1);
    if (/\s/.test(sign)) {
      if (/[\r\n]/.test(sign) || !m._FPDFText_IsGenerated(text, i) || !last || !INDIC.test(last.sign)) end(sign);
      continue;
    }
    if (isRepeated(i)) continue;
    m._FPDFText_GetCharBox(text, i, at, at + 8, at + 16, at + 24);
    const [left, right, bottom, top] = m.HEAPF64.subarray(at / 8, at / 8 + 4) as unknown as [number, number, number, number];
    const letter = { sign, left, right, bottom, top, size: m._FPDFText_GetFontSize(text, i) };
    if (last && INDIC.test(last.sign + sign) && isDivided(pieces, last, letter)) end(' ');
    word.push(letter);
  }
  end('');
  return found;
}

function textOf(m: Pdfium, page: number): string {
  const text = m._FPDFText_LoadPage(page);
  if (!text) return '';
  const count = Math.min(m._FPDFText_CountChars(text), MOST_CHARS);
  const at = m._malloc(Math.max(64, 2 * (count + 1)));
  try {
    const written = count > 0 ? m._FPDFText_GetText(text, 0, count, at) : 0;
    const plain = Buffer.from(m.HEAPU8.subarray(at, at + 2 * Math.max(0, written - 1))).toString('utf16le');
    return SPECIAL.test(plain) ? bySight(m, page, text, count, at) : plain;
  } finally {
    m._free(at);
    m._FPDFText_ClosePage(text);
  }
}

/** Page by page, as long as `more` says so. */
export async function readPdf(data: Buffer, take: (text: string) => void, more: () => boolean): Promise<void> {
  const m = await pdfium();
  const at = m._malloc(data.length);
  if (!at) throw new Error('This PDF file is too large.');
  m.HEAPU8.set(data, at);
  const doc = m._FPDF_LoadMemDocument(at, data.length, 0);
  try {
    if (!doc) throw new Error('This PDF file cannot be opened. It may be damaged or have a password.');
    for (let n = 0, pages = m._FPDF_GetPageCount(doc); n < pages && more(); n += 1) {
      const page = m._FPDF_LoadPage(doc, n);
      if (!page) continue;
      take(textOf(m, page));
      m._FPDF_ClosePage(page);
    }
  } finally {
    if (doc) m._FPDF_CloseDocument(doc);
    m._free(at);
  }
}
