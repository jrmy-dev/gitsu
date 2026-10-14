// Loaded on demand by highlight.ts: the Lezer highlighter and CodeMirror's language list,
// whose grammars are separate chunks fetched from the app itself (CSP 'self').
import { LanguageDescription, type Language } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import { tokensToLines, type Seg, type Span } from './highlight';

const loaded = new Map<string, Promise<Language | null>>();

function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

/** The grammar for a file name, loaded once per language. */
export function languageFor(path: string): Promise<Language | null> {
  const desc = LanguageDescription.matchFilename(languages, baseName(path));
  if (!desc) return Promise.resolve(null);
  let p = loaded.get(desc.name);
  if (!p) {
    p = desc.load().then(s => s.language, () => null);
    loaded.set(desc.name, p);
  }
  return p;
}

export async function highlight(path: string, text: string): Promise<Seg[][] | null> {
  const lang = await languageFor(path);
  if (!lang) return null;
  const tree = lang.parser.parse(text);
  const spans: Span[] = [];
  highlightTree(tree, classHighlighter, (from, to, cls) => { spans.push({ from, to, cls }); });
  return tokensToLines(text, spans);
}
