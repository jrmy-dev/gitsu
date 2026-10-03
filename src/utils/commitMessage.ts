import type { CommitDraft } from '../stores/repoStore';

/** Builds the final commit message from the composer draft; '' when the subject is blank. */
export function buildCommitMessage(d: CommitDraft): string {
  const subject = d.subject.trim();
  if (!subject) return '';
  const body = d.body.trim();
  let head: string;
  if (d.template === 'conventional') {
    const scope = d.scope.trim();
    head = `${d.type}${scope ? `(${scope})` : ''}: ${subject}`;
  } else if (d.template === 'gitmoji') {
    head = d.emoji ? `${d.emoji} ${subject}` : subject;
  } else {
    head = subject;
  }
  return body ? `${head}\n\n${body}` : head;
}

const CONVENTIONAL_RE = /^(\w+)(?:\(([^)]*)\))?!?:\s*(.*)$/;

/**
 * Splits a full commit message into draft fields for the given template, so an
 * AI suggestion or the previous commit (amend) can be edited in place.
 */
export function parseCommitMessage(
  message: string,
  template: CommitDraft['template'],
  knownTypes: string[],
): Pick<CommitDraft, 'subject' | 'body'> & Partial<Pick<CommitDraft, 'type' | 'scope' | 'emoji'>> {
  const normalized = message.replace(/\r\n/g, '\n').trim();
  const nl = normalized.indexOf('\n');
  const first = (nl < 0 ? normalized : normalized.slice(0, nl)).trim();
  const body = nl < 0 ? '' : normalized.slice(nl + 1).replace(/^\n+/, '').trimEnd();

  if (template === 'conventional') {
    const m = CONVENTIONAL_RE.exec(first);
    if (m && knownTypes.includes(m[1])) {
      return { type: m[1], scope: m[2] ?? '', subject: m[3], body };
    }
  } else if (template === 'gitmoji') {
    const m = /^(\p{Extended_Pictographic}️?)\s+(.*)$/u.exec(first);
    if (m) return { emoji: m[1], subject: m[2], body };
  }
  return { subject: first, body };
}
