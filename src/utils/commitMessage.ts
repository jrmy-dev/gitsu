import type { CommitDraft } from '../stores/repoStore';

/** Builds the final commit message from the composer draft; '' when the subject is blank. */
export function buildCommitMessage(d: CommitDraft): string {
  const subject = d.subject.trim();
  if (!subject) return '';
  const body = d.body.trim();
  let head: string;
  if (d.template === 'conventional' && d.type) {
    const scope = d.scope.trim();
    head = `${d.type}${scope ? `(${scope})` : ''}${d.breaking ? '!' : ''}: ${subject}`;
  } else if (d.template === 'gitmoji' && d.emoji) {
    head = `${d.emoji} ${subject}`;
  } else {
    head = subject;
  }
  return body ? `${head}\n\n${body}` : head;
}

const CONVENTIONAL_RE = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.*)$/;
const GITMOJI_RE = /^(\p{Extended_Pictographic}\uFE0F?)\s+(.*)$/u;

export type ParsedCommitMessage =
  Pick<CommitDraft, 'subject' | 'body'> & Partial<Pick<CommitDraft, 'type' | 'scope' | 'emoji' | 'breaking'>>;

/**
 * Splits a full commit message into draft fields for the given template, so an AI
 * suggestion or the previous commit (amend) can be edited in place. Lossless with
 * buildCommitMessage: a first line without a known prefix yields an empty type / emoji,
 * so nothing is added back when the message is rebuilt.
 */
export function parseCommitMessage(
  message: string,
  template: CommitDraft['template'],
  knownTypes: string[],
): ParsedCommitMessage {
  const normalized = message.replace(/\r\n/g, '\n').trim();
  const nl = normalized.indexOf('\n');
  const first = (nl < 0 ? normalized : normalized.slice(0, nl)).trim();
  const body = nl < 0 ? '' : normalized.slice(nl + 1).replace(/^\n+/, '').trimEnd();

  if (template === 'conventional') {
    const m = CONVENTIONAL_RE.exec(first);
    if (m && knownTypes.includes(m[1]) && m[4].trim()) {
      return { type: m[1], scope: m[2] ?? '', breaking: !!m[3], subject: m[4], body };
    }
    return { type: '', scope: '', breaking: false, subject: first, body };
  }
  if (template === 'gitmoji') {
    const m = GITMOJI_RE.exec(first);
    if (m) return { emoji: m[1], subject: m[2], body };
    return { emoji: '', subject: first, body };
  }
  return { subject: first, body };
}
