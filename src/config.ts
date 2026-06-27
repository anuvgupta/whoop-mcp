import 'dotenv/config';
import { z } from 'zod';
import { ConfigError } from './lib/errors.js';

/**
 * Environment variable parsing + validation. Fails fast and loudly at startup
 * if anything required is missing or malformed.
 */

const boolish = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const ConfigSchema = z.object({
  // WHOOP credentials
  WHOOP_CLIENT_ID: z.string().min(1, 'WHOOP_CLIENT_ID is required'),
  WHOOP_CLIENT_SECRET: z.string().min(1, 'WHOOP_CLIENT_SECRET is required'),
  WHOOP_REDIRECT_URI: z.string().url('WHOOP_REDIRECT_URI must be a valid URL'),

  // Server
  PORT: z
    .string()
    .optional()
    .transform((v) => (v ? parseInt(v, 10) : 3000))
    .pipe(z.number().int().positive()),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('production'),
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'debug']).default('info'),

  // User context
  WHOOP_USER_TZ: z.string().default('America/New_York'),

  // Storage
  DB_PATH: z.string().default('/data/whoop.db'),

  // Optional MCP-side OAuth (Option B)
  MCP_OAUTH_ENABLED: boolish,
  MCP_OAUTH_USERNAME: z.string().optional(),
  MCP_OAUTH_PASSWORD_HASH: z.string().optional(),

  // Optional webhook secret
  WHOOP_WEBHOOK_SECRET: z.string().optional(),

  // Optional token-at-rest encryption (32 bytes, base64)
  TOKEN_ENCRYPTION_KEY: z.string().optional(),
});

export type Config = z.infer<typeof ConfigSchema>;

/** All WHOOP scopes we request. `offline` is REQUIRED for refresh tokens. */
export const WHOOP_SCOPES = [
  'read:sleep',
  'read:recovery',
  'read:cycles',
  'read:workout',
  'read:profile',
  'read:body_measurement',
  'offline',
] as const;

export const WHOOP_BASE_URL = 'https://api.prod.whoop.com';
export const WHOOP_AUTH_URL = `${WHOOP_BASE_URL}/oauth/oauth2/auth`;
export const WHOOP_TOKEN_URL = `${WHOOP_BASE_URL}/oauth/oauth2/token`;

let cached: Config | null = null;

/**
 * Parse and validate the environment. Throws ConfigError with an aggregated,
 * human-readable message on failure. Result is memoized.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  if (cached) return cached;

  const parsed = ConfigSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new ConfigError(`Invalid configuration:\n${issues}`);
  }

  const config = parsed.data;

  // Cross-field validation.
  if (config.MCP_OAUTH_ENABLED) {
    if (!config.MCP_OAUTH_USERNAME || !config.MCP_OAUTH_PASSWORD_HASH) {
      throw new ConfigError(
        'MCP_OAUTH_ENABLED is true but MCP_OAUTH_USERNAME / MCP_OAUTH_PASSWORD_HASH are not both set',
      );
    }
  }

  if (config.TOKEN_ENCRYPTION_KEY) {
    const raw = Buffer.from(config.TOKEN_ENCRYPTION_KEY, 'base64');
    if (raw.length !== 32) {
      throw new ConfigError('TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes (base64)');
    }
  }

  cached = config;
  return config;
}

/** Test helper — clears the memoized config so a fresh env can be loaded. */
export function resetConfigCache(): void {
  cached = null;
}
