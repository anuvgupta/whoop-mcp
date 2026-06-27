import crypto from 'node:crypto';
import { OAuthStateError, WhoopApiError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import type { Db } from '../storage/db.js';
import type { Config } from '../config.js';
import { WHOOP_AUTH_URL, WHOOP_SCOPES, WHOOP_TOKEN_URL } from '../config.js';
import type { TokenResponse } from './types.js';
import type { TokenManager } from './tokens.js';

/**
 * WHOOP OAuth 2.0 authorization-code flow (server-side, Flow A in the spec).
 * Runs once per user during bootstrap; refreshes are handled by TokenManager.
 */
export class WhoopOAuth {
  constructor(
    private readonly db: Db,
    private readonly config: Config,
    private readonly tokens: TokenManager,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /**
   * Build the WHOOP authorize URL and persist a fresh CSRF state (≥8 chars per
   * spec §4.8). The caller should redirect the browser to the returned URL.
   */
  buildAuthorizeUrl(): string {
    const state = crypto.randomBytes(16).toString('hex'); // 32 chars
    this.db.saveState(state);

    const params = new URLSearchParams({
      client_id: this.config.WHOOP_CLIENT_ID,
      redirect_uri: this.config.WHOOP_REDIRECT_URI,
      response_type: 'code',
      scope: WHOOP_SCOPES.join(' '),
      state,
    });
    return `${WHOOP_AUTH_URL}?${params.toString()}`;
  }

  /**
   * Handle the OAuth callback: verify state, exchange the code for tokens, and
   * persist them. Returns the stored token metadata (no secrets).
   */
  async handleCallback(code: string, state: string): Promise<{ scope: string; expiresAt: number }> {
    if (!state || !this.db.consumeState(state)) {
      throw new OAuthStateError('OAuth state missing, expired, or already used');
    }
    if (!code) {
      throw new OAuthStateError('Authorization code missing from callback');
    }

    const data = await this.exchangeCode(code);
    const stored = this.tokens.persistFromTokenResponse(data);
    logger.info('WHOOP OAuth complete — tokens stored', { scope: stored.scope });
    return { scope: stored.scope, expiresAt: stored.expires_at };
  }

  /** Exchange an authorization code for tokens (form-encoded per RFC 6749). */
  private async exchangeCode(code: string): Promise<TokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: this.config.WHOOP_CLIENT_ID,
      client_secret: this.config.WHOOP_CLIENT_SECRET,
      redirect_uri: this.config.WHOOP_REDIRECT_URI,
    });

    const res = await this.fetchImpl(WHOOP_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new WhoopApiError(`WHOOP code exchange failed: ${res.status}`, res.status, text);
    }

    const data = (await res.json()) as TokenResponse;
    if (!data.access_token || !data.refresh_token) {
      throw new WhoopApiError(
        'WHOOP code exchange returned no refresh token — ensure the "offline" scope was requested',
        502,
      );
    }
    return data;
  }
}
