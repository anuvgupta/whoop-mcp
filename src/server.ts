import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { logger } from './lib/logger.js';
import { AppError } from './lib/errors.js';
import { handleMcpRequest } from './mcp/transport.js';
import type { AppContext } from './context.js';

/**
 * Builds the Express application: health check, WHOOP OAuth bootstrap routes,
 * the MCP endpoint, and an optional webhook receiver.
 */
export function buildApp(ctx: AppContext): Express {
  const app = express();
  app.disable('x-powered-by');

  // Attach a request id for traceability.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as RequestWithId).requestId = crypto.randomUUID();
    next();
  });

  // JSON for MCP + most routes. Capture the raw body for webhook signature checks.
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as RequestWithRaw).rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: true }));

  // ─── Health ────────────────────────────────────────────────────────────────
  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  // ─── WHOOP OAuth bootstrap (Flow A) ──────────────────────────────────────────
  app.get('/oauth/start', (_req, res, next) => {
    try {
      const url = ctx.oauth.buildAuthorizeUrl();
      res.redirect(url);
    } catch (err) {
      next(err);
    }
  });

  app.get('/oauth/callback', async (req, res, next) => {
    try {
      const code = String(req.query.code ?? '');
      const state = String(req.query.state ?? '');
      const result = await ctx.oauth.handleCallback(code, state);
      res
        .status(200)
        .type('html')
        .send(successPage(result.scope, new Date(result.expiresAt * 1000).toISOString()));
    } catch (err) {
      next(err);
    }
  });

  // ─── MCP endpoint (Streamable HTTP, stateless) ───────────────────────────────
  app.post('/mcp', async (req, res) => {
    await handleMcpRequest(ctx.service, req, res);
  });

  // GET/DELETE on /mcp are used by some clients for SSE/session teardown; in
  // stateless mode we simply reject them with a clear JSON-RPC error.
  const methodNotAllowed = (_req: Request, res: Response): void => {
    res.status(405).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed. Use POST /mcp (stateless mode).' },
      id: null,
    });
  };
  app.get('/mcp', methodNotAllowed);
  app.delete('/mcp', methodNotAllowed);

  // ─── Optional WHOOP webhook receiver (Phase 2) ───────────────────────────────
  app.post('/webhooks/whoop', async (req, res) => {
    // Acknowledge fast (<1s) and process async.
    if (!verifyWebhook(ctx, req)) {
      res.status(401).end();
      return;
    }
    res.status(200).end();
    setImmediate(() => {
      void handleWebhook(ctx, req.body).catch((err) =>
        logger.error('webhook processing failed', { err }),
      );
    });
  });

  // ─── Error handler ───────────────────────────────────────────────────────────
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = (req as RequestWithId).requestId;
    const status = err instanceof AppError ? err.statusCode : 500;
    const code = err instanceof AppError ? err.code : 'INTERNAL_ERROR';
    const message = err instanceof Error ? err.message : 'Internal error';
    logger.error('request error', { requestId, code, status, err });
    if (res.headersSent) return;
    res.status(status).json({ error: code, message, requestId });
  });

  return app;
}

interface RequestWithId extends Request {
  requestId?: string;
}
interface RequestWithRaw extends Request {
  rawBody?: Buffer;
}

function verifyWebhook(ctx: AppContext, req: Request): boolean {
  const secret = ctx.config.WHOOP_WEBHOOK_SECRET;
  if (!secret) return true; // no secret configured → accept (not recommended for prod)
  const signature = req.header('X-WHOOP-Signature') ?? '';
  const raw = (req as RequestWithRaw).rawBody ?? Buffer.from('');
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('base64');
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

async function handleWebhook(ctx: AppContext, body: unknown): Promise<void> {
  // v2 webhooks carry a resource UUID and type; refresh the relevant cache window.
  const evt = body as { type?: string; id?: string };
  logger.info('webhook received', { type: evt.type });
  // Simplest correct behavior: re-sync the recent window so the cache reflects
  // the update. Cheap for single-user data volumes.
  await ctx.service.syncData(2).catch((err) => logger.error('webhook resync failed', { err }));
}

function successPage(scope: string, expiresAt: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>WHOOP connected</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;line-height:1.5}
code{background:#f4f4f5;padding:.1rem .3rem;border-radius:.25rem}</style></head>
<body>
<h1>✅ WHOOP connected</h1>
<p>Tokens stored successfully. Granted scopes: <code>${escapeHtml(scope)}</code></p>
<p>Access token valid until <code>${escapeHtml(expiresAt)}</code> (auto-refreshes).</p>
<p>You can now add this server as a custom connector in Claude:</p>
<p><code>&lt;this-server-url&gt;/mcp</code></p>
</body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}
