import { loadConfig } from './config.js';
import { logger } from './lib/logger.js';
import { buildContext } from './context.js';
import { buildApp } from './server.js';

/**
 * Entry point: load + validate config, wire dependencies, start Express, and
 * kick off the pre-emptive token refresh job.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  logger.setLevel(config.LOG_LEVEL);

  const ctx = buildContext(config);
  const app = buildApp(ctx);

  const server = app.listen(config.PORT, () => {
    logger.info('whoop-mcp listening', {
      port: config.PORT,
      env: config.NODE_ENV,
      authenticated: ctx.tokens.hasTokens(),
    });
    if (!ctx.tokens.hasTokens()) {
      logger.warn('No WHOOP tokens stored — visit /oauth/start to authenticate');
    }
  });

  // Pre-emptive refresh every 50 minutes (tokens expire ~60 min). Keeps
  // user-facing tool calls instant — they never block on a refresh.
  const REFRESH_INTERVAL_MS = 50 * 60 * 1000;
  const refreshTimer = setInterval(() => {
    if (!ctx.tokens.hasTokens()) return;
    ctx.tokens
      .getValidAccessToken()
      .then(() => logger.info('Pre-emptive refresh OK'))
      .catch((err) => logger.error('Pre-emptive refresh failed', { err }));
  }, REFRESH_INTERVAL_MS);
  refreshTimer.unref();

  const shutdown = (signal: string): void => {
    logger.info('shutting down', { signal });
    clearInterval(refreshTimer);
    server.close(() => {
      ctx.db.close();
      process.exit(0);
    });
    // Force-exit if graceful close hangs.
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.error('fatal startup error', { err });
  process.exit(1);
});
