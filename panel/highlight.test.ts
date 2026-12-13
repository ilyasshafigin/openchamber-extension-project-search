import { describe, expect, test } from 'bun:test';
import { highlightPreview, previewLanguage } from './highlight';

describe('preview language detection', () => {
  test('recognizes extensions without treating directories or dotfiles as extensions', () => {
    expect(previewLanguage('src/Foo.KTS')).toBe('kotlin');
    expect(previewLanguage('C:\\src\\view.test.TSX')).toBe('tsx');
    expect(previewLanguage('src/name.mts')).toBe('typescript');
    expect(previewLanguage('src.ts/README')).toBeUndefined();
    expect(previewLanguage('.json')).toBeUndefined();
    expect(previewLanguage('file.unknown')).toBeUndefined();
    expect(previewLanguage('file.constructor')).toBeUndefined();
  });
});

describe('preview highlighting', () => {
  test('preserves Kotlin multiline text and colors tokens', async () => {
    const lines = ['fun main() {', '  val s = """hello', 'world"""', '  println(s)', '}', ''];
    const result = await highlightPreview('Main.kt', lines);
    expect(result).not.toBeNull();
    expect(result!.map((line) => line.map((token) => token.content).join(''))).toEqual(lines);
    expect(result!.flat().some((token) => token.color?.includes('--oc-syntax-'))).toBe(true);
  });

  test('preserves TypeScript and falls back for unsupported text', async () => {
    const lines = ['const x: string = "<tag>";', '', '// comment'];
    const result = await highlightPreview('src/x.ts', lines);
    expect(result).not.toBeNull();
    expect(result!.map((line) => line.map((token) => token.content).join(''))).toEqual(lines);
    expect(await highlightPreview('README.unknown', lines)).toBeNull();
    expect(await highlightPreview('large.ts', ['x'.repeat(200_001)])).toBeNull();
  });

  test.each([
    ['Main.kt', 'fun main() = println("hi")'], ['Main.java', 'class Main {}'],
    ['x.js', 'const x = 1;'], ['x.jsx', 'const x = <div />;'],
    ['x.ts', 'const x: number = 1;'], ['x.tsx', 'const x = <div />;'],
    ['x.json', '{"x": 1}'], ['x.jsonc', '{ /* x */ "x": 1 }'],
    ['x.py', 'def main(): pass'], ['x.sh', 'echo "hi"'],
    ['x.yaml', 'key: value'], ['x.xml', '<root>value</root>'],
    ['x.html', '<p>hello</p>'], ['x.css', 'p { color: red; }'],
  ])('highlights %s without altering text', async (path, source) => {
    const result = await highlightPreview(path, [source]);
    expect(result).not.toBeNull();
    expect(result![0].map((token) => token.content).join('')).toBe(source);
    expect(result![0].some((token) => token.color?.includes('--oc-syntax-'))).toBe(true);
  });
});
