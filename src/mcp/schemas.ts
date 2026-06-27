import { z } from 'zod';

/**
 * Zod raw shapes for MCP tool inputs. The MCP SDK's `registerTool` accepts a
 * ZodRawShape (a plain object of Zod schemas) as `inputSchema`.
 */

export const emptyInput = {} as const;

export const sleepRangeInput = {
  start: z.string().describe('Start date (YYYY-MM-DD or ISO 8601). Inclusive.'),
  end: z.string().describe('End date (YYYY-MM-DD or ISO 8601). Inclusive.'),
  includeNaps: z.boolean().optional().describe('Include naps in addition to main sleeps. Default false.'),
};

export const sleepStatsInput = {
  days: z
    .number()
    .int()
    .min(1)
    .max(90)
    .optional()
    .describe('Number of days back to aggregate (1-90). Default 7.'),
};

export const recoveryTrendsInput = {
  days: z
    .number()
    .int()
    .min(1)
    .max(90)
    .optional()
    .describe('Number of days back to analyze (1-90). Default 14.'),
};

export const workoutsRangeInput = {
  start: z.string().describe('Start date (YYYY-MM-DD or ISO 8601). Inclusive.'),
  end: z.string().describe('End date (YYYY-MM-DD or ISO 8601). Inclusive.'),
};

export const syncDataInput = {
  days: z
    .number()
    .int()
    .min(1)
    .max(90)
    .optional()
    .describe('Number of days back to re-sync from WHOOP (1-90). Default 7.'),
};
