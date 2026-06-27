/**
 * Structured JSON logger with secret redaction. Intentionally tiny — no heavy
 * logging framework. Emits one JSON object per line to stdout/stderr.
 *
 * SECURITY: never log raw tokens, secrets, OAuth codes, or state. The
 * `redact()` pass scrubs known-sensitive keys defensively even if a caller
 * passes a context object that happens to contain them.
 */

type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const LEVELS: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };

const SENSITIVE_KEYS = new Set([
  'access_token',
  'accesstoken',
  'refresh_token',
  'refreshtoken',
  'client_secret',
  'clientsecret',
  'code',
  'state',
  'authorization',
  'password',
  'token_encryption_key',
  'tokenencryptionkey',
  'webhook_secret',
  'password_hash',
]);

function redact(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else if (v instanceof Error) {
        out[k] = { name: v.name, message: v.message, stack: v.stack };
      } else {
        out[k] = redact(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

class Logger {
  private threshold: number;

  constructor(level: LogLevel = 'info') {
    this.threshold = LEVELS[level] ?? LEVELS.info;
  }

  setLevel(level: LogLevel): void {
    this.threshold = LEVELS[level] ?? LEVELS.info;
  }

  private emit(level: LogLevel, message: string, context?: Record<string, unknown>): void {
    if (LEVELS[level] > this.threshold) return;
    const entry = {
      ts: new Date().toISOString(),
      level,
      msg: message,
      ...(context ? (redact(context) as Record<string, unknown>) : {}),
    };
    const line = JSON.stringify(entry);
    if (level === 'error' || level === 'warn') {
      process.stderr.write(line + '\n');
    } else {
      process.stdout.write(line + '\n');
    }
  }

  error(message: string, context?: Record<string, unknown>): void {
    this.emit('error', message, context);
  }
  warn(message: string, context?: Record<string, unknown>): void {
    this.emit('warn', message, context);
  }
  info(message: string, context?: Record<string, unknown>): void {
    this.emit('info', message, context);
  }
  debug(message: string, context?: Record<string, unknown>): void {
    this.emit('debug', message, context);
  }
}

export const logger = new Logger((process.env.LOG_LEVEL as LogLevel) || 'info');
export { Logger, redact };
export type { LogLevel };
