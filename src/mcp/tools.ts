import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { logger } from '../lib/logger.js';
import { AppError } from '../lib/errors.js';
import type { WhoopService } from './service.js';
import {
  recoveryTrendsInput,
  sleepRangeInput,
  sleepStatsInput,
  syncDataInput,
  workoutsRangeInput,
} from './schemas.js';

/**
 * Registers all WHOOP MCP tools on an McpServer. Each handler is wrapped with
 * uniform timing/logging and error → MCP-result mapping.
 */
export function registerTools(server: McpServer, service: WhoopService): void {
  const ok = (data: unknown): CallToolResult => ({
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  });

  /** Wrap a handler with timing, structured logging, and error mapping. */
  function handler<A extends unknown[]>(
    name: string,
    fn: (...args: A) => Promise<unknown>,
  ): (...args: A) => Promise<CallToolResult> {
    return async (...args: A) => {
      const startedAt = Date.now();
      try {
        const result = await fn(...args);
        logger.info('tool call ok', { tool: name, durationMs: Date.now() - startedAt });
        return ok(result);
      } catch (err) {
        const durationMs = Date.now() - startedAt;
        const code = err instanceof AppError ? err.code : 'INTERNAL_ERROR';
        const message = err instanceof Error ? err.message : String(err);
        logger.error('tool call failed', { tool: name, durationMs, code, err });
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({ error: code, message }, null, 2),
            },
          ],
        };
      }
    };
  }

  server.registerTool(
    'whoop_auth_status',
    {
      title: 'WHOOP auth status',
      description:
        'Check whether the server is authenticated to WHOOP. Returns auth state and the URL to start auth if needed.',
    },
    handler('whoop_auth_status', async () => service.authStatus()),
  );

  server.registerTool(
    'get_sleep_last_night',
    {
      title: 'Sleep last night',
      description:
        "Returns the most recent main sleep session (not naps) with full stage breakdown (REM/Deep/Light/Awake in minutes), performance score, and efficiency. Use when the user asks about 'last night' or 'how I slept'.",
    },
    handler('get_sleep_last_night', async () => service.getSleepLastNight()),
  );

  server.registerTool(
    'get_sleep_range',
    {
      title: 'Sleep over a date range',
      description:
        'Returns sleep records between two dates (inclusive). Use for trend analysis, weekly reviews, or specific date queries. Dates are interpreted in UTC; times are returned in the user local timezone.',
      inputSchema: sleepRangeInput,
    },
    handler('get_sleep_range', async ({ start, end, includeNaps }) =>
      service.getSleepRange(start, end, includeNaps ?? false),
    ),
  );

  server.registerTool(
    'get_sleep_stats',
    {
      title: 'Aggregated sleep statistics',
      description:
        'Aggregated sleep statistics over a date range. Returns averages for total sleep, REM minutes, deep (slow-wave) minutes, light minutes, awake minutes, efficiency, performance score, and respiratory rate.',
      inputSchema: sleepStatsInput,
    },
    handler('get_sleep_stats', async ({ days }) => service.getSleepStats(days ?? 7)),
  );

  server.registerTool(
    'get_recovery_today',
    {
      title: "Today's recovery",
      description:
        "Returns today's recovery score (HRV, RHR, SpO2, skin temp). Only available after the user has woken up and their sleep cycle has closed; otherwise returns { available: false } with a reason.",
    },
    handler('get_recovery_today', async () => service.getRecoveryToday()),
  );

  server.registerTool(
    'get_recovery_trends',
    {
      title: 'Recovery trends',
      description:
        'Recovery score, HRV, and RHR trends over a date range, plus a summary with average score and 7-day HRV / RHR deltas.',
      inputSchema: recoveryTrendsInput,
    },
    handler('get_recovery_trends', async ({ days }) => service.getRecoveryTrends(days ?? 14)),
  );

  server.registerTool(
    'get_strain_today',
    {
      title: "Today's strain",
      description:
        "Current day strain accumulated so far. Note: the value increases throughout the day until the cycle closes at the user's wake time. Check isComplete to know whether the number is final.",
    },
    handler('get_strain_today', async () => service.getStrainToday()),
  );

  server.registerTool(
    'get_today_summary',
    {
      title: 'Morning briefing',
      description:
        "Morning briefing — combines last night's sleep, today's recovery, and current strain in one call. Use when the user wants a daily check-in or briefing.",
    },
    handler('get_today_summary', async () => service.getTodaySummary()),
  );

  server.registerTool(
    'get_workouts_range',
    {
      title: 'Workouts over a date range',
      description:
        'Workouts (including recovery activities in v2) within a date range, with strain, heart-rate zone minutes, distance, and kilojoules.',
      inputSchema: workoutsRangeInput,
    },
    handler('get_workouts_range', async ({ start, end }) => service.getWorkoutsRange(start, end)),
  );

  server.registerTool(
    'sync_data',
    {
      title: 'Force data sync',
      description:
        'Force-refresh the local cache from the WHOOP API for the last N days. Use after the user explicitly logs new activity or if data seems stale.',
      inputSchema: syncDataInput,
    },
    handler('sync_data', async ({ days }) => service.syncData(days ?? 7)),
  );
}
