import { For, type JSX } from 'solid-js';
import { parseMarkdown, type Block, type Inline } from '../utils/releaseNotes';
import { openExternal } from '../utils/external';

function renderInline(n: Inline): JSX.Element {
  switch (n.kind) {
    case 'code': return <code>{n.text}</code>;
    case 'bold': return <strong>{n.text}</strong>;
    case 'link':
      return <a href={n.href} title={n.href} onClick={(e) => { e.preventDefault(); void openExternal(n.href); }}>{n.text}</a>;
    default: return n.text;
  }
}

const inlines = (nodes: Inline[]) => <For each={nodes}>{renderInline}</For>;

function renderBlock(b: Block): JSX.Element {
  switch (b.kind) {
    case 'heading':
      // Document headings sit under the dialog title: one level down.
      if (b.level === 1) return <h2>{inlines(b.inline)}</h2>;
      if (b.level === 2) return <h3>{inlines(b.inline)}</h3>;
      return <h4>{inlines(b.inline)}</h4>;
    case 'list': return <ul><For each={b.items}>{(item) => <li>{inlines(item)}</li>}</For></ul>;
    case 'codeblock': return <pre class="md-pre"><code>{b.text}</code></pre>;
    default: return <p>{inlines(b.inline)}</p>;
  }
}

/** Renders a Markdown subset as elements, never as HTML (see utils/markdown.ts); links open in the browser. */
export function Markdown(props: { source: string; class?: string }): JSX.Element {
  return <div class={`md ${props.class ?? ''}`}><For each={parseMarkdown(props.source)}>{renderBlock}</For></div>;
}
