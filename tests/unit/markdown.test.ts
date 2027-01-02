import { describe, expect, it } from 'vitest';
import { byDay, dayName } from '../../apps/web/src/app/core/days';
import { parseMarkdown, safeLink, spansOf, tick } from '../../apps/web/src/app/core/markdown';

describe('Markdown of notes', () => {
  it('knows headings, texts, lists, things to tick, quotes and code', () => {
    const blocks = parseMarkdown('# One #\r\ntext\nmore\n\n- a\n  1. b\n\n- [x] c\n- [ ] d\n> said\n```js\n# no heading\n```\n---\nend');
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'text', 'list', 'quote', 'code', 'line', 'text']);
    expect(blocks[0]).toEqual({ kind: 'heading', level: 1, spans: [{ text: 'One' }] });
    expect(blocks[1]).toEqual({ kind: 'text', lines: [[{ text: 'text' }], [{ text: 'more' }]] });
    expect((blocks[2] as { items: unknown[] }).items).toEqual([
      { depth: 0, number: null, checked: null, line: 4, spans: [{ text: 'a' }] },
      { depth: 1, number: 1, checked: null, line: 5, spans: [{ text: 'b' }] },
      { depth: 0, number: null, checked: true, line: 7, spans: [{ text: 'c' }] },
      { depth: 0, number: null, checked: false, line: 8, spans: [{ text: 'd' }] }
    ]);
    expect(blocks[4]).toEqual({ kind: 'code', text: '# no heading' });
    expect(parseMarkdown('')).toEqual([]);
  });

  it('is quick with a very long heading, and takes away only signs that stand alone at its end', () => {
    const start = performance.now();
    for (const long of [' '.repeat(100_000), '#'.repeat(100_000), ' #'.repeat(50_000)]) parseMarkdown(`# a${long}b`);
    expect(performance.now() - start).toBeLessThan(1000);
    const heading = (t: string) => parseMarkdown(t)[0];
    expect(heading('## C#')).toEqual({ kind: 'heading', level: 2, spans: [{ text: 'C#' }] });
    expect(heading('## a # b ##  ')).toEqual({ kind: 'heading', level: 2, spans: [{ text: 'a # b' }] });
  });

  it('knows bold, italic, struck, code and links', () => {
    expect(spansOf('a **b _c_** `*d*` ~~e~~ \\*f\\*')).toEqual([
      { text: 'a ' }, { text: 'b ', bold: true }, { text: 'c', bold: true, italic: true }, { text: ' ' }, { text: '*d*', code: true }, { text: ' ' }, { text: 'e', struck: true }, { text: ' *f*' }
    ]);
    for (const plain of ['snake_case_name', '2 * 3 * 4', '** no **', 'a*', '_', '[x]', '[x](', 'http://']) expect(spansOf(plain).map((s) => s.text).join(''), plain).toBe(plain);
    expect(spansOf('2 * 3 * 4')).toEqual([{ text: '2 * 3 * 4' }]);
    expect(spansOf('see (https://example.org/a_b), [this](https://example.org/x_(y))')).toEqual([
      { text: 'see (' }, { text: 'https://example.org/a_b', href: 'https://example.org/a_b' }, { text: '), ' }, { text: 'this', href: 'https://example.org/x_(y)' }
    ]);
  });

  it('never makes a link that runs something', () => {
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:x', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', '/files', 'blob:https://x/1']) {
      expect(safeLink(bad), bad).toBeNull();
      expect(spansOf(`[a](${bad})`).some((s) => s.href), bad).toBe(false);
    }
    expect(safeLink('mailto:a@b.example')).toBe('mailto:a@b.example');
  });

  it('is quick also with a text that is made to be slow', () => {
    const start = performance.now();
    for (const c of ['*', '**a', '_a ', '[', '[a](', '`', '~~a', '> ', '- [ ] ', '#', 'https://', '*a_b']) parseMarkdown(c.repeat(20_000));
    expect(performance.now() - start).toBeLessThan(10_000);
  });

  it('ticks exactly one line', () => {
    expect(tick('- [ ] a\n- [x] b', 0, true)).toBe('- [x] a\n- [x] b');
    expect(tick('- [ ] a\n- [x] b [x]', 1, false)).toBe('- [ ] a\n- [ ] b [x]');
  });
});

describe('Days', () => {
  it('have names, and keep the order', () => {
    const now = new Date(2027, 0, 1, 12);
    expect([new Date(2027, 0, 1), new Date(2026, 11, 31, 23, 59)].map((d) => dayName(d, now))).toEqual(['Today', 'Yesterday']);
    expect(dayName(new Date(2026, 11, 30), now)).toContain('2026');
    const at = (d: Date) => ({ at: d.toISOString() });
    expect(byDay([at(new Date(2026, 5, 2, 9)), at(new Date(2026, 5, 2, 1)), at(new Date(2026, 5, 1, 23))]).map((g) => g.items.length)).toEqual([2, 1]);
  });
});
