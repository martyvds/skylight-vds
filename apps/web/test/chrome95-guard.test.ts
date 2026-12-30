import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The kiosk runs Android System WebView 95. esbuild lowers syntax, but it does
 * not polyfill APIs or rewrite CSS features, so guard the source.
 */
const SRC = path.resolve(__dirname, '../src');

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.(tsx?|css)$/.test(e.name) ? [p] : [];
  });
}

const FORBIDDEN: Array<[RegExp, string]> = [
  [/\.toSorted\(|\.toReversed\(|\.toSpliced\(|\.with\(/, 'change-array-by-copy (Chrome 110)'],
  [/\.findLast(Index)?\(/, 'findLast (Chrome 97)'],
  [/structuredClone\(/, 'structuredClone (Chrome 98)'],
  [/Object\.groupBy|Map\.groupBy/, 'groupBy (Chrome 117)'],
  [/:has\(/, ':has() (Chrome 105)'],
  [/color-mix\(/, 'color-mix() (Chrome 111)'],
  [/\boklch\(|\boklab\(/, 'oklch/oklab (Chrome 111)'],
  [/@container|container-type/, 'container queries (Chrome 105)'],
  [/@property/, '@property (Chrome 85 ok, but avoided with Tailwind v4 patterns)'],
  [/\bdvh\b|\bsvh\b|\blvh\b/, 'dynamic viewport units (Chrome 108)'],
  [/\.at\(/, 'Array.prototype.at (Chrome 92, but avoided for older WebViews)'],
  [/Object\.hasOwn\(/, 'Object.hasOwn (Chrome 93, but avoided for older WebViews)'],
  [/light-dark\(/, 'light-dark() (Chrome 123)'],
];

describe('Chrome 95 compatibility guard', () => {
  for (const file of files(SRC)) {
    it(path.relative(SRC, file), () => {
      const text = fs.readFileSync(file, 'utf8');
      for (const [re, why] of FORBIDDEN) {
        expect(re.test(text), `${why} in ${file}`).toBe(false);
      }
      if (/backdrop-filter:/.test(text)) {
        const std = (text.match(/(^|[^-])backdrop-filter:/gm) ?? []).length;
        const webkit = (text.match(/-webkit-backdrop-filter:/g) ?? []).length;
        expect(webkit, 'pair backdrop-filter with -webkit-backdrop-filter').toBe(std);
      }
    });
  }
});
