import { describe, it, expect } from 'vitest';
import { bitbucketConnectBlocker, BITBUCKET_SCOPES } from '../utils/bitbucketToken';

describe('bitbucketConnectBlocker', () => {
  it('requires an e-mail for API tokens', () => {
    expect(bitbucketConnectBlocker('api_token', '', 'tok')).toMatch(/e-mail/);
    expect(bitbucketConnectBlocker('api_token', 'nope', 'tok')).toMatch(/invalid/);
    expect(bitbucketConnectBlocker('api_token', 'me@example.com', 'tok')).toBeNull();
  });
  it('does not require an e-mail for access tokens', () => {
    expect(bitbucketConnectBlocker('access_token', '', 'tok')).toBeNull();
    expect(bitbucketConnectBlocker('access_token', '', ' ')).toMatch(/token/);
  });
  it('lists the verified scope names', () => {
    expect(BITBUCKET_SCOPES.map((s) => s.scope)).toContain('read:repository:bitbucket');
  });
});
