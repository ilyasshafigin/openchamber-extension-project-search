import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import kotlin from 'shiki/dist/langs/kotlin.mjs';
import java from 'shiki/dist/langs/java.mjs';
import javascript from 'shiki/dist/langs/javascript.mjs';
import jsx from 'shiki/dist/langs/jsx.mjs';
import typescript from 'shiki/dist/langs/typescript.mjs';
import tsx from 'shiki/dist/langs/tsx.mjs';
import json from 'shiki/dist/langs/json.mjs';
import jsonc from 'shiki/dist/langs/jsonc.mjs';
import python from 'shiki/dist/langs/python.mjs';
import shellscript from 'shiki/dist/langs/shellscript.mjs';
import yaml from 'shiki/dist/langs/yaml.mjs';
import xml from 'shiki/dist/langs/xml.mjs';
import html from 'shiki/dist/langs/html.mjs';
import css from 'shiki/dist/langs/css.mjs';

type Language = 'kotlin' | 'java' | 'javascript' | 'jsx' | 'typescript' | 'tsx' | 'json' | 'jsonc' | 'python' | 'shellscript' | 'yaml' | 'xml' | 'html' | 'css';
export type PreviewToken = { content: string; color?: string };

const extensions: Record<string, Language> = {
  kt: 'kotlin', kts: 'kotlin', java: 'java', js: 'javascript', mjs: 'javascript', cjs: 'javascript',
  jsx: 'jsx', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  json: 'json', jsonc: 'jsonc', py: 'python', pyi: 'python', sh: 'shellscript', bash: 'shellscript',
  zsh: 'shellscript', yaml: 'yaml', yml: 'yaml', xml: 'xml', html: 'html', htm: 'html', css: 'css',
};

export function previewLanguage(path: string): Language | undefined {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const dot = name.lastIndexOf('.');
  const ext = name.slice(dot + 1);
  return dot > 0 && Object.hasOwn(extensions, ext) ? extensions[ext] : undefined;
}

const theme = {
  name: 'preview', type: 'dark' as const,
  colors: { 'editor.foreground': 'var(--oc-fg)', 'editor.background': 'var(--oc-bg)' },
  tokenColors: [
    { scope: ['keyword', 'storage'], settings: { foreground: 'var(--oc-syntax-keyword, var(--oc-primary, var(--oc-fg)))' } },
    { scope: ['string'], settings: { foreground: 'var(--oc-syntax-string, var(--oc-fg))' } },
    { scope: ['constant.numeric', 'constant.language'], settings: { foreground: 'var(--oc-syntax-number, var(--oc-primary, var(--oc-fg)))' } },
    { scope: ['entity.name.function', 'support.function'], settings: { foreground: 'var(--oc-syntax-function, var(--oc-primary, var(--oc-fg)))' } },
    { scope: ['entity.name.type', 'entity.name.class', 'entity.name.tag', 'support.type', 'support.class'], settings: { foreground: 'var(--oc-syntax-type, var(--oc-primary, var(--oc-fg)))' } },
    { scope: ['comment'], settings: { foreground: 'var(--oc-syntax-comment, var(--oc-muted, var(--oc-fg)))' } },
    { scope: ['variable'], settings: { foreground: 'var(--oc-syntax-variable, var(--oc-fg))' } },
    { scope: ['keyword.operator'], settings: { foreground: 'var(--oc-syntax-operator, var(--oc-fg))' } },
  ],
};

let highlighter: ReturnType<typeof createHighlighterCore> | undefined;

/** Returns null if highlighting is unsupported or cannot preserve the preview exactly. */
export async function highlightPreview(path: string, lines: string[]): Promise<PreviewToken[][] | null> {
  const lang = previewLanguage(path);
  // Avoid blocking the panel on exceptionally large previews.
  if (!lang || lines.reduce((size, line) => size + line.length + 1, 0) > 200_000) return null;
  try {
    highlighter ??= createHighlighterCore({
      engine: createJavaScriptRegexEngine({ target: 'ES2018', forgiving: true }),
      themes: [theme],
      langs: [kotlin, java, javascript, jsx, typescript, tsx, json, jsonc, python, shellscript, yaml, xml, html, css],
    });
    const instance = await highlighter;
    const tokens = instance.codeToTokens(lines.join('\n'), { lang, theme: 'preview' }).tokens;
    if (tokens.length !== lines.length || tokens.some((line, i) => line.map((token) => token.content).join('') !== lines[i])) return null;
    return tokens;
  } catch {
    return null;
  }
}
