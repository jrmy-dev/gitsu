// Fields of the Git config editor and their validation (mirrors git/config_editor.rs).
import { validateRefName } from './refNames';

export type ConfigScope = 'local' | 'global';

export interface ConfigValue {
  key: string;
  local: string | null;
  global: string | null;
  effective: string | null;
  effective_scope: string | null;
}

export interface ConfigField {
  key: string;
  label: string;
  hint: string;
  /** Allowed values; free text when absent. */
  options?: string[];
}

export const CONFIG_FIELDS: ConfigField[] = [
  { key: 'user.name', label: 'Name', hint: 'Author and committer name of new commits.' },
  { key: 'user.email', label: 'Email', hint: 'Author and committer email of new commits.' },
  { key: 'core.autocrlf', label: 'Line endings (core.autocrlf)', hint: 'true: CRLF in the working tree, LF in commits (Windows). input: LF in commits, files left as they are.', options: ['true', 'false', 'input'] },
  { key: 'core.longpaths', label: 'Long paths (core.longpaths)', hint: 'Windows: allow paths longer than 260 characters.', options: ['true', 'false'] },
  { key: 'init.defaultBranch', label: 'Default branch (init.defaultBranch)', hint: 'Branch created by new repositories.' },
  { key: 'pull.rebase', label: 'Pull with rebase (pull.rebase)', hint: 'How the Git CLI integrates a pull: rebase (true), merge (false), or rebase keeping merges.', options: ['false', 'true', 'merges', 'interactive'] },
  { key: 'fetch.prune', label: 'Prune on fetch (fetch.prune)', hint: 'Remove remote-tracking branches deleted on the remote.', options: ['true', 'false'] },
  { key: 'commit.gpgsign', label: 'Sign every commit (commit.gpgsign)', hint: 'Signs with gpg.format / user.signingkey. Also applies to the Git CLI and other clients.', options: ['true', 'false'] },
];

/** Settings › Signing (mirrors `SIGNING_KEYS` in git/config_editor.rs). */
export const SIGNING_FIELDS: ConfigField[] = [
  { key: 'gpg.format', label: 'Signature format (gpg.format)', hint: 'openpgp: gpg; x509: gpgsm (S/MIME certificates); ssh: ssh-keygen with an SSH key.', options: ['openpgp', 'x509', 'ssh'] },
  { key: 'user.signingkey', label: 'Signing key (user.signingkey)', hint: 'OpenPGP / X.509: key ID or fingerprint (default: your name and email). SSH: a public or private key file, or key::<public key> for an agent key.' },
  { key: 'gpg.program', label: 'GnuPG program (gpg.program)', hint: 'Default: gpg on PATH, else the copy bundled with Git for Windows.' },
  { key: 'gpg.ssh.program', label: 'SSH signing program (gpg.ssh.program)', hint: 'Default: ssh-keygen.' },
  { key: 'gpg.ssh.allowedSignersFile', label: 'Allowed signers file (gpg.ssh.allowedSignersFile)', hint: 'Lines of “<email> <public key>”: SSH signatures made with these keys are shown as verified.' },
  { key: 'commit.gpgsign', label: 'Sign every commit (commit.gpgsign)', hint: 'Also applies to the Git CLI and other clients.', options: ['true', 'false'] },
  { key: 'tag.gpgSign', label: 'Sign every annotated tag (tag.gpgSign)', hint: 'Also applies to the Git CLI and other clients.', options: ['true', 'false'] },
];

/** Why `value` cannot be saved for `key`, or null. */
export function configValueError(key: string, value: string): string | null {
  const v = value.trim();
  if (/[\r\n\0]/.test(v)) return 'Values cannot contain line breaks';
  const field = CONFIG_FIELDS.find(f => f.key === key) ?? SIGNING_FIELDS.find(f => f.key === key);
  if (!field) return `“${key}” cannot be edited here`;
  if (field.options) return field.options.includes(v.toLowerCase()) ? null : `Choose one of: ${field.options.join(', ')}`;
  if (key === 'user.name') return v && v.length <= 200 ? null : 'Enter a name (at most 200 characters)';
  if (key === 'user.email') return /^[^\s<>@]+@[^\s<>]+$/.test(v) ? null : 'Enter a valid email address';
  if (key === 'init.defaultBranch') return validateRefName(v, 'branch');
  if (!v) return `Enter a value for ${key}`;
  return null;
}

/** "from global" / "from the repository"… for the effective value line. */
export function scopeLabel(scope: string | null): string {
  switch (scope) {
    case 'local': return 'this repository';
    case 'global': return 'your global config';
    case 'system': return 'the system config';
    default: return 'another config file';
  }
}

/** A Git boolean as `git config --type=bool` reads it: true / yes / on / a non-zero number. */
export function gitConfigBool(value: string | null | undefined): boolean {
  const v = (value ?? '').trim().toLowerCase();
  if (['true', 'yes', 'on'].includes(v)) return true;
  return /^-?\d+$/.test(v) && Number(v) !== 0;
}
