import { describe, it, expect, beforeEach } from 'vitest';
import { WhoopOAuth } from '../../src/whoop/oauth.js';
import { TokenManager } from '../../src/whoop/tokens.js';
import { OAuthStateError, WhoopApiError } from '../../src/lib/errors.js';
import { Db } from '../../src/storage/db.js';
import { jsonResponse, memoryDb, queuedFetch, testConfig } from '../helpers.js';

describe('WhoopOAuth', () => {
  let db: Db;
  const config = testConfig();

  beforeEach(() => {
    db = memoryDb();
  });

  function make(fn: typeof fetch): WhoopOAuth {
    const tokens = new TokenManager(db, config, fn);
    return new WhoopOAuth(db, config, tokens, fn);
  }

  it('builds an authorize URL with required params and a ≥8 char state', () => {
    const { fn } = queuedFetch([() => jsonResponse({})]);
    const oauth = make(fn);
    const url = new URL(oauth.buildAuthorizeUrl());

    expect(url.origin + url.pathname).toBe('https://api.prod.whoop.com/oauth/oauth2/auth');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('test-client-id');
    expect(url.searchParams.get('scope')).toContain('offline');
    const state = url.searchParams.get('state') ?? '';
    expect(state.length).toBeGreaterThanOrEqual(8);
  });

  it('completes the callback, exchanges the code, and stores tokens', async () => {
    const { fn } = queuedFetch([
      () =>
        jsonResponse({
          access_token: 'a1',
          refresh_token: 'r1',
          expires_in: 3600,
          scope: 'offline read:sleep',
          token_type: 'bearer',
        }),
    ]);
    const oauth = make(fn);
    const state = new URL(oauth.buildAuthorizeUrl()).searchParams.get('state')!;

    const result = await oauth.handleCallback('the-code', state);
    expect(result.scope).toContain('offline');
    expect(db.getTokens()?.refresh_token).toBe('r1');
  });

  it('rejects a callback with an unknown/mismatched state', async () => {
    const { fn } = queuedFetch([() => jsonResponse({})]);
    const oauth = make(fn);
    await expect(oauth.handleCallback('code', 'never-issued')).rejects.toBeInstanceOf(
      OAuthStateError,
    );
  });

  it('rejects a callback missing the code', async () => {
    const { fn } = queuedFetch([() => jsonResponse({})]);
    const oauth = make(fn);
    const state = new URL(oauth.buildAuthorizeUrl()).searchParams.get('state')!;
    await expect(oauth.handleCallback('', state)).rejects.toBeInstanceOf(OAuthStateError);
  });

  it('cannot reuse a state value twice (single-use)', async () => {
    const { fn } = queuedFetch([
      () =>
        jsonResponse({
          access_token: 'a1',
          refresh_token: 'r1',
          expires_in: 3600,
          scope: 'offline',
          token_type: 'bearer',
        }),
    ]);
    const oauth = make(fn);
    const state = new URL(oauth.buildAuthorizeUrl()).searchParams.get('state')!;
    await oauth.handleCallback('code', state);
    await expect(oauth.handleCallback('code', state)).rejects.toBeInstanceOf(OAuthStateError);
  });

  it('throws WhoopApiError when the code exchange fails', async () => {
    const { fn } = queuedFetch([() => jsonResponse({ error: 'invalid_grant' }, { status: 400 })]);
    const oauth = make(fn);
    const state = new URL(oauth.buildAuthorizeUrl()).searchParams.get('state')!;
    await expect(oauth.handleCallback('bad-code', state)).rejects.toBeInstanceOf(WhoopApiError);
  });

  it('throws when the exchange returns no refresh token (offline scope missing)', async () => {
    const { fn } = queuedFetch([
      () => jsonResponse({ access_token: 'a1', expires_in: 3600, scope: '', token_type: 'bearer' }),
    ]);
    const oauth = make(fn);
    const state = new URL(oauth.buildAuthorizeUrl()).searchParams.get('state')!;
    await expect(oauth.handleCallback('code', state)).rejects.toBeInstanceOf(WhoopApiError);
  });
});
