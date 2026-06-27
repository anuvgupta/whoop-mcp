import type { Cycle, Recovery, Sleep, Workout } from '../../../src/whoop/types.js';

/** A fully scored main sleep. Stage values chosen for easy ms→min checks. */
export const scoredSleep: Sleep = {
  id: '11111111-1111-1111-1111-111111111111',
  user_id: 12345,
  created_at: '2026-06-26T13:00:00.000Z',
  updated_at: '2026-06-26T13:05:00.000Z',
  start: '2026-06-26T04:00:00.000Z', // 12:00 AM EDT
  end: '2026-06-26T12:00:00.000Z', // 08:00 AM EDT
  timezone_offset: '-04:00',
  nap: false,
  score_state: 'SCORED',
  score: {
    stage_summary: {
      total_in_bed_time_milli: 28_800_000, // 480 min
      total_awake_time_milli: 1_800_000, // 30 min
      total_no_data_time_milli: 0,
      total_light_sleep_time_milli: 14_400_000, // 240 min
      total_slow_wave_sleep_time_milli: 7_200_000, // 120 min (deep)
      total_rem_sleep_time_milli: 5_400_000, // 90 min
      sleep_cycle_count: 5,
      disturbance_count: 8,
    },
    sleep_needed: {
      baseline_milli: 27_000_000,
      need_from_sleep_debt_milli: 1_800_000,
      need_from_recent_strain_milli: 900_000,
      need_from_recent_nap_milli: 0,
    },
    respiratory_rate: 15.2,
    sleep_performance_percentage: 92,
    sleep_efficiency_percentage: 94,
    sleep_consistency_percentage: 80,
  },
};

/** A nap. */
export const napSleep: Sleep = {
  ...scoredSleep,
  id: '22222222-2222-2222-2222-222222222222',
  start: '2026-06-26T18:00:00.000Z',
  end: '2026-06-26T18:45:00.000Z',
  nap: true,
};

/** A second main sleep on the previous night for stats/range tests. */
export const scoredSleepPrev: Sleep = {
  ...scoredSleep,
  id: '33333333-3333-3333-3333-333333333333',
  created_at: '2026-06-25T13:00:00.000Z',
  updated_at: '2026-06-25T13:05:00.000Z',
  start: '2026-06-25T04:00:00.000Z',
  end: '2026-06-25T12:00:00.000Z',
  score: {
    ...scoredSleep.score!,
    stage_summary: {
      ...scoredSleep.score!.stage_summary,
      total_light_sleep_time_milli: 18_000_000, // 300 min
      total_slow_wave_sleep_time_milli: 3_600_000, // 60 min
      total_rem_sleep_time_milli: 3_600_000, // 60 min
      total_awake_time_milli: 600_000, // 10 min
    },
    sleep_performance_percentage: 80,
    sleep_efficiency_percentage: 88,
    respiratory_rate: 14.8,
  },
};

export const pendingSleep: Sleep = {
  ...scoredSleep,
  id: '44444444-4444-4444-4444-444444444444',
  score_state: 'PENDING_SCORE',
  score: null,
};

export const scoredRecovery: Recovery = {
  cycle_id: 9001,
  sleep_id: scoredSleep.id,
  user_id: 12345,
  created_at: '2026-06-26T12:01:00.000Z',
  updated_at: '2026-06-26T12:02:00.000Z',
  score_state: 'SCORED',
  score: {
    user_calibrating: false,
    recovery_score: 66,
    resting_heart_rate: 52,
    hrv_rmssd_milli: 78.5,
    spo2_percentage: 96.5,
    skin_temp_celsius: 33.2,
  },
};

export const scoredCycle: Cycle = {
  id: 9001,
  user_id: 12345,
  created_at: '2026-06-26T12:00:00.000Z',
  updated_at: '2026-06-26T20:00:00.000Z',
  start: '2026-06-26T12:00:00.000Z',
  end: null, // in progress
  timezone_offset: '-04:00',
  score_state: 'SCORED',
  score: {
    strain: 12.4,
    kilojoule: 8200.7,
    average_heart_rate: 74,
    max_heart_rate: 165,
  },
};

export const scoredWorkout: Workout = {
  id: '55555555-5555-5555-5555-555555555555',
  user_id: 12345,
  created_at: '2026-06-26T17:00:00.000Z',
  updated_at: '2026-06-26T18:00:00.000Z',
  start: '2026-06-26T17:00:00.000Z',
  end: '2026-06-26T18:00:00.000Z',
  timezone_offset: '-04:00',
  sport_name: 'running',
  sport_id: 0,
  score_state: 'SCORED',
  score: {
    strain: 9.8,
    average_heart_rate: 140,
    max_heart_rate: 175,
    kilojoule: 2500.4,
    percent_recorded: 100,
    distance_meter: 8046.7,
    altitude_gain_meter: 50,
    altitude_change_meter: 10,
    zone_durations: {
      zone_zero_milli: 0,
      zone_one_milli: 600_000, // 10 min
      zone_two_milli: 1_200_000, // 20 min
      zone_three_milli: 1_200_000, // 20 min
      zone_four_milli: 600_000, // 10 min
      zone_five_milli: 0,
    },
  },
};
