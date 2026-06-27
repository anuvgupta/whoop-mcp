import { Mutex } from '../lib/lock.js';
import { logger } from '../lib/logger.js';
import { NotAuthenticatedError, ReauthRequiredError, RefreshFailedError } from '../lib/errors.js';
import type { Db, StoredTokens } from '../storage/db.js';
import type { Config } from '../config.js';
import { WHOOP_TOKEN_URL } from '../config.js';
import type { TokenResponse } from './types.js';

/**
 * WHOOP token store + refresh logic.
 *
 * THE CRITICAL INVARIANT (see spec §4.1): WHOOP rotates the refresh token on
 * every refresh. The previous refresh token is invalidated immediately. If two
 * callers refresh concurrently, the second receives a 401 and is left holding a
 * dead refresh token — unrecoverable without user re-auth.
 *
 * Mitigation: the ENTIRE read-decide-refresh-write sequence runs inside a single
 * mutex. The lock must span the DB read, the HTTP call, AND the DB write — not
 * just the HTTP call — otherwise concurrent callers each independently decide to
 * refresh. After acquiring the lock, we re-read tokens so a caller that queued
 * behind an in-flight refresh sees the freshly written token and skips its own.
 */
export class TokenManager {
  private readonly mutex = new Mutex();
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly db: Db,
    private readonly config: Config,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.fetchImpl = fetchImpl;
  }

  /** Are any tokens stored at all? */
  hasTokens(): boolean {
    return this.db.getTokens() !== null;
  }

  /** Stored token metadata (no secrets) for status reporting. */
  status(): { authenticated: boolean; expiresAt?: number; scope?: string } {
    const t = this.db.getTokens();
    if (!t) return { authenticated: false };
    return { authenticated: true, expiresAt: t.expires_at, scope: t.scope };
  }

  /**
   * Return a valid access token, refreshing if necessary. Always safe to call
   * concurrently — calls serialize and share a single refresh.
   */
  async getValidAccessToken(): Promise<string> {
    return this.mutex.runExclusive(async () => {
      const tokens = this.db.getTokens();
      if (!tokens) {
        throw new NotAuthenticatedError('Run /oauth/start to authenticate with WHOOP');
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const bufferSec = 60; // refresh 1 minute before expiry

      if (tokens.expires_at - nowSec > bufferSec) {
        return tokens.access_token; // still valid
      }

      return this.doRefresh(tokens, nowSec);
    });
  }

  /**
   * Force a refresh regardless of current expiry. Used by the background job
   * and the 401-retry path. Runs inside the same mutex.
   */
  async forceRefresh(): Promise<string> {
    return this.mutex.runExclusive(async () => {
      const tokens = this.db.getTokens();
      if (!tokens) {
        throw new NotAuthenticatedError('Run /oauth/start to authenticate with WHOOP');
      }
      return this.doRefresh(tokens, Math.floor(Date.now() / 1000));
    });
  }

  /**
   * Persist tokens obtained from the initial authorization-code exchange.
   * Public so the OAuth callback handler can store the first set of tokens.
   */
  persistFromTokenResponse(data: TokenResponse): StoredTokens {
    const nowSec = Math.floor(Date.now() / 1000);
    const stored: StoredTokens = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: nowSec + data.expires_in,
      scope: data.scope,
      updated_at: nowSec,
    };
    this.db.saveTokens(stored);
    return stored;
  }

  // ── internal ───────────────────────────────────────────────────────────────

  /**
   * MUST be called while holding the mutex. Performs the refresh HTTP call and
   * atomically writes the rotated tokens before returning the new access token.
   */
  private async doRefresh(tokens: StoredTokens, nowSec: number): Promise<string> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: this.config.WHOOP_CLIENT_ID,
      client_secret: this.config.WHOOP_CLIENT_SECRET,
      // `offline` MUST be included on refresh or WHOOP may omit a new refresh token.
      scope: 'offline',
    });

    let res: Response;
    try {
      res = await this.fetchImpl(WHOOP_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
    } catch (err) {
      throw new RefreshFailedError(
        `Network error during WHOOP token refresh: ${(err as Error).message}`,
      );
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // A 4xx on refresh means the refresh token is dead — clear it so the next
      // tool call surfaces a clean "re-auth required" rather than looping.
      if (res.status >= 400 && res.status < 500) {
        this.db.clearTokens();
        logger.warn('WHOOP refresh rejected — cleared stored tokens', { status: res.status });
        throw new ReauthRequiredError(
          `WHOOP refresh token is no longer valid (HTTP ${res.status}). Visit /oauth/start to re-authenticate.`,
        );
      }
      throw new RefreshFailedError(`WHOOP refresh failed: ${res.status} ${text}`);
    }

    const data = (await res.json()) as TokenResponse;
    if (!data.access_token || !data.refresh_token) {
      throw new RefreshFailedError('WHOOP refresh response missing access_token or refresh_token');
    }

    // Atomic write of the rotated token pair BEFORE returning.
    this.db.saveTokens({
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: nowSec + data.expires_in,
      scope: data.scope,
      updated_at: nowSec,
    });

    logger.info('WHOOP access token refreshed', { expiresInSec: data.expires_in });
    return data.access_token;
  }
}
