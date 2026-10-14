// Markdown preview: GitHub-flavoured Markdown rendered by `marked`, then sanitized by
// DOMPurify. No script, frame, form or style survives, links are limited to http(s),
// mailto and in-page anchors, and remote images are replaced by their alt text so a
// preview never loads anything from the network.
import { marked } from 'marked';
import DOMPurify from 'dompurify';

const FORBID_TAGS = [
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form',
  'button', 'textarea', 'select', 'option', 'link', 'meta', 'base', 'svg', 'math', 'template',
  // Media elements fetch their sources (and posters) on their own.
  'video', 'audio', 'source', 'picture', 'track',
];

// Attributes that make the webview fetch a URL (CSP allows https: images).
const FORBID_ATTR = ['style', 'srcset', 'formaction', 'xlink:href', 'background', 'poster', 'ping', 'lowsrc', 'dynsrc'];

const SAFE_LINK = /^(https?:|mailto:|#)/i;

let hooked = false;

function installHooks(): void {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('afterSanitizeAttributes', node => {
    const el = node as Element;
    if (el.tagName === 'A') {
      const href = el.getAttribute('href') ?? '';
      if (!SAFE_LINK.test(href.trim())) el.removeAttribute('href');
      el.removeAttribute('target');
    }
    // Task-list checkboxes only, read-only.
    if (el.tagName === 'INPUT') {
      if ((el.getAttribute('type') ?? '').toLowerCase() !== 'checkbox') { el.remove(); return; }
      el.setAttribute('disabled', '');
      el.removeAttribute('name');
    }
    if (el.tagName === 'IMG') {
      const src = el.getAttribute('src') ?? '';
      if (!/^data:image\/(png|jpe?g|gif|webp|bmp)[;,]/i.test(src)) {
        const alt = el.getAttribute('alt') || 'image';
        const span = el.ownerDocument.createElement('span');
        span.className = 'md-image-placeholder';
        span.textContent = `[${alt}]`;
        el.replaceWith(span);
      }
    }
  });
}

export function sanitizeHtml(html: string): string {
  installHooks();
  return DOMPurify.sanitize(html, {
    FORBID_TAGS,
    FORBID_ATTR,
    ALLOW_DATA_ATTR: false,
  });
}

export function renderMarkdown(source: string): string {
  const html = marked.parse(source, { async: false, gfm: true, breaks: false }) as string;
  return sanitizeHtml(html);
}

/** The external URL a click on a preview link should open, or null to ignore it. */
export function externalHref(href: string | null): string | null {
  if (!href) return null;
  return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null;
}
