/**
 * CLI helper to run the initial WHOOP OAuth flow locally.
 *
 * Usage:
 *   npm run bootstrap-auth
 *
 * Starts a tiny local server, prints the WHOOP authorize URL, waits for the
 * callback, exchanges the code, and writes tokens to the configured DB_PATH.
 * Set WHOOP_REDIRECT_URI to http://localhost:<port>/oauth/callback for local use.
 */
import { loadConfig } from '../src/config.js';
import { buildContext } from '../src/context.js';
import { buildApp } from '../src/server.js';
import { logger } from '../src/lib/logger.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const ctx = buildContext(config);
  const app = buildApp(ctx);

  let port = config.PORT;
  try {
    const u = new URL(config.WHOOP_REDIRECT_URI);
    if (u.port) port = Number(u.port);
  } catch {
    /* keep config.PORT */
  }

  const server = app.listen(port, () => {
    const authUrl = ctx.oauth.buildAuthorizeUrl();
    logger.info('Bootstrap server started', { port });
    // eslint-disable-next-line no-console
    console.log('\n1. Open this URL in your browser and authorize WHOOP:\n');
    // eslint-disable-next-line no-console
    console.log('   ' + authUrl + '\n');
    // eslint-disable-next-line no-console
    console.log('2. After approving, you will be redirected back here.\n');
  });

  // Poll for tokens; exit once stored.
  const interval = setInterval(() => {
    if (ctx.tokens.hasTokens()) {
      // eslint-disable-next-line no-console
      console.log('\n✅ Tokens stored. WHOOP is connected. You can stop this script.\n');
      clearInterval(interval);
      server.close(() => {
        ctx.db.close();
        process.exit(0);
      });
    }
  }, 1000);
}

main().catch((err) => {
  logger.error('bootstrap-auth failed', { err });
  process.exit(1);
});
