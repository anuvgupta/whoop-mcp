import { msToMin, toLocal, toLocalDate, isoDaysAgo, isoNow, normalizeDate } from '../lib/time.js';
import type { Cache } from '../storage/cache.js';
import type { TokenManager } from '../whoop/tokens.js';
import type { Config } from '../config.js';
import type { Cycle, Recovery, Sleep, Workout } from '../whoop/types.js';

/**
 * Business logic for every MCP tool. Returns clean, named structures with
 * durations in minutes and times in the user's local timezone. Kept free of any
 * MCP-SDK types so it can be unit-tested directly.
 */
export class WhoopService {
  constructor(
    private readonly cache: Cache,
    private readonly tokens: TokenManager,
    private readonly config: Config,
  ) {}

  private get tz(): string {
    return this.config.WHOOP_USER_TZ;
  }

  /** Public base URL of this server, derived from the WHOOP redirect URI. */
  private get publicBaseUrl(): string {
    try {
      const u = new URL(this.config.WHOOP_REDIRECT_URI);
      return `${u.protocol}//${u.host}`;
    } catch {
      return '';
    }
  }

  // ─── 9.1 auth status ───────────────────────────────────────────────────────

  authStatus(): { authenticated: boolean; authUrl?: string; tokenExpiresAt?: string } {
    const s = this.tokens.status();
    if (!s.authenticated) {
      return { authenticated: false, authUrl: `${this.publicBaseUrl}/oauth/start` };
    }
    return {
      authenticated: true,
      tokenExpiresAt: s.expiresAt ? new Date(s.expiresAt * 1000).toISOString() : undefined,
    };
  }

  // ─── 9.2 sleep last night ──────────────────────────────────────────────────

  async getSleepLastNight(): Promise<ShapedSleep | { available: false; reason: string }> {
    // Look back 2 days to be robust to late wake times / timezone offsets.
    const sleeps = await this.cache.getSleeps(isoDaysAgo(2), isoNow());
    const mains = sleeps
      .filter((s) => !s.nap)
      .sort((a, b) => new Date(b.start).getTime() - new Date(a.start).getTime());
    if (mains.length === 0) {
      return { available: false, reason: 'No main sleep found in the last 2 days.' };
    }
    return this.shapeSleep(mains[0]);
  }

  // ─── 9.3 sleep range ───────────────────────────────────────────────────────

  async getSleepRange(start: string, end: string, includeNaps = false): Promise<ShapedSleep[]> {
    const startIso = normalizeDate(start, false);
    const endIso = normalizeDate(end, true);
    const sleeps = await this.cache.getSleeps(startIso, endIso);
    return sleeps
      .filter((s) => includeNaps || !s.nap)
      .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())
      .map((s) => this.shapeSleep(s));
  }

  // ─── 9.4 sleep stats ───────────────────────────────────────────────────────

  async getSleepStats(days = 7): Promise<SleepStats> {
    const startIso = isoDaysAgo(days);
    const endIso = isoNow();
    const sleeps = (await this.cache.getSleeps(startIso, endIso)).filter(
      (s) => !s.nap && s.score_state === 'SCORED' && s.score,
    );

    const count = sleeps.length;
    const base: SleepStats = {
      rangeStart: toLocalDate(startIso, this.tz),
      rangeEnd: toLocalDate(endIso, this.tz),
      count,
      avg: {
        totalSleepMin: 0,
        remMin: 0,
        deepMin: 0,
        lightMin: 0,
        awakeMin: 0,
        efficiency: 0,
        performance: 0,
        respiratoryRate: 0,
      },
    };
    if (count === 0) return base;

    const sum = sleeps.reduce(
      (acc, s) => {
        const st = s.score!.stage_summary;
        const asleep =
          st.total_light_sleep_time_milli +
          st.total_slow_wave_sleep_time_milli +
          st.total_rem_sleep_time_milli;
        acc.total += msToMin(asleep);
        acc.rem += msToMin(st.total_rem_sleep_time_milli);
        acc.deep += msToMin(st.total_slow_wave_sleep_time_milli);
        acc.light += msToMin(st.total_light_sleep_time_milli);
        acc.awake += msToMin(st.total_awake_time_milli);
        acc.eff += s.score!.sleep_efficiency_percentage ?? 0;
        acc.perf += s.score!.sleep_performance_percentage ?? 0;
        acc.rr += s.score!.respiratory_rate ?? 0;
        return acc;
      },
      { total: 0, rem: 0, deep: 0, light: 0, awake: 0, eff: 0, perf: 0, rr: 0 },
    );

    const round1 = (n: number) => Math.round(n * 10) / 10;
    base.avg = {
      totalSleepMin: Math.round(sum.total / count),
      remMin: Math.round(sum.rem / count),
      deepMin: Math.round(sum.deep / count),
      lightMin: Math.round(sum.light / count),
      awakeMin: Math.round(sum.awake / count),
      efficiency: round1(sum.eff / count),
      performance: round1(sum.perf / count),
      respiratoryRate: round1(sum.rr / count),
    };
    return base;
  }

  // ─── 9.5 recovery today ────────────────────────────────────────────────────

  async getRecoveryToday(): Promise<ShapedRecovery | { available: false; reason: string }> {
    const recoveries = await this.cache.getRecoveries(isoDaysAgo(2), isoNow());
    const sorted = recoveries.sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );
    const latest = sorted.find((r) => r.score_state === 'SCORED' && r.score);
    if (!latest) {
      return {
        available: false,
        reason:
          'No scored recovery yet. Recovery is only available after your sleep cycle closes and you wake up.',
      };
    }
    return this.shapeRecovery(latest);
  }

  // ─── 9.6 recovery trends ───────────────────────────────────────────────────

  async getRecoveryTrends(days = 14): Promise<RecoveryTrends> {
    const startIso = isoDaysAgo(days);
    const recoveries = (await this.cache.getRecoveries(startIso, isoNow()))
      .filter((r) => r.score_state === 'SCORED' && r.score)
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

    const records = recoveries.map((r) => this.shapeRecovery(r));
    const trend = {
      avgScore: avg(records.map((r) => r.score)),
      hrvDelta7d: delta7d(records.map((r) => ({ t: r.dateOfSleep, v: r.hrvMs }))),
      rhrDelta7d: delta7d(records.map((r) => ({ t: r.dateOfSleep, v: r.rhrBpm }))),
    };
    return { count: records.length, records, trend };
  }

  // ─── 9.7 strain today ──────────────────────────────────────────────────────

  async getStrainToday(): Promise<ShapedStrain | { available: false; reason: string }> {
    const cycles = await this.cache.getCycles(isoDaysAgo(2), isoNow());
    const current = cycles.sort(
      (a, b) => new Date(b.start).getTime() - new Date(a.start).getTime(),
    )[0];
    if (!current || !current.score) {
      return { available: false, reason: 'No current cycle strain data available yet.' };
    }
    return this.shapeStrain(current);
  }

  // ─── 9.8 today summary ─────────────────────────────────────────────────────

  async getTodaySummary(): Promise<{
    sleep: ShapedSleep | { available: false; reason: string };
    recovery: ShapedRecovery | { available: false; reason: string };
    strain: ShapedStrain | { available: false; reason: string };
    generatedAt: string;
  }> {
    const [sleep, recovery, strain] = await Promise.all([
      this.getSleepLastNight(),
      this.getRecoveryToday(),
      this.getStrainToday(),
    ]);
    return { sleep, recovery, strain, generatedAt: isoNow() };
  }

  // ─── 9.9 workouts range ────────────────────────────────────────────────────

  async getWorkoutsRange(start: string, end: string): Promise<ShapedWorkout[]> {
    const startIso = normalizeDate(start, false);
    const endIso = normalizeDate(end, true);
    const workouts = await this.cache.getWorkouts(startIso, endIso);
    return workouts
      .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())
      .map((w) => this.shapeWorkout(w));
  }

  // ─── 9.10 sync ─────────────────────────────────────────────────────────────

  async syncData(days = 7): Promise<{
    syncedAt: string;
    recordsUpdated: { sleeps: number; recoveries: number; cycles: number; workouts: number };
  }> {
    const startIso = isoDaysAgo(days);
    const endIso = isoNow();
    const recordsUpdated = await this.cache.sync(startIso, endIso);
    return { syncedAt: isoNow(), recordsUpdated };
  }

  // ─── shapers ───────────────────────────────────────────────────────────────

  private shapeSleep(s: Sleep): ShapedSleep {
    const score = s.score;
    if (s.score_state !== 'SCORED' || !score) {
      return {
        id: s.id,
        nap: s.nap,
        scoreState: s.score_state,
        start: toLocal(s.start, this.tz),
        end: toLocal(s.end, this.tz),
        note:
          s.score_state === 'PENDING_SCORE'
            ? 'Sleep is still being scored by WHOOP; stage data not available yet.'
            : 'Sleep was unscorable (insufficient data).',
      };
    }
    const st = score.stage_summary;
    const remMin = msToMin(st.total_rem_sleep_time_milli);
    const deepMin = msToMin(st.total_slow_wave_sleep_time_milli);
    const lightMin = msToMin(st.total_light_sleep_time_milli);
    const awakeMin = msToMin(st.total_awake_time_milli);
    return {
      id: s.id,
      nap: s.nap,
      scoreState: s.score_state,
      date: toLocalDate(s.end, this.tz),
      start: toLocal(s.start, this.tz),
      end: toLocal(s.end, this.tz),
      timeInBedMin: msToMin(st.total_in_bed_time_milli),
      totalSleepMin: remMin + deepMin + lightMin,
      stages: {
        remMin,
        deepMin, // WHOOP "slow wave sleep" == Apple Health "Deep"
        lightMin, // WHOOP "light" == Apple Health "Core"
        awakeMin,
      },
      sleepCycleCount: st.sleep_cycle_count,
      disturbanceCount: st.disturbance_count,
      respiratoryRate: round1(score.respiratory_rate),
      sleepPerformancePercentage: score.sleep_performance_percentage,
      sleepConsistencyPercentage: score.sleep_consistency_percentage,
      sleepEfficiencyPercentage: score.sleep_efficiency_percentage,
    };
  }

  private shapeRecovery(r: Recovery): ShapedRecovery {
    const sc = r.score!;
    return {
      score: sc.recovery_score,
      hrvMs: round1(sc.hrv_rmssd_milli),
      rhrBpm: round1(sc.resting_heart_rate),
      spo2: sc.spo2_percentage ?? null,
      skinTempCelsius: sc.skin_temp_celsius ?? null,
      calibrating: sc.user_calibrating,
      dateOfSleep: toLocalDate(r.created_at, this.tz),
    };
  }

  private shapeStrain(c: Cycle): ShapedStrain {
    const sc = c.score!;
    return {
      strain: round1(sc.strain),
      kilojoules: Math.round(sc.kilojoule),
      averageHeartRate: sc.average_heart_rate,
      maxHeartRate: sc.max_heart_rate,
      isComplete: c.end !== null && c.score_state === 'SCORED',
      date: toLocalDate(c.start, this.tz),
    };
  }

  private shapeWorkout(w: Workout): ShapedWorkout {
    const sc = w.score;
    const zones = sc?.zone_durations ?? sc?.zone_duration;
    return {
      id: w.id,
      sport: w.sport_name ?? (w.sport_id != null ? `sport_${w.sport_id}` : 'unknown'),
      scoreState: w.score_state,
      date: toLocalDate(w.start, this.tz),
      start: toLocal(w.start, this.tz),
      end: toLocal(w.end, this.tz),
      strain: sc ? round1(sc.strain) : null,
      averageHeartRate: sc?.average_heart_rate ?? null,
      maxHeartRate: sc?.max_heart_rate ?? null,
      kilojoules: sc ? Math.round(sc.kilojoule) : null,
      distanceMeters: sc?.distance_meter ?? null,
      heartRateZonesMin: zones
        ? {
            zone0: msToMin(zones.zone_zero_milli),
            zone1: msToMin(zones.zone_one_milli),
            zone2: msToMin(zones.zone_two_milli),
            zone3: msToMin(zones.zone_three_milli),
            zone4: msToMin(zones.zone_four_milli),
            zone5: msToMin(zones.zone_five_milli),
          }
        : null,
    };
  }
}

// ─── output types ────────────────────────────────────────────────────────────

export interface ShapedSleep {
  id: string;
  nap: boolean;
  scoreState: string;
  date?: string | null;
  start: string | null;
  end: string | null;
  timeInBedMin?: number;
  totalSleepMin?: number;
  stages?: { remMin: number; deepMin: number; lightMin: number; awakeMin: number };
  sleepCycleCount?: number;
  disturbanceCount?: number;
  respiratoryRate?: number;
  sleepPerformancePercentage?: number | null;
  sleepConsistencyPercentage?: number | null;
  sleepEfficiencyPercentage?: number | null;
  note?: string;
}

export interface SleepStats {
  rangeStart: string | null;
  rangeEnd: string | null;
  count: number;
  avg: {
    totalSleepMin: number;
    remMin: number;
    deepMin: number;
    lightMin: number;
    awakeMin: number;
    efficiency: number;
    performance: number;
    respiratoryRate: number;
  };
}

export interface ShapedRecovery {
  score: number;
  hrvMs: number;
  rhrBpm: number;
  spo2: number | null;
  skinTempCelsius: number | null;
  calibrating: boolean;
  dateOfSleep: string | null;
}

export interface RecoveryTrends {
  count: number;
  records: ShapedRecovery[];
  trend: { avgScore: number; hrvDelta7d: number; rhrDelta7d: number };
}

export interface ShapedStrain {
  strain: number;
  kilojoules: number;
  averageHeartRate: number;
  maxHeartRate: number;
  isComplete: boolean;
  date: string | null;
}

export interface ShapedWorkout {
  id: string;
  sport: string;
  scoreState: string;
  date: string | null;
  start: string | null;
  end: string | null;
  strain: number | null;
  averageHeartRate: number | null;
  maxHeartRate: number | null;
  kilojoules: number | null;
  distanceMeters: number | null;
  heartRateZonesMin: {
    zone0: number;
    zone1: number;
    zone2: number;
    zone3: number;
    zone4: number;
    zone5: number;
  } | null;
}

// ─── small stats helpers ───────────────────────────────────────────────────────

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return round1(nums.reduce((a, b) => a + b, 0) / nums.length);
}

/**
 * Difference between the average of the most recent 7 records and the average of
 * the preceding 7. Positive = trending up.
 */
function delta7d(series: { t: string | null; v: number }[]): number {
  if (series.length < 2) return 0;
  const recent = series.slice(-7).map((s) => s.v);
  const prior = series.slice(-14, -7).map((s) => s.v);
  if (prior.length === 0) return 0;
  return round1(avg(recent) - avg(prior));
}
