import { RateLimitError, WhoopApiError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { WHOOP_BASE_URL } from '../config.js';
import type { TokenManager } from './tokens.js';

/**
 * Thin fetch wrapper around the WHOOP v2 API:
 *  - injects `Authorization: Bearer <token>` on every request
 *  - surfaces rate-limit headers
 *  - on 401: refreshes the token and retries once
 *  - on 429: respects X-RateLimit-Reset
 *  - on 5xx / network error: retries with exponential backoff
 */

export interface RateLimitInfo {
  limit: string | null;
  remaining: number | null;
  resetSeconds: number | null;
}

export interface WhoopRequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  /** Max retries for transient (5xx / network) failures. Default 2. */
  maxRetries?: number;
  /** Injectable sleeper for tests. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class WhoopClient {
  public lastRateLimit: RateLimitInfo = { limit: null, remaining: null, resetSeconds: null };

  constructor(
    private readonly tokens: TokenManager,
    private readonly baseUrl: string = WHOOP_BASE_URL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** GET a JSON resource from the WHOOP API. `path` starts with `/`. */
  async get<T>(path: string, opts: WhoopRequestOptions = {}): Promise<T> {
    const sleep = opts.sleep ?? defaultSleep;
    const maxRetries = opts.maxRetries ?? 2;
    const url = this.buildUrl(path, opts.query);

    let attempt = 0;
    let didAuthRetry = false;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const accessToken = await this.tokens.getValidAccessToken();
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
          },
        });
      } catch (err) {
        if (attempt < maxRetries) {
          const backoff = this.backoffMs(attempt);
          logger.warn('WHOOP request network error — retrying', { path, attempt, backoff });
          await sleep(backoff);
          attempt++;
          continue;
        }
        throw new WhoopApiError(`Network error calling WHOOP ${path}: ${(err as Error).message}`, 0);
      }

      this.captureRateLimit(res);

      if (res.ok) {
        return (await res.json()) as T;
      }

      // 401: token may have been invalidated — refresh once and retry.
      if (res.status === 401 && !didAuthRetry) {
        logger.warn('WHOOP 401 — forcing token refresh and retrying once', { path });
        didAuthRetry = true;
        await this.tokens.forceRefresh();
        continue;
      }

      // 429: respect the reset window.
      if (res.status === 429) {
        const resetSec = this.lastRateLimit.resetSeconds ?? 60;
        if (attempt < maxRetries) {
          logger.warn('WHOOP 429 — backing off', { path, resetSec, attempt });
          await sleep(resetSec * 1000);
          attempt++;
          continue;
        }
        throw new RateLimitError(resetSec);
      }

      // 5xx: transient — retry with exponential backoff.
      if (res.status >= 500 && attempt < maxRetries) {
        const backoff = this.backoffMs(attempt);
        logger.warn('WHOOP 5xx — retrying', { path, status: res.status, attempt, backoff });
        await sleep(backoff);
        attempt++;
        continue;
      }

      const text = await res.text().catch(() => '');
      throw new WhoopApiError(`WHOOP ${path} failed: ${res.status}`, res.status, text);
    }
  }

  private buildUrl(path: string, query?: WhoopRequestOptions['query']): string {
    const url = new URL(path, this.baseUrl);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
    }
    return url.toString();
  }

  private captureRateLimit(res: Response): void {
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reset = res.headers.get('x-ratelimit-reset');
    this.lastRateLimit = {
      limit: res.headers.get('x-ratelimit-limit'),
      remaining: remaining !== null ? Number(remaining) : null,
      resetSeconds: reset !== null ? Number(reset) : null,
    };
  }

  private backoffMs(attempt: number): number {
    // 500ms, 1000ms, 2000ms, ... with light jitter.
    return 500 * 2 ** attempt + Math.floor(Math.random() * 250);
  }
}
