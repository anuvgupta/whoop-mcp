import { describe, it, expect, vi } from 'vitest';
import { WhoopService, type ShapedSleep, type SleepStats } from '../../src/mcp/service.js';
import type { Cache } from '../../src/storage/cache.js';
import type { TokenManager } from '../../src/whoop/tokens.js';
import { testConfig } from '../helpers.js';
import {
  scoredSleep,
  scoredSleepPrev,
  napSleep,
  pendingSleep,
  scoredRecovery,
  scoredCycle,
  scoredWorkout,
} from '../fixtures/whoop-responses/sleep.js';

function stubCache(over: Partial<Record<keyof Cache, unknown>> = {}): Cache {
  return {
    getSleeps: vi.fn(async () => [scoredSleep, napSleep, scoredSleepPrev]),
    getRecoveries: vi.fn(async () => [scoredRecovery]),
    getCycles: vi.fn(async () => [scoredCycle]),
    getWorkouts: vi.fn(async () => [scoredWorkout]),
    sync: vi.fn(async () => ({ sleeps: 3, recoveries: 1, cycles: 1, workouts: 1 })),
    ...over,
  } as unknown as Cache;
}

const stubTokens = (authenticated = true): TokenManager =>
  ({
    status: () =>
      authenticated
        ? { authenticated: true, expiresAt: 4102444800, scope: 'offline' }
        : { authenticated: false },
  }) as unknown as TokenManager;

function service(cache = stubCache(), tokens = stubTokens()): WhoopService {
  return new WhoopService(cache, tokens, testConfig());
}

describe('WhoopService — sleep', () => {
  it('get_sleep_last_night converts milliseconds to minutes', async () => {
    const result = (await service().getSleepLastNight()) as ShapedSleep;
    expect(result.stages).toEqual({ remMin: 90, deepMin: 120, lightMin: 240, awakeMin: 30 });
    expect(result.totalSleepMin).toBe(450); // 90 + 120 + 240
    expect(result.timeInBedMin).toBe(480);
    expect(result.nap).toBe(false); // picks main sleep, not the nap
  });

  it('get_sleep_last_night converts UTC start/end to the user local timezone', async () => {
    const result = (await service().getSleepLastNight()) as ShapedSleep;
    // 2026-06-26T04:00Z → 00:00 EDT; 12:00Z → 08:00 EDT
    expect(result.start).toBe('2026-06-26 00:00');
    expect(result.end).toBe('2026-06-26 08:00');
  });

  it('respects a different timezone', async () => {
    const svc = new WhoopService(stubCache(), stubTokens(), testConfig({ WHOOP_USER_TZ: 'America/Los_Angeles' }));
    const result = (await svc.getSleepLastNight()) as ShapedSleep;
    // 2026-06-26T04:00Z → 21:00 PDT the previous day
    expect(result.start).toBe('2026-06-25 21:00');
  });

  it('get_sleep_range excludes naps by default and includes them when asked', async () => {
    const withoutNaps = await service().getSleepRange('2026-06-25', '2026-06-26', false);
    expect(withoutNaps.every((s) => !s.nap)).toBe(true);
    expect(withoutNaps.length).toBe(2);

    const withNaps = await service().getSleepRange('2026-06-25', '2026-06-26', true);
    expect(withNaps.some((s) => s.nap)).toBe(true);
    expect(withNaps.length).toBe(3);
  });

  it('get_sleep_stats averages match hand-computed values', async () => {
    // Two scored main sleeps:
    //   night A: rem 90, deep 120, light 240, awake 30, eff 94, perf 92, rr 15.2
    //   night B: rem 60, deep 60,  light 300, awake 10, eff 88, perf 80, rr 14.8
    const stats: SleepStats = await service().getSleepStats(7);
    expect(stats.count).toBe(2);
    expect(stats.avg.remMin).toBe(75); // (90+60)/2
    expect(stats.avg.deepMin).toBe(90); // (120+60)/2
    expect(stats.avg.lightMin).toBe(270); // (240+300)/2
    expect(stats.avg.awakeMin).toBe(20); // (30+10)/2
    expect(stats.avg.totalSleepMin).toBe(435); // ((450)+(420))/2
    expect(stats.avg.efficiency).toBe(91); // (94+88)/2
    expect(stats.avg.performance).toBe(86); // (92+80)/2
    expect(stats.avg.respiratoryRate).toBe(15); // (15.2+14.8)/2
  });

  it('get_sleep_stats returns a zeroed structure with no data instead of crashing', async () => {
    const svc = service(stubCache({ getSleeps: vi.fn(async () => []) }));
    const stats = await svc.getSleepStats(7);
    expect(stats.count).toBe(0);
    expect(stats.avg.remMin).toBe(0);
  });

  it('handles an empty WHOOP response for last night gracefully', async () => {
    const svc = service(stubCache({ getSleeps: vi.fn(async () => []) }));
    const result = await svc.getSleepLastNight();
    expect(result).toMatchObject({ available: false });
  });

  it('surfaces a PENDING_SCORE sleep with a note instead of crashing', async () => {
    const svc = service(stubCache({ getSleeps: vi.fn(async () => [pendingSleep]) }));
    const result = (await svc.getSleepLastNight()) as ShapedSleep;
    expect(result.scoreState).toBe('PENDING_SCORE');
    expect(result.note).toContain('scored');
    expect(result.stages).toBeUndefined();
  });
});

describe('WhoopService — recovery / strain / workouts', () => {
  it('get_recovery_today shapes HRV, RHR, SpO2', async () => {
    const result = await service().getRecoveryToday();
    expect(result).toMatchObject({
      score: 66,
      hrvMs: 78.5,
      rhrBpm: 52,
      spo2: 96.5,
      calibrating: false,
    });
  });

  it('get_recovery_today returns available:false when nothing scored', async () => {
    const svc = service(stubCache({ getRecoveries: vi.fn(async () => []) }));
    expect(await svc.getRecoveryToday()).toMatchObject({ available: false });
  });

  it('get_strain_today marks an open cycle as not complete', async () => {
    const result = await service().getStrainToday();
    expect(result).toMatchObject({ strain: 12.4, kilojoules: 8201, isComplete: false });
  });

  it('get_workouts_range converts HR zones to minutes', async () => {
    const result = await service().getWorkoutsRange('2026-06-26', '2026-06-26');
    expect(result[0].heartRateZonesMin).toEqual({
      zone0: 0,
      zone1: 10,
      zone2: 20,
      zone3: 20,
      zone4: 10,
      zone5: 0,
    });
    expect(result[0].strain).toBe(9.8);
    expect(result[0].distanceMeters).toBeCloseTo(8046.7);
  });

  it('get_today_summary composes sleep, recovery, and strain', async () => {
    const summary = await service().getTodaySummary();
    expect(summary.sleep).toBeTruthy();
    expect(summary.recovery).toBeTruthy();
    expect(summary.strain).toBeTruthy();
    expect(summary.generatedAt).toMatch(/Z$/);
  });

  it('sync_data reports records updated', async () => {
    const result = await service().syncData(7);
    expect(result.recordsUpdated).toEqual({ sleeps: 3, recoveries: 1, cycles: 1, workouts: 1 });
  });
});

describe('WhoopService — auth status', () => {
  it('returns authUrl when not authenticated', () => {
    const svc = service(stubCache(), stubTokens(false));
    const status = svc.authStatus();
    expect(status.authenticated).toBe(false);
    expect(status.authUrl).toBe('https://example.test/oauth/start');
  });

  it('returns expiry when authenticated', () => {
    const status = service().authStatus();
    expect(status.authenticated).toBe(true);
    expect(status.tokenExpiresAt).toMatch(/Z$/);
  });
});
