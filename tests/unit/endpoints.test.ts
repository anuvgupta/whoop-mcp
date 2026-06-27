import { describe, it, expect, vi } from 'vitest';
import { WhoopEndpoints } from '../../src/whoop/endpoints.js';
import type { WhoopClient } from '../../src/whoop/client.js';
import type { Paginated, Sleep } from '../../src/whoop/types.js';
import { scoredSleep, scoredSleepPrev } from '../fixtures/whoop-responses/sleep.js';

/** A fake WhoopClient capturing the path + query of each get(). */
function fakeClient(
  responder: (path: string, query?: Record<string, unknown>) => unknown,
): { client: WhoopClient; calls: Array<{ path: string; query?: Record<string, unknown> }> } {
  const calls: Array<{ path: string; query?: Record<string, unknown> }> = [];
  const get = vi.fn(async (path: string, opts?: { query?: Record<string, unknown> }) => {
    calls.push({ path, query: opts?.query });
    return responder(path, opts?.query);
  });
  return { client: { get } as unknown as WhoopClient, calls };
}

describe('WhoopEndpoints', () => {
  it('builds the correct path for single-resource fetches', async () => {
    const { client, calls } = fakeClient(() => scoredSleep);
    const ep = new WhoopEndpoints(client);

    await ep.getSleepById('abc');
    await ep.getProfile();
    await ep.getRecoveryForCycle(42);

    expect(calls[0].path).toBe('/v2/activity/sleep/abc');
    expect(calls[1].path).toBe('/v2/user/profile/basic');
    expect(calls[2].path).toBe('/v2/recovery/42');
  });

  it('passes start/end/limit as query params on list endpoints', async () => {
    const { client, calls } = fakeClient(
      (): Paginated<Sleep> => ({ records: [scoredSleep], next_token: null }),
    );
    const ep = new WhoopEndpoints(client);

    await ep.getSleepPage({ start: 'A', end: 'B', limit: 25 });
    expect(calls[0].query).toMatchObject({ start: 'A', end: 'B', limit: 25 });
  });

  it('follows next_token across pages until exhausted', async () => {
    let page = 0;
    const { client, calls } = fakeClient((): Paginated<Sleep> => {
      page++;
      if (page === 1) return { records: [scoredSleep], next_token: 'TOKEN2' };
      return { records: [scoredSleepPrev], next_token: null };
    });
    const ep = new WhoopEndpoints(client);

    const all = await ep.getAllSleeps('A', 'B');
    expect(all.map((s) => s.id)).toEqual([scoredSleep.id, scoredSleepPrev.id]);
    expect(calls.length).toBe(2);
    expect(calls[1].query?.nextToken).toBe('TOKEN2');
  });

  it('stops paginating when records is empty and no token', async () => {
    const { client } = fakeClient((): Paginated<Sleep> => ({ records: [], next_token: null }));
    const ep = new WhoopEndpoints(client);
    const all = await ep.getAllWorkouts('A', 'B');
    expect(all).toEqual([]);
  });
});
