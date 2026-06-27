import { describe, it, expect, beforeEach, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerTools } from '../../src/mcp/tools.js';
import { WhoopService } from '../../src/mcp/service.js';
import type { Cache } from '../../src/storage/cache.js';
import type { TokenManager } from '../../src/whoop/tokens.js';
import { testConfig } from '../helpers.js';
import { scoredSleep, scoredRecovery, scoredCycle, scoredWorkout } from '../fixtures/whoop-responses/sleep.js';

/**
 * Exercises tools.ts end-to-end through the real MCP SDK over an in-memory
 * transport: list tools, call them, and verify result/error shapes.
 */
function buildClientServer(service: WhoopService): Promise<Client> {
  const server = new McpServer({ name: 'test', version: '0.0.0' }, { capabilities: { tools: {} } });
  registerTools(server, service);

  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  return Promise.all([server.connect(serverT), client.connect(clientT)]).then(() => client);
}

function stubCache(over: Partial<Record<keyof Cache, unknown>> = {}): Cache {
  return {
    getSleeps: vi.fn(async () => [scoredSleep]),
    getRecoveries: vi.fn(async () => [scoredRecovery]),
    getCycles: vi.fn(async () => [scoredCycle]),
    getWorkouts: vi.fn(async () => [scoredWorkout]),
    sync: vi.fn(async () => ({ sleeps: 1, recoveries: 1, cycles: 1, workouts: 1 })),
    ...over,
  } as unknown as Cache;
}

const stubTokens = () =>
  ({ status: () => ({ authenticated: true, expiresAt: 4102444800, scope: 'offline' }) }) as unknown as TokenManager;

function service(cache = stubCache()): WhoopService {
  return new WhoopService(cache, stubTokens(), testConfig());
}

describe('MCP tool registration', () => {
  let client: Client;

  beforeEach(async () => {
    client = await buildClientServer(service());
  });

  it('lists all 10 tools with descriptions and valid schemas', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'get_recovery_today',
        'get_recovery_trends',
        'get_sleep_last_night',
        'get_sleep_range',
        'get_sleep_stats',
        'get_strain_today',
        'get_today_summary',
        'get_workouts_range',
        'sync_data',
        'whoop_auth_status',
      ].sort(),
    );
    for (const t of tools) {
      expect(t.description && t.description.length).toBeGreaterThan(10);
      expect(t.inputSchema).toBeTruthy();
    }
  });

  it('calls get_sleep_last_night and returns parseable JSON content', async () => {
    const res = await client.callTool({ name: 'get_sleep_last_night', arguments: {} });
    const content = res.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0].text);
    expect(parsed.stages.remMin).toBe(90);
  });

  it('validates input and accepts a typed argument', async () => {
    const res = await client.callTool({
      name: 'get_sleep_range',
      arguments: { start: '2026-06-26', end: '2026-06-26' },
    });
    const content = res.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0].text);
    expect(Array.isArray(parsed)).toBe(true);
  });

  it('maps a thrown error to an MCP error result', async () => {
    const failing = service(
      stubCache({
        getSleeps: vi.fn(async () => {
          throw new Error('boom');
        }),
      }),
    );
    const c = await buildClientServer(failing);
    const res = await c.callTool({ name: 'get_sleep_stats', arguments: {} });
    expect(res.isError).toBe(true);
    const content = res.content as Array<{ type: string; text: string }>;
    const parsed = JSON.parse(content[0].text);
    expect(parsed.error).toBe('INTERNAL_ERROR');
  });
});
