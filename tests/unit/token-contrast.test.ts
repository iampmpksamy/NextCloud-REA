import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

type Rgb = [number, number, number];
const css = fs.readFileSync(path.resolve(import.meta.dirname, '../../packages/design-tokens/src/tokens.css'), 'utf8');

function tokens(selector: string): Map<string, string> {
  const start = css.indexOf(selector);
  const block = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return new Map([...block.matchAll(/--dainas-([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
function over(value: string, below: Rgb): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) return [0, 2, 4].map((i) => Number.parseInt(hex[1]!.slice(i, i + 2), 16)) as Rgb;
  const [r, g, b, a] = value.match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
  return [r, g, b].map((c, i) => c * a + below[i]! * (1 - a)) as Rgb;
}
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe.each([
  ['light', ':root'],
  ['dark', "[data-theme='dark']"]
])('%s theme meets WCAG 2.2 AA', (_name, selector) => {
  const t = tokens(selector);
  const surface = over(t.get('bg-surface')!, [0, 0, 0]);
  const color = (name: string, below: Rgb = surface) => over(t.get(name)!, below);

  it('for text on every background', () => {
    for (const text of ['text-primary', 'text-secondary', 'text-muted']) {
      for (const bg of ['bg-canvas', 'bg-surface', 'bg-subtle']) {
        expect(ratio(color(text), color(bg)), `${text} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(ratio(color('text-on-accent'), color('accent'))).toBeGreaterThanOrEqual(4.5);
  });

  it('for status text on its own tint', () => {
    for (const tone of ['accent', 'success', 'warning', 'danger']) {
      expect(ratio(color(tone), color(`${tone}-tint`)), tone).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('for the borders of form controls', () => {
    for (const bg of ['bg-canvas', 'bg-surface']) {
      expect(ratio(color('border-control'), color(bg)), bg).toBeGreaterThanOrEqual(3);
    }
  });
});
