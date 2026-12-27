export interface FriendlyRepoError { message: string; detail?: string }

/** Raw git or backend failure of opening or cloning a repository, as a sentence plus the original text. */
export function friendlyRepoError(raw: string, kind: 'open' | 'clone'): FriendlyRepoError {
  const text = raw.trim();
  const notRepo = /^Not a Git repository: (.+?)(?: \(.*\))?$/s.exec(text);
  if (kind === 'open' && notRepo) {
    // The path is in the field right above: the sentence does not repeat it (it stays in `detail`).
    return { message: 'This folder is not a Git repository. Use New repository to create one there.', detail: text };
  }
  const cleaned = text.replace(/^fatal:\s*/i, '');
  if (kind === 'clone') {
    if (/repository .* not found|does not exist|not found/i.test(cleaned) && !/credential|authentication/i.test(cleaned)) {
      return { message: 'Repository not found. Check the URL and your access to it.', detail: text };
    }
    if (/authentication failed|could not read username|invalid credentials|access denied|403/i.test(cleaned)) {
      return { message: 'Authentication failed. Check your credentials, or connect your account in Settings › Accounts.', detail: text };
    }
  }
  return { message: cleaned };
}
