import { describe, expect, it } from 'vitest';
import {
  formatLabel, keyIdentityError, keyOnAccount, sameSshKey, signatureDetails, signatureTone, sshSigningKeyValue, validExpiry,
  type AccountKey, type SignatureInfo, type SshPublicKey,
} from '../utils/signing';
import { SIGNING_FIELDS, configValueError } from '../utils/gitConfig';

const info = (over: Partial<SignatureInfo>): SignatureInfo => ({
  sha: 'a'.repeat(40), status: 'verified', format: 'openpgp', signer: null, key_id: null, fingerprint: null, detail: null, ...over,
});

describe('signature helpers', () => {
  it('maps statuses to tones and details', () => {
    expect(signatureTone('verified')).toBe('good');
    expect(signatureTone('bad')).toBe('bad');
    expect(signatureTone('unknown_key')).toBe('warn');
    expect(signatureTone('not_signed')).toBe('none');
    expect(signatureDetails(info({ status: 'not_signed' }))).toEqual(['This commit is not signed.']);
    expect(signatureDetails(info({ format: 'ssh', signer: 'jane@example.com', fingerprint: 'SHA256:x', status: 'unverified', detail: 'no allowed signers file' }))).toEqual([
      'Unverified SSH signature', 'Signer: jane@example.com', 'Fingerprint: SHA256:x', 'no allowed signers file',
    ]);
    const verified = info({ format: 'ssh', signer: 'jane@example.com', key_id: 'K1', status: 'verified', detail: 'Good "git" signature' });
    expect(signatureDetails(verified)).toEqual(['Verified SSH signature', 'Signer: jane@example.com', 'Key ID: K1']);
    expect(signatureDetails(verified, true).at(-1)).toBe('Good "git" signature');
    expect(formatLabel('x509')).toBe('X.509');
  });

  it('builds signing key values and validates new keys', () => {
    const agent: SshPublicKey = { key_type: 'ssh-ed25519', comment: 'c', fingerprint: 'SHA256:x', public_key: 'ssh-ed25519 AAAA c', path: null, has_private_key: false };
    expect(sshSigningKeyValue(agent)).toBe('key::ssh-ed25519 AAAA c');
    expect(sshSigningKeyValue({ ...agent, path: '/home/me/.ssh/id.pub' })).toBe('/home/me/.ssh/id.pub');
    expect(['never', '2y', '90d', '2027-01-31', '0'].every(validExpiry)).toBe(true);
    expect(['', 'y', '2x', '--batch'].some(validExpiry)).toBe(false);
    expect(keyIdentityError('Jane', 'jane@example.com')).toBeNull();
    expect(keyIdentityError('-Jane', 'jane@example.com')).not.toBeNull();
    expect(keyIdentityError('Jane <x>', 'jane@example.com')).not.toBeNull();
    expect(keyIdentityError('Jane', 'nope')).not.toBeNull();
    expect(keyIdentityError('Jane <x>', 'jane@example.com')).toBe('Enter a name without “<”, “>” or line breaks');
    expect(keyIdentityError('Jane', 'nope')).toBe('Enter a valid email address');
  });

  it('recognizes keys already on an account', () => {
    const keys: AccountKey[] = [
      { id: '1', title: 'A', list: 'ssh_auth', key: 'ssh-ed25519 AAAA old-comment' },
      { id: '2', title: 'G', list: 'gpg', key: '3262EFF25BA0D270 4A595D4C72EE49C7' },
    ];
    expect(sameSshKey('ssh-ed25519 AAAA x', 'ssh-ed25519 AAAA y')).toBe(true);
    expect(keyOnAccount(keys, 'ssh_auth', 'ssh-ed25519 AAAA new')).toBe(true);
    expect(keyOnAccount(keys, 'ssh_signing', 'ssh-ed25519 AAAA new')).toBe(false);
    expect(keyOnAccount(keys, 'gpg', '0123456789abcdef01234a595d4c72ee49c7')).toBe(true);
    expect(keyOnAccount(keys, 'gpg', '0123456789ABCDEF0123456789ABCDEF01234567')).toBe(false);
  });

  it('validates the signing config fields like the backend', () => {
    expect(SIGNING_FIELDS.map(f => f.key)).toEqual(['gpg.format', 'user.signingkey', 'gpg.program', 'gpg.ssh.program', 'gpg.ssh.allowedSignersFile', 'commit.gpgsign', 'tag.gpgSign']);
    expect(configValueError('gpg.format', 'ssh')).toBeNull();
    expect(configValueError('gpg.format', 'pgp')).toMatch(/one of/);
    expect(configValueError('tag.gpgSign', 'true')).toBeNull();
    expect(configValueError('user.signingkey', 'key::ssh-ed25519 AAAA')).toBeNull();
    expect(configValueError('gpg.ssh.allowedSignersFile', ' ')).not.toBeNull();
  });
});
