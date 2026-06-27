import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { logger } from '../lib/logger.js';
import { registerTools } from './tools.js';
import type { WhoopService } from './service.js';

/**
 * Streamable HTTP transport wiring. We run in stateless mode: each incoming
 * POST /mcp creates a fresh McpServer + transport, handles the request, and
 * tears down on response close. This is simple and robust for a single-user
 * connector and avoids session bookkeeping across serverless-style restarts.
 */

/** Build a fully-configured McpServer with all tools and prompts registered. */
export function buildMcpServer(service: WhoopService): McpServer {
  const server = new McpServer(
    { name: 'whoop-mcp', version: '1.0.0' },
    {
      capabilities: { tools: {}, prompts: {} },
      instructions:
        'WHOOP fitness data for a single user. Sleep stages, recovery, strain, and workouts. ' +
        'Durations are in minutes; times are in the user local timezone. Recovery is morning-only ' +
        '(available after wake). Day strain accumulates until the cycle closes.',
    },
  );

  registerTools(server, service);
  registerPrompts(server);
  return server;
}

/** A couple of pre-canned analysis prompts (optional MCP capability). */
function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    'morning_briefing',
    {
      title: 'Morning briefing',
      description: 'Summarize last night sleep, today recovery, and current strain into a briefing.',
    },
    () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              'Call get_today_summary and give me a concise morning briefing: how I slept (with REM/Deep/Light), ' +
              'my recovery score and what it implies, and my current strain. End with one actionable suggestion.',
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    'weekly_sleep_review',
    {
      title: 'Weekly sleep review',
      description: 'Analyze the last 7 days of sleep and highlight trends.',
    },
    () => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              'Call get_sleep_stats with days=7, then get_sleep_range for the last 7 days. Summarize trends in ' +
              'total sleep, REM, and deep sleep, flag any nights that stand out, and suggest improvements.',
          },
        },
      ],
    }),
  );
}

/**
 * Express handler for POST /mcp using the stateless Streamable HTTP pattern.
 * Creates a per-request server+transport and cleans up on close.
 */
export async function handleMcpRequest(
  service: WhoopService,
  req: Request,
  res: Response,
): Promise<void> {
  const server = buildMcpServer(service);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  res.on('close', () => {
    void transport.close();
    void server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    logger.error('MCP request handling failed', { err });
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null,
      });
    }
  }
}
