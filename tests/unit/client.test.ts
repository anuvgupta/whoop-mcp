import { describe, it, expect, beforeEach } from 'vitest';
import { WhoopClient } from '../../src/whoop/client.js';
import { TokenManager } from '../../src/whoop/tokens.js';
import { RateLimitError, WhoopApiError } from '../../src/lib/errors.js';
import { Db } from '../../src/storage/db.js';
import { jsonResponse, memoryDb, queuedFetch, seedTokens, testConfig } from '../helpers.js';

const noSleep = async (): Promise<void> => {};

describe('WhoopClient', () => {
  let db: Db;
  const config = testConfig();

  beforeEach(() => {
    db = memoryDb();
    seedTokens(db, { expiresInSec: 3600, access: 'access-1' });
  });

  it('sets the Authorization Bearer header on every request', async () => {
    const { fn, calls } = queuedFetch([() => jsonResponse({ ok: true })]);
    const client = new WhoopClient(new TokenManager(db, config, fn), undefined, fn);

    await client.get('/v2/user/profile/basic');
    expect(calls[0].init?.headers).toMatchObject({ Authorization: 'Bearer access-1' });
  });

  it('parses and surfaces X-RateLimit-Remaining', async () => {
    const { fn } = queuedFetch([
      () =>
        jsonResponse(
          { ok: true },
          { headers: { 'X-RateLimit-Remaining': '42', 'X-RateLimit-Reset': '30' } },
        ),
    ]);
    const client = new WhoopClient(new TokenManager(db, config, fn), undefined, fn);

    await client.get('/v2/cycle');
    expect(client.lastRateLimit.remaining).toBe(42);
    expect(client.lastRateLimit.resetSeconds).toBe(30);
  });

  it('backs off on 429 respecting X-RateLimit-Reset, then retries', async () => {
    const slept: number[] = [];
    const { fn } = queuedFetch([
      () => jsonResponse({ msg: 'slow down' }, { status: 429, headers: { 'X-RateLimit-Reset': '2' } }),
      () => jsonResponse({ ok: true }),
    ]);
    const client = new WhoopClient(new TokenManager(db, config, fn), undefined, fn);

    const result = await client.get<{ ok: boolean }>('/v2/cycle', {
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect(result.ok).toBe(true);
    expect(slept).toEqual([2000]); // 2s from reset header
  });

  it('throws RateLimitError when 429 persists beyond retries', async () => {
    const { fn } = queuedFetch([
      () => jsonResponse({}, { status: 429, headers: { 'X-RateLimit-Reset': '5' } }),
    ]);
    const client = new WhoopClient(new TokenManager(db, config, fn), undefined, fn);

    await expect(
      client.get('/v2/cycle', { maxRetries: 1, sleep: noSleep }),
    ).rejects.toBeInstanceOf(RateLimitError);
  });

  it('refreshes token and retries once on 401', async () => {
    // expired token forces refresh handler order: refresh -> 401 -> refresh -> 200
    const { fn, calls } = queuedFetch([
      // first GET → 401
      () => jsonResponse({}, { status: 401 }),
      // forced refresh token endpoint
      () =>
        jsonResponse({
          access_token: 'access-2',
          refresh_token: 'refresh-2',
          expires_in: 3600,
          scope: 'offline',
          token_type: 'bearer',
        }),
      // retried GET → 200
      () => jsonResponse({ ok: true }),
    ]);
    const client = new WhoopClient(new TokenManager(db, config, fn), undefined, fn);

    const result = await client.get<{ ok: boolean }>('/v2/cycle', { sleep: noSleep });
    expect(result.ok).toBe(true);
    // The retried GET must use the refreshed token.
    const lastGet = calls[calls.length - 1];
    expect(lastGet.init?.headers).toMatchObject({ Authorization: 'Bearer access-2' });
  });

  it('retries once on 5xx then succeeds', async () => {
    const slept: number[] = [];
    const { fn } = queuedFetch([
      () => jsonResponse({}, { status: 503 }),
      () => jsonResponse({ ok: true }),
    ]);
    const client = new WhoopClient(new TokenManager(db, config, fn), undefined, fn);

    const result = await client.get<{ ok: boolean }>('/v2/cycle', {
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect(result.ok).toBe(true);
    expect(slept.length).toBe(1);
  });

  it('throws WhoopApiError on a non-retryable 4xx', async () => {
    const { fn } = queuedFetch([() => jsonResponse({ error: 'bad' }, { status: 422 })]);
    const client = new WhoopClient(new TokenManager(db, config, fn), undefined, fn);

    await expect(client.get('/v2/cycle', { sleep: noSleep })).rejects.toBeInstanceOf(WhoopApiError);
  });
});
