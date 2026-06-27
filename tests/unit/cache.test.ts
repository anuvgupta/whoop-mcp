import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Cache } from '../../src/storage/cache.js';
import type { WhoopEndpoints } from '../../src/whoop/endpoints.js';
import { Db } from '../../src/storage/db.js';
import { memoryDb } from '../helpers.js';
import { scoredSleep, scoredRecovery, scoredCycle, scoredWorkout } from '../fixtures/whoop-responses/sleep.js';

/** Build a stub WhoopEndpoints exposing only the pagination collectors Cache uses. */
function stubEndpoints(over: Partial<Record<keyof WhoopEndpoints, unknown>> = {}): WhoopEndpoints {
  return {
    getAllSleeps: vi.fn(async () => [scoredSleep]),
    getAllRecoveries: vi.fn(async () => [scoredRecovery]),
    getAllCycles: vi.fn(async () => [scoredCycle]),
    getAllWorkouts: vi.fn(async () => [scoredWorkout]),
    ...over,
  } as unknown as WhoopEndpoints;
}

const FULL_RANGE = ['2000-01-01T00:00:00.000Z', '2100-01-01T00:00:00.000Z'] as const;

describe('Cache', () => {
  let db: Db;

  beforeEach(() => {
    db = memoryDb();
  });

  it('cache miss triggers a fetch and stores the records', async () => {
    const endpoints = stubEndpoints();
    const cache = new Cache(db, endpoints);

    const sleeps = await cache.getSleeps(...FULL_RANGE);
    expect(sleeps.length).toBe(1);
    expect(endpoints.getAllSleeps).toHaveBeenCalledTimes(1);
    expect(db.getCacheById('sleep_cache', scoredSleep.id)).not.toBeNull();
  });

  it('cache hit returns without an HTTP fetch', async () => {
    const endpoints = stubEndpoints();
    const cache = new Cache(db, endpoints);

    await cache.getSleeps(...FULL_RANGE); // populate
    const sleeps = await cache.getSleeps(...FULL_RANGE); // should hit cache
    expect(sleeps.length).toBe(1);
    expect(endpoints.getAllSleeps).toHaveBeenCalledTimes(1); // not called again
  });

  it('refetches when the cached entry is stale', async () => {
    const endpoints = stubEndpoints();
    const cache = new Cache(db, endpoints);

    await cache.getSleeps(...FULL_RANGE);
    // Force staleness: rewrite fetched_at far in the past (older than 24h TTL).
    db.raw.prepare('UPDATE sleep_cache SET fetched_at = ?').run(1);

    await cache.getSleeps(...FULL_RANGE);
    expect(endpoints.getAllSleeps).toHaveBeenCalledTimes(2);
  });

  it('force=true bypasses the cache', async () => {
    const endpoints = stubEndpoints();
    const cache = new Cache(db, endpoints);

    await cache.getSleeps(...FULL_RANGE);
    await cache.getSleeps(FULL_RANGE[0], FULL_RANGE[1], true);
    expect(endpoints.getAllSleeps).toHaveBeenCalledTimes(2);
  });

  it('sync clears the window and repopulates all caches', async () => {
    const endpoints = stubEndpoints();
    const cache = new Cache(db, endpoints);

    await cache.getSleeps(...FULL_RANGE); // populate sleep cache once

    const result = await cache.sync(FULL_RANGE[0], FULL_RANGE[1]);
    expect(result).toEqual({ sleeps: 1, recoveries: 1, cycles: 1, workouts: 1 });
    // sync forces a fresh fetch, so getAllSleeps was called twice total.
    expect(endpoints.getAllSleeps).toHaveBeenCalledTimes(2);
    expect(endpoints.getAllRecoveries).toHaveBeenCalledTimes(1);
  });
});
