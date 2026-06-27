/**
 * Typed error classes used throughout the server. Each carries a stable `code`
 * so callers (and MCP tool handlers) can branch on the failure mode without
 * string-matching messages.
 */

export class AppError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code: string, statusCode = 500) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

/** No WHOOP tokens are stored — the user must run the OAuth bootstrap flow. */
export class NotAuthenticatedError extends AppError {
  constructor(message = 'Not authenticated to WHOOP') {
    super(message, 'NOT_AUTHENTICATED', 401);
  }
}

/** A token refresh against WHOOP failed (network, 4xx, or malformed response). */
export class RefreshFailedError extends AppError {
  constructor(message: string) {
    super(message, 'REFRESH_FAILED', 401);
  }
}

/** The refresh token is no longer valid — full re-authentication is required. */
export class ReauthRequiredError extends AppError {
  constructor(message = 'WHOOP re-authentication required. Visit /oauth/start.') {
    super(message, 'REAUTH_REQUIRED', 401);
  }
}

/** A WHOOP API request failed after retries. */
export class WhoopApiError extends AppError {
  public readonly whoopStatus: number;
  public readonly body: string | undefined;

  constructor(message: string, whoopStatus: number, body?: string) {
    super(message, 'WHOOP_API_ERROR', whoopStatus);
    this.whoopStatus = whoopStatus;
    this.body = body;
  }
}

/** Rate limited by WHOOP (HTTP 429). */
export class RateLimitError extends AppError {
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(`WHOOP rate limit exceeded; retry after ${retryAfterSeconds}s`, 'RATE_LIMITED', 429);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Invalid OAuth state on callback (possible CSRF). */
export class OAuthStateError extends AppError {
  constructor(message = 'Invalid or expired OAuth state') {
    super(message, 'OAUTH_STATE', 400);
  }
}

/** Configuration is invalid or incomplete. */
export class ConfigError extends AppError {
  constructor(message: string) {
    super(message, 'CONFIG_ERROR', 500);
  }
}
