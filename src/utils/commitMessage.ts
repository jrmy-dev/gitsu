import type { CommitDraft } from '../stores/repoStore';
import type { AuthorInfo } from '../types';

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

/**
 * Splits a commit template into the draft's summary (first line) and body. A template whose
 * first line is blank or a comment has no summary: everything goes to the body.
 */
export function templateToDraft(template: string, commentChar: string): Pick<CommitDraft, 'subject' | 'body'> {
  const text = template.replace(/\r\n/g, '\n').trimEnd();
  const nl = text.indexOf('\n');
  const first = nl < 0 ? text : text.slice(0, nl);
  if (!first.trim() || (commentChar && first.startsWith(commentChar))) {
    return { subject: '', body: text.replace(/^\n+/, '') };
  }
  return { subject: first.trim(), body: nl < 0 ? '' : text.slice(nl + 1).replace(/^\n+/, '') };
}

/**
 * Removes the comment lines that come from the commit template (lines still identical to one
 * of its comment lines), collapses the blank lines left behind and trims the message. Lines
 * the user typed, such as "#123 fixes X" or a Markdown heading, are kept; a message with no
 * template comment left is returned unchanged.
 */
export function stripTemplateComments(message: string, template: string, commentChar: string): string {
  if (!commentChar) return message;
  const comments = new Set(
    template.replace(/\r\n/g, '\n').split('\n').map(l => l.trimEnd()).filter(l => l.startsWith(commentChar)),
  );
  if (!comments.size) return message;
  const lines = message.replace(/\r\n/g, '\n').split('\n');
  const kept = lines.filter(line => !comments.has(line.trimEnd()));
  if (kept.length === lines.length) return message;
  return kept.join('\n').replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
}

/** `Name <email>` typed by the user, or null when it is not in that form. */
export function parseCoAuthor(input: string): AuthorInfo | null {
  const m = /^\s*([^<>]+?)\s*<\s*([^\s<>@]+@[^\s<>]+)\s*>\s*$/.exec(input);
  return m ? { name: m[1], email: m[2] } : null;
}

const TRAILER_RE = /^[A-Za-z0-9-]+:\s/;
const CO_AUTHOR_EMAIL_RE = /^co-authored-by:.*<([^>]+)>/i;

/**
 * Appends `Co-authored-by:` trailers: to the existing trailer block (a last paragraph made
 * of `Token: value` lines) or as a new paragraph. Authors already credited are skipped, and
 * the message is returned unchanged when there is nothing to add.
 */
export function appendCoAuthors(message: string, coAuthors: AuthorInfo[]): string {
  const text = message.trimEnd();
  const credited = new Set(
    text.split('\n')
      .map(line => CO_AUTHOR_EMAIL_RE.exec(line.trim())?.[1].trim().toLowerCase())
      .filter((e): e is string => !!e),
  );
  const lines: string[] = [];
  for (const a of coAuthors) {
    const key = a.email.trim().toLowerCase();
    if (!key || credited.has(key)) continue;
    credited.add(key);
    lines.push(`Co-authored-by: ${a.name.trim()} <${a.email.trim()}>`);
  }
  if (!lines.length) return message;
  const paragraphs = text.split(/\n\s*\n/);
  const last = paragraphs.length > 1 ? paragraphs[paragraphs.length - 1] : '';
  const hasTrailerBlock = !!last && last.split('\n').every(line => TRAILER_RE.test(line));
  return `${text}${hasTrailerBlock ? '\n' : '\n\n'}${lines.join('\n')}`;
}

/** Authors matching `query` (name or e-mail), without the ones already added. */
export function filterAuthors(authors: AuthorInfo[], query: string, excludeEmails: string[], max = 8): AuthorInfo[] {
  const q = query.trim().toLowerCase();
  const excluded = new Set(excludeEmails.map(e => e.toLowerCase()));
  return authors
    .filter(a => !excluded.has(a.email.toLowerCase()))
    .filter(a => !q || a.name.toLowerCase().includes(q) || a.email.toLowerCase().includes(q))
    .slice(0, max);
}

export const SUBJECT_LIMIT = 72;
const SUBJECT_NEAR = 60;

export type SubjectLevel = 'ok' | 'near' | 'over';

/** Warn-only length check of the summary line: the commit is never blocked, only flagged. */
export function subjectLimit(length: number): { level: SubjectLevel; message: string | null } {
  if (length > SUBJECT_LIMIT) {
    const over = length - SUBJECT_LIMIT;
    return { level: 'over', message: `${over} character${over === 1 ? '' : 's'} over the ${SUBJECT_LIMIT} limit. Consider moving details to the description.` };
  }
  if (length >= SUBJECT_NEAR) {
    const left = SUBJECT_LIMIT - length;
    return { level: 'near', message: `${left} character${left === 1 ? '' : 's'} left before the ${SUBJECT_LIMIT} limit.` };
  }
  return { level: 'ok', message: null };
}
