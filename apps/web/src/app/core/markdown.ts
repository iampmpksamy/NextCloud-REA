/** The part of Markdown that notes use. It gives back data, never HTML, so nothing in a note can run. */
export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  struck?: boolean;
  code?: boolean;
  /** Only http, https and mailto. */
  href?: string;
}
export interface ListLine {
  depth: number;
  /** Of an ordered list: its number. */
  number: number | null;
  /** Null: nothing to tick. */
  checked: boolean | null;
  /** In the text, from 0. */
  line: number;
  spans: Span[];
}
export type Block =
  | { kind: 'heading'; level: number; spans: Span[] }
  | { kind: 'text' | 'quote'; lines: Span[][] }
  | { kind: 'list'; items: ListLine[] }
  | { kind: 'code'; text: string }
  | { kind: 'line' };

const ITEM = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
/** `# Title ##` without the signs at its end. By hand, because a search pattern for it takes minutes for a long line. */
function withoutEnd(text: string): string {
  const all = text.trimEnd();
  let end = all.length;
  while (all[end - 1] === '#') end -= 1;
  return end === 0 || /\s/.test(all[end - 1]!) ? all.slice(0, end).trimEnd() : all;
}
const RULE = /^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/;

export function parseMarkdown(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.split(/\r?\n/);
  let open: Block | null = null;
  const begin = <T extends Block>(b: T): T => {
    blocks.push(b);
    open = b;
    return b;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      const code: string[] = [];
      while ((i += 1) < lines.length && !lines[i]!.trim().startsWith(fence)) code.push(lines[i]!);
      blocks.push({ kind: 'code', text: code.join('\n') });
      open = null;
      continue;
    }
    const now = open as Block | null;
    if (!line.trim()) {
      // A list goes on after an empty line, a text does not
      if (now?.kind !== 'list') open = null;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1]!.length, spans: spansOf(withoutEnd(heading[2]!)) });
      open = null;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ kind: 'line' });
      open = null;
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      const list = now?.kind === 'list' ? now : begin({ kind: 'list', items: [] as ListLine[] });
      const depth = Math.min(Math.floor(item[1]!.replace(/\t/g, '    ').length / 2), 5);
      list.items.push({ depth, number: item[2] ? Number(item[2]) : null, checked: item[3] === undefined ? null : item[3] !== ' ', line: i, spans: spansOf(item[4]!) });
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    const kind = quote ? 'quote' : 'text';
    const same = now?.kind === kind ? now : begin({ kind, lines: [] as Span[][] });
    (same as { lines: Span[][] }).lines.push(spansOf(quote ? quote[1]! : line.trim()));
  }
  return blocks;
}

const MARKS: Array<[RegExp, (m: RegExpExecArray, style: Omit<Span, 'text'>) => Span[]]> = [
  [/^`([^`]+)`/, (m, s) => [{ ...s, code: true, text: m[1]! }]],
  [/^\*\*(?=\S)(.{1,2000}?\S|\S)\*\*(?!\*)/, (m, s) => spansOf(m[1]!, { ...s, bold: true })],
  [/^__(?=\S)(.{1,2000}?\S|\S)__(?![\p{L}\d_])/u, (m, s) => spansOf(m[1]!, { ...s, bold: true })],
  [/^~~(?=\S)(.{1,2000}?\S|\S)~~/, (m, s) => spansOf(m[1]!, { ...s, struck: true })],
  [/^\*(?=[^\s*])(.{1,2000}?[^\s*]|[^\s*])\*(?!\*)/, (m, s) => spansOf(m[1]!, { ...s, italic: true })],
  [/^_(?=[^\s_])(.{1,2000}?[^\s_]|[^\s_])_(?![\p{L}\d_])/u, (m, s) => spansOf(m[1]!, { ...s, italic: true })],
  [
    /^\[([^[\]]{1,1000})\]\(\s*<?([^\s()<>]{1,2000}(?:\([^\s()]{0,500}\))?[^\s()<>]{0,500})>?\s*\)/,
    (m, s) => {
      const href = safeLink(m[2]!);
      return href ? spansOf(m[1]!, { ...s, href }) : [{ ...s, text: m[0] }];
    }
  ]
];

export function spansOf(text: string, style: Omit<Span, 'text'> = {}): Span[] {
  const found: Span[] = [];
  let plain = '';
  const end = () => {
    if (plain) found.push({ ...style, text: plain });
    plain = '';
  };
  scan: for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if (c === '\\' && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? '')) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if ('`*_~['.includes(c) && !(c === '_' && /[\p{L}\d_]/u.test(text[i - 1] ?? ''))) {
      const rest = text.slice(i, i + 4000);
      for (const [pattern, make] of MARKS) {
        const m = pattern.exec(rest);
        if (!m) continue;
        end();
        found.push(...make(m, style));
        i += m[0].length;
        continue scan;
      }
    }
    if (c === 'h' && !style.href && !/[\p{L}\d]/u.test(text[i - 1] ?? '')) {
      const url = /^https?:\/\/[^\s<>"]{1,2000}/.exec(text.slice(i, i + 2010))?.[0].replace(/[.,;:!?'")\]*_]+$/, '');
      const href = url && safeLink(url);
      if (href) {
        end();
        found.push({ ...style, text: url, href });
        i += url.length;
        continue;
      }
    }
    plain += c;
    i += 1;
  }
  end();
  return found;
}

/** Null: nothing that a click should open. */
export function safeLink(text: string): string | null {
  try {
    const url = new URL(text);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

/** The same text, with one line ticked or not. */
export function tick(text: string, line: number, on: boolean): string {
  const lines = text.split('\n');
  lines[line] = lines[line]!.replace(/\[[ xX]\]/, on ? '[x]' : '[ ]');
  return lines.join('\n');
}
