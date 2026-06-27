import type { WhoopClient } from './client.js';
import type {
  BodyMeasurement,
  Cycle,
  Paginated,
  Recovery,
  Sleep,
  UserProfile,
  Workout,
} from './types.js';

/**
 * Typed wrappers around WHOOP v2 endpoints, including cursor pagination.
 * Date filters use ISO 8601 UTC (`start` / `end`).
 */
export class WhoopEndpoints {
  constructor(private readonly client: WhoopClient) {}

  getProfile(): Promise<UserProfile> {
    return this.client.get<UserProfile>('/v2/user/profile/basic');
  }

  getBodyMeasurement(): Promise<BodyMeasurement> {
    return this.client.get<BodyMeasurement>('/v2/user/measurement/body');
  }

  getSleepById(id: string): Promise<Sleep> {
    return this.client.get<Sleep>(`/v2/activity/sleep/${id}`);
  }

  getWorkoutById(id: string): Promise<Workout> {
    return this.client.get<Workout>(`/v2/activity/workout/${id}`);
  }

  getRecoveryForCycle(cycleId: number): Promise<Recovery> {
    return this.client.get<Recovery>(`/v2/recovery/${cycleId}`);
  }

  /** A single page of sleeps (most recent first). */
  getSleepPage(params: PageParams): Promise<Paginated<Sleep>> {
    return this.client.get<Paginated<Sleep>>('/v2/activity/sleep', { query: pageQuery(params) });
  }

  /** A single page of recoveries (most recent sleep first). */
  getRecoveryPage(params: PageParams): Promise<Paginated<Recovery>> {
    return this.client.get<Paginated<Recovery>>('/v2/recovery', { query: pageQuery(params) });
  }

  /** A single page of cycles (most recent first). */
  getCyclePage(params: PageParams): Promise<Paginated<Cycle>> {
    return this.client.get<Paginated<Cycle>>('/v2/cycle', { query: pageQuery(params) });
  }

  /** A single page of workouts. */
  getWorkoutPage(params: PageParams): Promise<Paginated<Workout>> {
    return this.client.get<Paginated<Workout>>('/v2/activity/workout', { query: pageQuery(params) });
  }

  // ─── Pagination helpers (follow next_token until exhausted) ────────────────

  getAllSleeps(start: string, end: string, limit = 25): Promise<Sleep[]> {
    return this.collect((token) => this.getSleepPage({ start, end, limit, nextToken: token }));
  }

  getAllRecoveries(start: string, end: string, limit = 25): Promise<Recovery[]> {
    return this.collect((token) => this.getRecoveryPage({ start, end, limit, nextToken: token }));
  }

  getAllCycles(start: string, end: string, limit = 25): Promise<Cycle[]> {
    return this.collect((token) => this.getCyclePage({ start, end, limit, nextToken: token }));
  }

  getAllWorkouts(start: string, end: string, limit = 25): Promise<Workout[]> {
    return this.collect((token) => this.getWorkoutPage({ start, end, limit, nextToken: token }));
  }

  private async collect<T>(
    fetchPage: (nextToken?: string) => Promise<Paginated<T>>,
  ): Promise<T[]> {
    const out: T[] = [];
    let token: string | undefined;
    // Safety bound: WHOOP page size maxes at 25; cap at 40 pages (~1000 records).
    for (let i = 0; i < 40; i++) {
      const page = await fetchPage(token);
      if (page.records?.length) out.push(...page.records);
      if (!page.next_token) break;
      token = page.next_token;
    }
    return out;
  }
}

export interface PageParams {
  start?: string;
  end?: string;
  limit?: number;
  nextToken?: string;
}

function pageQuery(p: PageParams): Record<string, string | number | undefined> {
  return {
    start: p.start,
    end: p.end,
    limit: p.limit,
    nextToken: p.nextToken,
  };
}
