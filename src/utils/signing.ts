// Signing keys, signature statuses and key upload: types shared with the backend and pure helpers.

export type SignatureStatus = 'verified' | 'unverified' | 'bad' | 'expired' | 'unknown_key' | 'not_signed';
export type SignFormat = 'openpgp' | 'x509' | 'ssh';

export interface SignatureInfo {
  sha: string;
  status: SignatureStatus;
  format: SignFormat | null;
  signer: string | null;
  key_id: string | null;
  fingerprint: string | null;
  detail: string | null;
}

export interface GpgKey {
  fingerprint: string;
  key_id: string;
  uids: string[];
  algorithm: string;
  created: number | null;
  expires: number | null;
  can_sign: boolean;
  expired: boolean;
  revoked: boolean;
}

export interface SshPublicKey {
  key_type: string;
  comment: string;
  fingerprint: string;
  public_key: string;
  path: string | null;
  has_private_key: boolean;
}

export interface SigningKeys {
  gpg: GpgKey[];
  gpg_error: string | null;
  x509: GpgKey[];
  x509_error: string | null;
  ssh_files: SshPublicKey[];
  ssh_agent: SshPublicKey[];
  ssh_agent_error: string | null;
  ssh_dir: string | null;
}

export interface SigningTest { ok: boolean; format: SignFormat; program: string; key: string; message: string }
export interface GeneratedSshKey { private_path: string; public_path: string; public_key: string }

export type KeyList = 'ssh_auth' | 'ssh_signing' | 'gpg';
export interface AccountKey { id: string; title: string; list: KeyList; key: string }
export interface AccountKeys { keys: AccountKey[]; errors: string[] }
export interface AddedKey { added: KeyList[]; already_present: KeyList[] }

export const SIGNATURE_LABELS: Record<SignatureStatus, string> = {
  verified: 'Verified',
  unverified: 'Unverified',
  bad: 'Bad signature',
  expired: 'Expired',
  unknown_key: 'Unknown key',
  not_signed: 'Not signed',
};

export function formatLabel(format: SignFormat | string | null | undefined): string {
  switch (format) {
    case 'ssh': return 'SSH';
    case 'x509': return 'X.509';
    case 'openpgp': return 'OpenPGP';
    default: return 'Unknown format';
  }
}

/** Visual tone of a status (CSS modifier). */
export function signatureTone(status: SignatureStatus): 'good' | 'warn' | 'bad' | 'none' {
  switch (status) {
    case 'verified': return 'good';
    case 'bad': return 'bad';
    case 'not_signed': return 'none';
    default: return 'warn';
  }
}

/**
 * Lines describing a signature (tooltip and details panel). For a verified signature the
 * raw git output only repeats the fields above it, so it is added on request (`withRaw`);
 * for any other status it is the reason and always shown.
 */
export function signatureDetails(info: SignatureInfo, withRaw = false): string[] {
  if (info.status === 'not_signed') return ['This commit is not signed.'];
  const lines = [`${SIGNATURE_LABELS[info.status]} ${formatLabel(info.format)} signature`];
  if (info.signer) lines.push(`Signer: ${info.signer}`);
  if (info.key_id) lines.push(`Key ID: ${info.key_id}`);
  if (info.fingerprint) lines.push(`Fingerprint: ${info.fingerprint}`);
  if (info.detail && (withRaw || info.status !== 'verified')) lines.push(info.detail);
  return lines;
}

/** `user.signingkey` value for an SSH key: its `.pub` file, or the literal key of an agent identity. */
export function sshSigningKeyValue(key: SshPublicKey): string {
  return key.path ?? `key::${key.public_key}`;
}

/** Key title for an account: the key comment, else the e-mail or name of a GPG user id. */
export function defaultKeyTitle(comment: string | null | undefined, fallback = 'Gitsu key'): string {
  const c = (comment ?? '').trim();
  return c || fallback;
}

/** Mirrors `keys::valid_expiry`: never, a number with d/w/m/y, or YYYY-MM-DD. */
export function validExpiry(value: string): boolean {
  const v = value.trim();
  return v === 'never' || /^\d{1,4}[dwmy]?$/.test(v) || /^\d{4}-\d{2}-\d{2}$/.test(v);
}

/** Why a new key's identity is refused (mirrors `keys::user_id`), or null. */
export function keyIdentityError(name: string, email: string): string | null {
  const n = name.trim();
  // eslint-disable-next-line no-control-regex
  if (!n || n.length > 200 || n.startsWith('-') || /[<>\u0000-\u001f]/.test(n)) return "Enter a name (no '<', '>' or line breaks)";
  if (!/^[^\s<>@]+@[^\s<>]+$/.test(email.trim())) return `'${email.trim()}' is not an e-mail address`;
  return null;
}

/** Same SSH key, comment ignored. */
export function sameSshKey(a: string, b: string): boolean {
  const core = (k: string) => k.trim().split(/\s+/).slice(0, 2).join(' ');
  return core(a) !== '' && core(a) === core(b);
}

/** Whether `list` already holds the key (SSH line, or a GPG fingerprint matched by key id). */
export function keyOnAccount(keys: AccountKey[], list: KeyList, key: string): boolean {
  if (list === 'gpg') {
    const fpr = key.toUpperCase();
    return keys.some(k => k.list === 'gpg' && k.key.split(/\s+/).some(id => id.length >= 8 && fpr.endsWith(id.toUpperCase())));
  }
  return keys.some(k => k.list === list && sameSshKey(k.key, key));
}

export const KEY_LIST_LABELS: Record<KeyList, string> = {
  ssh_auth: 'SSH authentication',
  ssh_signing: 'SSH signing',
  gpg: 'GPG',
};
