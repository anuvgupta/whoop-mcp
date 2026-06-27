import { describe, it, expect, beforeEach } from 'vitest';
import { TokenManager } from '../../src/whoop/tokens.js';
import { NotAuthenticatedError, ReauthRequiredError } from '../../src/lib/errors.js';
import { Db } from '../../src/storage/db.js';
import { jsonResponse, memoryDb, queuedFetch, seedTokens, testConfig } from '../helpers.js';

describe('TokenManager', () => {
  let db: Db;
  const config = testConfig();

  beforeEach(() => {
    db = memoryDb();
  });

  it('returns the cached token when not expired', async () => {
    seedTokens(db, { expiresInSec: 3600, access: 'cached-access' });
    const { fn, calls } = queuedFetch([() => jsonResponse({})]);
    const tm = new TokenManager(db, config, fn);

    const token = await tm.getValidAccessToken();
    expect(token).toBe('cached-access');
    expect(calls.length).toBe(0); // no refresh HTTP call
  });

  it('triggers a refresh when the token is expired and stores the new pair', async () => {
    seedTokens(db, { expiresInSec: -10, access: 'old-access', refresh: 'old-refresh' });
    const { fn, calls } = queuedFetch([
      () =>
        jsonResponse({
          access_token: 'new-access',
          refresh_token: 'new-refresh',
          expires_in: 3600,
          scope: 'offline read:sleep',
          token_type: 'bearer',
        }),
    ]);
    const tm = new TokenManager(db, config, fn);

    const token = await tm.getValidAccessToken();
    expect(token).toBe('new-access');
    expect(calls.length).toBe(1);

    // New rotated refresh token must be persisted.
    const stored = db.getTokens();
    expect(stored?.refresh_token).toBe('new-refresh');
    expect(stored?.access_token).toBe('new-access');

    // Refresh request must be form-encoded and include the offline scope.
    const body = String(calls[0].init?.body);
    expect(calls[0].init?.headers).toMatchObject({
      'Content-Type': 'application/x-www-form-urlencoded',
    });
    expect(body).toContain('grant_type=refresh_token');
    expect(body).toContain('refresh_token=old-refresh');
    expect(body).toContain('scope=offline');
  });

  it('shares a single refresh across concurrent callers (race-condition test)', async () => {
    seedTokens(db, { expiresInSec: -10, refresh: 'old-refresh' });

    let httpCalls = 0;
    const fn = (async () => {
      httpCalls++;
      // Simulate latency so all 10 callers pile up behind the lock.
      await new Promise((r) => setTimeout(r, 20));
      return jsonResponse({
        access_token: 'shared-access',
        refresh_token: 'rotated-refresh',
        expires_in: 3600,
        scope: 'offline',
        token_type: 'bearer',
      });
    }) as unknown as typeof fetch;

    const tm = new TokenManager(db, config, fn);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => tm.getValidAccessToken()),
    );

    // Exactly ONE HTTP refresh, all callers get the same token.
    expect(httpCalls).toBe(1);
    expect(new Set(results)).toEqual(new Set(['shared-access']));
    expect(db.getTokens()?.refresh_token).toBe('rotated-refresh');
  });

  it('throws NotAuthenticatedError when no tokens are stored', async () => {
    const { fn } = queuedFetch([() => jsonResponse({})]);
    const tm = new TokenManager(db, config, fn);
    await expect(tm.getValidAccessToken()).rejects.toBeInstanceOf(NotAuthenticatedError);
  });

  it('clears tokens and throws ReauthRequiredError on a 4xx refresh failure', async () => {
    seedTokens(db, { expiresInSec: -10 });
    const { fn } = queuedFetch([() => jsonResponse({ error: 'invalid_grant' }, { status: 400 })]);
    const tm = new TokenManager(db, config, fn);

    await expect(tm.getValidAccessToken()).rejects.toBeInstanceOf(ReauthRequiredError);
    expect(db.getTokens()).toBeNull(); // dead refresh token cleared
  });

  it('reports status without leaking secrets', () => {
    seedTokens(db, { expiresInSec: 1000 });
    const tm = new TokenManager(db, config);
    const s = tm.status();
    expect(s.authenticated).toBe(true);
    expect(s.scope).toContain('offline');
    expect(Object.values(s)).not.toContain('refresh-1');
  });
});
