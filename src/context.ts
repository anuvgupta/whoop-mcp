import { Db } from './storage/db.js';
import { Cache } from './storage/cache.js';
import { TokenManager } from './whoop/tokens.js';
import { WhoopOAuth } from './whoop/oauth.js';
import { WhoopClient } from './whoop/client.js';
import { WhoopEndpoints } from './whoop/endpoints.js';
import { WhoopService } from './mcp/service.js';
import type { Config } from './config.js';

/**
 * Wires together every dependency. Built once at startup (and in tests) so the
 * object graph is explicit and easy to substitute for testing.
 */
export interface AppContext {
  config: Config;
  db: Db;
  tokens: TokenManager;
  oauth: WhoopOAuth;
  client: WhoopClient;
  endpoints: WhoopEndpoints;
  cache: Cache;
  service: WhoopService;
}

export function buildContext(config: Config, fetchImpl: typeof fetch = fetch): AppContext {
  const db = new Db(config.DB_PATH, config.TOKEN_ENCRYPTION_KEY);
  const tokens = new TokenManager(db, config, fetchImpl);
  const oauth = new WhoopOAuth(db, config, tokens, fetchImpl);
  const client = new WhoopClient(tokens, undefined, fetchImpl);
  const endpoints = new WhoopEndpoints(client);
  const cache = new Cache(db, endpoints);
  const service = new WhoopService(cache, tokens, config);
  return { config, db, tokens, oauth, client, endpoints, cache, service };
}
