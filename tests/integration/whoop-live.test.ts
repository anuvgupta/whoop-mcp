import { describe, it, expect } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { buildContext } from '../../src/context.js';

/**
 * Live integration tests against the real WHOOP API. Skipped unless
 * WHOOP_INTEGRATION_TEST=true and valid credentials + stored tokens exist
 * (run `npm run bootstrap-auth` first).
 */
const ENABLED = process.env.WHOOP_INTEGRATION_TEST === 'true';
const d = ENABLED ? describe : describe.skip;

d('WHOOP live API', () => {
  it('refreshes the token and fetches the user profile', async () => {
    const config = loadConfig();
    const ctx = buildContext(config);
    expect(ctx.tokens.hasTokens()).toBe(true);

    const token = await ctx.tokens.getValidAccessToken();
    expect(typeof token).toBe('string');
    expect(token.length).toBeGreaterThan(10);

    const profile = await ctx.endpoints.getProfile();
    expect(profile.user_id).toBeTypeOf('number');
  }, 30_000);

  it('fetches the last 7 days of sleep with valid structure', async () => {
    const config = loadConfig();
    const ctx = buildContext(config);
    const sleeps = await ctx.service.getSleepRange(
      new Date(Date.now() - 7 * 86400_000).toISOString(),
      new Date().toISOString(),
    );
    expect(Array.isArray(sleeps)).toBe(true);
    for (const s of sleeps) {
      expect(s.id).toBeTypeOf('string');
    }
  }, 30_000);

  it('fetches the most recent recovery', async () => {
    const config = loadConfig();
    const ctx = buildContext(config);
    const recovery = await ctx.service.getRecoveryToday();
    expect(recovery).toBeTruthy();
  }, 30_000);
});
