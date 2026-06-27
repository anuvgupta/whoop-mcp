import { logger } from '../lib/logger.js';
import type { CacheTable, Db } from './db.js';
import type { WhoopEndpoints } from '../whoop/endpoints.js';
import type { Cycle, Recovery, Sleep, Workout } from '../whoop/types.js';

/**
 * Read-through cache over the WHOOP endpoints. Data is stored in SQLite keyed by
 * record UUID/id. TTL: recent data (last 7 days) refreshes hourly; older data
 * after 24h. `sync_data` clears a window and refetches.
 */

const HOUR = 3600;
const DAY = 86400;
const RECENT_TTL = HOUR;
const OLD_TTL = DAY;
const RECENT_WINDOW_SEC = 7 * DAY;

export class Cache {
  constructor(
    private readonly db: Db,
    private readonly endpoints: WhoopEndpoints,
  ) {}

  /**
   * Sleeps whose `start` falls in [startIso, endIso]. Serves from cache when the
   * window is fully covered and fresh; otherwise refetches the window.
   */
  async getSleeps(startIso: string, endIso: string, force = false): Promise<Sleep[]> {
    return this.getRange<Sleep>('sleep_cache', startIso, endIso, force, () =>
      this.endpoints.getAllSleeps(startIso, endIso),
    );
  }

  async getRecoveries(startIso: string, endIso: string, force = false): Promise<Recovery[]> {
    return this.getRange<Recovery>('recovery_cache', startIso, endIso, force, () =>
      this.endpoints.getAllRecoveries(startIso, endIso),
    );
  }

  async getCycles(startIso: string, endIso: string, force = false): Promise<Cycle[]> {
    return this.getRange<Cycle>('cycle_cache', startIso, endIso, force, () =>
      this.endpoints.getAllCycles(startIso, endIso),
    );
  }

  async getWorkouts(startIso: string, endIso: string, force = false): Promise<Workout[]> {
    return this.getRange<Workout>('workout_cache', startIso, endIso, force, () =>
      this.endpoints.getAllWorkouts(startIso, endIso),
    );
  }

  /** Clear a window across all caches and refetch from WHOOP. */
  async sync(startIso: string, endIso: string): Promise<{
    sleeps: number;
    recoveries: number;
    cycles: number;
    workouts: number;
  }> {
    for (const t of ['sleep_cache', 'recovery_cache', 'cycle_cache', 'workout_cache'] as CacheTable[]) {
      const cleared = this.db.clearCacheRange(t, startIso, endIso);
      logger.debug('Cache window cleared', { table: t, cleared });
    }
    const [sleeps, recoveries, cycles, workouts] = await Promise.all([
      this.getSleeps(startIso, endIso, true),
      this.getRecoveries(startIso, endIso, true),
      this.getCycles(startIso, endIso, true),
      this.getWorkouts(startIso, endIso, true),
    ]);
    return {
      sleeps: sleeps.length,
      recoveries: recoveries.length,
      cycles: cycles.length,
      workouts: workouts.length,
    };
  }

  // ── internal ─────────────────────────────────────────────────────────────

  private async getRange<T>(
    table: CacheTable,
    startIso: string,
    endIso: string,
    force: boolean,
    fetcher: () => Promise<T[]>,
  ): Promise<T[]> {
    if (!force) {
      const rows = this.db.getCacheRange(table, startIso, endIso);
      if (rows.length > 0 && rows.every((r) => this.isFresh(r.fetched_at, r.start))) {
        logger.debug('Cache hit', { table, count: rows.length });
        return rows.map((r) => JSON.parse(r.payload) as T);
      }
    }

    logger.debug('Cache miss — fetching from WHOOP', { table, force });
    const records = await fetcher();
    const nowSec = Math.floor(Date.now() / 1000);
    for (const rec of records) {
      this.writeRecord(table, rec, nowSec);
    }
    return records;
  }

  private writeRecord(table: CacheTable, rec: unknown, nowSec: number): void {
    const r = rec as Record<string, unknown>;
    const id = String(r.id ?? r.cycle_id ?? r.sleep_id);
    const start = String(r.start ?? r.created_at ?? new Date(nowSec * 1000).toISOString());
    const end = String(r.end ?? r.updated_at ?? start);
    const isNap = table === 'sleep_cache' ? (r.nap ? 1 : 0) : undefined;
    this.db.upsertCache(table, {
      id,
      start,
      end,
      is_nap: isNap,
      payload: JSON.stringify(rec),
      fetched_at: nowSec,
    });
  }

  private isFresh(fetchedAt: number, startIso: string): boolean {
    const nowSec = Math.floor(Date.now() / 1000);
    const age = nowSec - fetchedAt;
    const recordAgeSec = nowSec - Math.floor(new Date(startIso).getTime() / 1000);
    const ttl = recordAgeSec <= RECENT_WINDOW_SEC ? RECENT_TTL : OLD_TTL;
    return age < ttl;
  }
}
