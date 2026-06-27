/**
 * Post-deploy smoke test. Hits /health and issues an MCP tools/list against the
 * deployed server to confirm the connector is reachable and tools are exposed.
 *
 * Usage:
 *   tsx scripts/verify-deploy.ts https://your-app.railway.app
 */

async function main(): Promise<void> {
  const base = process.argv[2]?.replace(/\/$/, '');
  if (!base) {
    // eslint-disable-next-line no-console
    console.error('Usage: tsx scripts/verify-deploy.ts <base-url>');
    process.exit(2);
  }

  // 1. Health.
  const health = await fetch(`${base}/health`);
  if (!health.ok) throw new Error(`/health returned ${health.status}`);
  // eslint-disable-next-line no-console
  console.log('✅ /health OK');

  // 2. MCP tools/list (Streamable HTTP requires JSON + SSE accept headers).
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`/mcp tools/list returned ${res.status}: ${text}`);

  // Streamable HTTP may return SSE framing; extract the JSON payload.
  const jsonLine = text
    .split('\n')
    .map((l) => l.replace(/^data:\s?/, '').trim())
    .find((l) => l.startsWith('{'));
  const parsed = JSON.parse(jsonLine ?? text);
  const tools = parsed?.result?.tools ?? [];
  // eslint-disable-next-line no-console
  console.log(`✅ /mcp tools/list OK — ${tools.length} tools:`);
  for (const t of tools) {
    // eslint-disable-next-line no-console
    console.log(`   - ${t.name}`);
  }
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('❌ verify-deploy failed:', err.message);
  process.exit(1);
});
