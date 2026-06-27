import { vi } from 'vitest';
import type { Config } from '../src/config.js';
import { Db } from '../src/storage/db.js';

/** A Config suitable for tests (in-memory DB, no encryption). */
export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    WHOOP_CLIENT_ID: 'test-client-id',
    WHOOP_CLIENT_SECRET: 'test-client-secret',
    WHOOP_REDIRECT_URI: 'https://example.test/oauth/callback',
    PORT: 3000,
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
    WHOOP_USER_TZ: 'America/New_York',
    DB_PATH: ':memory:',
    MCP_OAUTH_ENABLED: false,
    MCP_OAUTH_USERNAME: undefined,
    MCP_OAUTH_PASSWORD_HASH: undefined,
    WHOOP_WEBHOOK_SECRET: undefined,
    TOKEN_ENCRYPTION_KEY: undefined,
    ...overrides,
  } as Config;
}

export function memoryDb(): Db {
  return new Db(':memory:');
}

/** Build a Response-like object for a mocked fetch. */
export function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const status = init.status ?? 200;
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
}

/**
 * A mock fetch that returns queued responses in order. Each call shifts the
 * next handler. Records call args for assertions.
 */
export function queuedFetch(
  handlers: Array<(url: string, init?: RequestInit) => Response | Promise<Response>>,
): { fn: typeof fetch; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let i = 0;
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const handler = handlers[Math.min(i, handlers.length - 1)];
    i++;
    return handler(url, init);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

/** Seed valid (or about-to-expire) tokens into a Db. */
export function seedTokens(
  db: Db,
  opts: { expiresInSec?: number; refresh?: string; access?: string } = {},
): void {
  const nowSec = Math.floor(Date.now() / 1000);
  db.saveTokens({
    access_token: opts.access ?? 'access-1',
    refresh_token: opts.refresh ?? 'refresh-1',
    expires_at: nowSec + (opts.expiresInSec ?? 3600),
    scope: 'offline read:sleep',
    updated_at: nowSec,
  });
}
