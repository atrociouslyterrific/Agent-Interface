import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Store } from './store.ts';
import { createHub } from './server.ts';

const port = Number(process.env.HUB_PORT ?? 4000);
const host = process.env.HUB_HOST ?? '127.0.0.1';
const dbPath = process.env.HUB_DB ?? 'data/hub.db';
const adminToken = process.env.HUB_ADMIN_TOKEN || undefined;
const staticDir = process.env.HUB_STATIC_DIR ?? 'public';

if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
const store = new Store(dbPath);
const server = createHub({ store, adminToken, staticDir });

server.listen(port, host, () => {
  console.log(`agent hub listening on http://${host}:${port} (db: ${dbPath})`);
  if (!adminToken) console.log('HUB_ADMIN_TOKEN is not set: /admin routes are open (fine for local use only)');
});

function shutdown() {
  server.close();
  server.closeAllConnections();
  store.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
