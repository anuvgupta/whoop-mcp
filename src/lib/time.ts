/**
 * Time helpers. WHOOP v2 returns UTC ISO 8601 timestamps; tool output is
 * translated into the user's configured local timezone (spec §4.10 / §9.11).
 */

const TIME_FMT_CACHE = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string): Intl.DateTimeFormat {
  let f = TIME_FMT_CACHE.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    TIME_FMT_CACHE.set(tz, f);
  }
  return f;
}

/** Format a UTC ISO timestamp as `YYYY-MM-DD HH:mm` in the given timezone. */
export function toLocal(iso: string | null | undefined, tz: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = fmt(tz).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

/** Local calendar date (`YYYY-MM-DD`) for a UTC ISO timestamp in a timezone. */
export function toLocalDate(iso: string | null | undefined, tz: string): string | null {
  const local = toLocal(iso, tz);
  return local ? local.split(' ')[0] : null;
}

/** Milliseconds → whole minutes (rounded). Null-safe. */
export function msToMin(ms: number | null | undefined): number {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return 0;
  return Math.round(ms / 60000);
}

/** ISO 8601 UTC string for `daysAgo` days before now at 00:00:00 boundary use. */
export function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86400_000).toISOString();
}

/** Now as ISO 8601 UTC. */
export function isoNow(): string {
  return new Date().toISOString();
}

/**
 * Normalize a user-supplied date (YYYY-MM-DD or full ISO) into ISO 8601 UTC.
 * Bare dates are interpreted as that calendar day's UTC midnight; `endOfDay`
 * pushes a bare date to 23:59:59.999Z so inclusive ranges work.
 */
export function normalizeDate(input: string, endOfDay = false): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(input);
  if (dateOnly) {
    return endOfDay ? `${input}T23:59:59.999Z` : `${input}T00:00:00.000Z`;
  }
  const d = new Date(input);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date: ${input}`);
  }
  return d.toISOString();
}
