# whoop-mcp

A self-hosted, single-user remote **Model Context Protocol (MCP)** server that exposes your [WHOOP](https://www.whoop.com/) fitness data — detailed sleep stages, recovery, strain, and workouts — to Claude as a custom connector. WHOOP only syncs *Time in Bed* and *Time Asleep* to Apple Health, but the WHOOP Developer API exposes the full REM/Deep/Light/Awake breakdown for free. This server bridges that gap so you can ask Claude "how did I sleep last night?" and get the real stage data.

It authenticates to the WHOOP API v2 over OAuth 2.0 (with `offline` scope), correctly handles WHOOP's **rotating refresh tokens** via an atomic, locked refresh path, caches data in SQLite, and is deployable to Railway with a single Git push.

## Architecture

```
                     OAuth Flow A (WHOOP) — runs once during setup
   [You] ───────────────────────────────────────────────► [WHOOP]
                              │ authorization code
                              ▼
                   whoop-mcp stores tokens (SQLite, /data)
                   auto-refreshes every ~50 min (locked)
                              │
   [Claude web/desktop/iOS/Android]                        [WHOOP API v2]
            │                                                     ▲
            │ MCP tools/call (Streamable HTTP, POST /mcp)         │ Bearer token
            ▼                                                     │
        whoop-mcp ──── read-through SQLite cache ─────────────────┘
            │
            ▼
   shaped JSON (minutes, local TZ) returned to Claude
```

* **Flow A (WHOOP):** run once via `/oauth/start`. Refreshes are automatic thereafter.
* **Flow B (Claude → server):** in the default *Option A* (authless + URL obscurity) deployment, Claude connects directly to `/mcp` with no extra auth. The security trade-off is documented below.

## Quickstart (deploy in ~6 steps)

1. **Create a WHOOP app** at [developer-dashboard.whoop.com](https://developer-dashboard.whoop.com). Note the **Client ID** and **Client Secret**. Add a redirect URL of `https://<your-app>.up.railway.app/oauth/callback` (you'll know the exact host after step 3).
2. **Fork this repo** to your GitHub account.
3. **Create a Railway project** from the fork. Railway builds the `Dockerfile` automatically.
4. **Add a volume** mounted at `/data` so the SQLite database (tokens + cache) survives redeploys.
5. **Set environment variables** from [`.env.example`](./.env.example) — at minimum `WHOOP_CLIENT_ID`, `WHOOP_CLIENT_SECRET`, and `WHOOP_REDIRECT_URI`. Redeploy.
6. **Authenticate + connect:** visit `https://<your-app>.up.railway.app/oauth/start`, approve WHOOP access, then add `https://<your-app>.up.railway.app/mcp` as a custom connector in Claude (`claude.ai → Settings → Connectors → Add custom connector`).

> **Mobile:** Claude for iOS/Android cannot *add* a connector, but they pick up connectors added on `claude.ai` or Claude Desktop automatically. Add it once on web; it appears on mobile.

### Local development

```bash
npm install
cp .env.example .env        # fill in WHOOP_CLIENT_ID / SECRET, set REDIRECT_URI to http://localhost:3000/oauth/callback
npm run bootstrap-auth      # opens the WHOOP OAuth flow locally and stores tokens
npm run dev                 # start the server with hot reload
npm test                    # run the test suite
npx @modelcontextprotocol/inspector   # interactively poke the tools
```

After deploy you can smoke-test with:

```bash
npm run verify-deploy https://<your-app>.up.railway.app
```

## Environment variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `WHOOP_CLIENT_ID` | ✅ | — | WHOOP app client ID |
| `WHOOP_CLIENT_SECRET` | ✅ | — | WHOOP app client secret |
| `WHOOP_REDIRECT_URI` | ✅ | — | OAuth callback URL, e.g. `https://<app>/oauth/callback` |
| `PORT` | | `3000` | HTTP port |
| `NODE_ENV` | | `production` | `development` \| `production` \| `test` |
| `LOG_LEVEL` | | `info` | `error` \| `warn` \| `info` \| `debug` |
| `WHOOP_USER_TZ` | | `America/New_York` | IANA timezone used to render times locally |
| `DB_PATH` | | `/data/whoop.db` | SQLite file path (put on a volume) |
| `MCP_OAUTH_ENABLED` | | `false` | Reserved for Option B (MCP-side OAuth) |
| `MCP_OAUTH_USERNAME` | | — | Required if `MCP_OAUTH_ENABLED=true` |
| `MCP_OAUTH_PASSWORD_HASH` | | — | bcrypt hash; required if `MCP_OAUTH_ENABLED=true` |
| `WHOOP_WEBHOOK_SECRET` | | — | HMAC secret for verifying WHOOP webhooks |
| `TOKEN_ENCRYPTION_KEY` | | — | 32-byte base64 key to encrypt tokens at rest (AES-256-GCM) |

Config is validated with Zod at startup — the process exits loudly if anything required is missing or malformed.

## Tools

| Tool | Description |
|---|---|
| `whoop_auth_status` | Check whether the server is authenticated; returns the auth URL if not |
| `get_sleep_last_night` | Most recent main sleep with full stage breakdown (REM/Deep/Light/Awake in minutes) |
| `get_sleep_range` | Sleep records between two dates (optionally including naps) |
| `get_sleep_stats` | Averages over N days: total sleep, REM, deep, light, awake, efficiency, performance, respiratory rate |
| `get_recovery_today` | Today's recovery (HRV, RHR, SpO2, skin temp) — morning-only |
| `get_recovery_trends` | Recovery / HRV / RHR over N days with 7-day deltas |
| `get_strain_today` | Current-day strain (with `isComplete` flag) |
| `get_today_summary` | Morning briefing: last night's sleep + today's recovery + current strain |
| `get_workouts_range` | Workouts in a date range with strain, HR zones, distance, kilojoules |
| `sync_data` | Force-refresh the local cache from WHOOP for the last N days |

Two prompts are also exposed: `morning_briefing` and `weekly_sleep_review`.

All durations are returned in **minutes** and all times in your local timezone. Note: WHOOP's *Slow Wave Sleep* = Apple Health's *Deep*; WHOOP's *Light* = Apple Health's *Core*.

## How token refresh works (and why it's careful)

WHOOP **rotates the refresh token on every refresh** — the old one is invalidated immediately. If two requests refresh at once, the second gets a 401 and is left holding a dead token. To prevent this, the entire *read → decide → refresh → persist* sequence runs inside a single async mutex ([`src/whoop/tokens.ts`](./src/whoop/tokens.ts)), and a background job refreshes pre-emptively every ~50 minutes so user-facing calls never block. The concurrent-refresh behavior is covered by a dedicated unit test (10 parallel callers → exactly one HTTP refresh).

## Troubleshooting

**Auth fails / tools say "not authenticated".**
Visit `/oauth/start` again. Call the `whoop_auth_status` tool — it returns the exact auth URL. Make sure the **redirect URL registered in the WHOOP dashboard exactly matches** `WHOOP_REDIRECT_URI` (including `https://` and `/oauth/callback`).

**"Re-authentication required" appears after weeks of working.**
WHOOP refresh tokens die if unused for an extended period. The server clears the dead token on a 4xx refresh and surfaces a clear re-auth error — just re-run `/oauth/start`.

**Recovery returns `available: false` in the morning.**
Recovery only exists after your sleep cycle closes and you wake up. This is expected before then.

**Data looks stale.**
Call the `sync_data` tool (or wait for the cache TTL: 1h for recent data, 24h for older). Caches live in SQLite under `DB_PATH`.

**Fully reset.**
Stop the server and delete the SQLite file at `DB_PATH` (e.g. the `/data` volume), then redeploy and re-run `/oauth/start`. This wipes tokens and all cached data.

## Security caveats

The default deployment is **Option A: authless with URL obscurity**. The `/mcp` endpoint has no authentication — anyone who learns your Railway URL gets full read access to your WHOOP data. Mitigations:

* Keep the URL secret; Railway hostnames are random but not unguessable.
* Set `TOKEN_ENCRYPTION_KEY` so WHOOP tokens are encrypted at rest in SQLite.
* Keep the `/data` volume private.
* The server never logs secrets (tokens, codes, state, client secret are redacted).

For a production-grade deployment, implement **Option B** (full OAuth 2.1 + PKCE on the MCP side); the config hooks (`MCP_OAUTH_*`) are reserved for it.

## Roadmap

- [ ] **Protect the current app with auth.** Today the `/mcp` endpoint is authless (Option A — URL obscurity only); anyone who learns the URL can read the data. Add an authentication layer on `/mcp` so only authorized clients can call the tools. The `MCP_OAUTH_*` config flags are reserved for this but not yet implemented. This still serves a single shared WHOOP account — it just controls *who may read it*.
- [ ] **Let other people use it with their own WHOOP account.** Make the server multi-tenant: each user runs their own WHOOP sign-in (Flow A) and sees only their own data. This is a larger change — the single-row `whoop_tokens` table becomes per-user, MCP sessions map to users, and all caches are keyed by user.

## Development

* `npm run build` — compile TypeScript to `dist/`
* `npm test` / `npm run test:coverage` — Vitest unit tests (+ gated live integration tests)
* `npm run typecheck` — type-check without emitting
* Live integration tests run only with `WHOOP_INTEGRATION_TEST=true` and stored tokens.

## License

MIT — see [LICENSE](./LICENSE).
