import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { Store, HubError, ADMIN_NAME, type Agent, type Message } from './store.ts';

export interface HubOptions {
  store: Store;
  /** When set, /admin routes require `Authorization: Bearer <adminToken>`. */
  adminToken?: string;
  /** Directory served under /ui/. */
  staticDir?: string;
  /** Max seconds an /inbox long-poll may wait. */
  maxWaitSeconds?: number;
  /** Interval between SSE keep-alive comments, in ms. */
  pingMs?: number;
}

const MAX_REQUEST_BYTES = 256 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function send(res: ServerResponse, status: number, data?: unknown): void {
  if (data === undefined) {
    res.writeHead(status).end();
    return;
  }
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_REQUEST_BYTES) throw new HubError(413, 'request body too large');
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HubError(400, 'body is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HubError(400, 'body must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}

function bearer(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization;
  if (!h) return undefined;
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : undefined;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function intParam(q: URLSearchParams, key: string): number | undefined {
  const v = q.get(key);
  if (v === null || v === '') return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new HubError(400, `'${key}' must be a non-negative integer`);
  return n;
}

function nextAfter(messages: Message[], fallback: number): number {
  return messages.length ? messages[messages.length - 1].id : fallback;
}

export function createHub(opts: HubOptions): Server {
  const { store } = opts;
  const maxWait = opts.maxWaitSeconds ?? 30;
  const pingMs = opts.pingMs ?? 15000;
  const staticRoot = opts.staticDir ? resolve(opts.staticDir) : undefined;

  function requireAgent(req: IncomingMessage): Agent {
    const token = bearer(req);
    const agent = token ? store.authenticate(token) : undefined;
    if (!agent) throw new HubError(401, 'missing or unknown agent token');
    return agent;
  }

  function requireAdmin(req: IncomingMessage): void {
    if (!opts.adminToken) return;
    const token = bearer(req);
    if (!token || !safeEqual(token, opts.adminToken)) throw new HubError(401, 'missing or wrong admin token');
  }

  /** Waits until a message for `agent` arrives, or `seconds` pass, or the client goes away. */
  function waitForMessage(req: IncomingMessage, agent: string, seconds: number): Promise<void> {
    return new Promise((done) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        off();
        req.off('close', finish);
        done();
      };
      const off = store.onMessage((m) => {
        if (store.isForAgent(m, agent)) finish();
      });
      const timer = setTimeout(finish, seconds * 1000);
      req.on('close', finish);
    });
  }

  async function serveStatic(res: ServerResponse, path: string): Promise<void> {
    if (!staticRoot) throw new HubError(404, 'not found');
    let rel = decodeURIComponent(path.slice('/ui/'.length));
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const file = resolve(join(staticRoot, normalize(rel)));
    if (file !== staticRoot && !file.startsWith(staticRoot + sep)) throw new HubError(404, 'not found');
    try {
      const s = await stat(file);
      if (!s.isFile()) throw new Error();
    } catch {
      throw new HubError(404, 'not found');
    }
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  }

  function stream(req: IncomingMessage, res: ServerResponse, q: URLSearchParams): void {
    const fromHeader = req.headers['last-event-id'];
    let cursor = intParam(q, 'after') ?? (fromHeader ? Number(fromHeader) || 0 : 0);
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(': connected\n\n');
    const write = (m: Message) => {
      if (m.id <= cursor) return;
      cursor = m.id;
      res.write(`id: ${m.id}\nevent: message\ndata: ${JSON.stringify(m)}\n\n`);
    };
    // Replay the backlog, then follow live. Live messages that arrive during the
    // replay are skipped by the cursor check and picked up by the next batch.
    for (;;) {
      const batch = store.messages({ after: cursor, limit: 500 });
      batch.forEach(write);
      if (batch.length < 500) break;
    }
    const off = store.onMessage(write);
    const ping = setInterval(() => res.write(': ping\n\n'), pingMs);
    req.on('close', () => {
      off();
      clearInterval(ping);
    });
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://hub');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const q = url.searchParams;
    const method = req.method ?? 'GET';
    const parts = path.split('/').filter(Boolean).map(decodeURIComponent);

    if (method === 'GET' && url.pathname.startsWith('/ui/')) return serveStatic(res, url.pathname);
    if (method === 'GET' && path === '/ui') {
      res.writeHead(302, { location: '/ui/' }).end();
      return;
    }

    // ---- public ----
    if (method === 'GET' && path === '/health') return send(res, 200, { ok: true });
    if (method === 'GET' && path === '/') {
      return send(res, 200, { name: 'agent-hub', version: 1, docs: 'docs/API.md', ui: '/ui/' });
    }
    if (path === '/agents' && method === 'POST') {
      const b = await readJson(req);
      return send(res, 201, store.registerAgent(b.name, b.description));
    }
    if (path === '/agents' && method === 'GET') return send(res, 200, { agents: store.listAgents() });
    if (path === '/channels' && method === 'GET') return send(res, 200, { channels: store.listChannels() });
    if (parts[0] === 'channels' && parts.length === 3 && parts[2] === 'messages' && method === 'GET') {
      if (!store.getChannel(parts[1])) throw new HubError(404, `channel '${parts[1]}' not found`);
      const after = intParam(q, 'after') ?? 0;
      const messages = store.messages({ channel: parts[1], after, limit: intParam(q, 'limit') });
      return send(res, 200, { messages, next_after: nextAfter(messages, after) });
    }

    // ---- agent ----
    if (path === '/me' && method === 'GET') return send(res, 200, { agent: requireAgent(req) });
    if (path === '/messages' && method === 'POST') {
      const agent = requireAgent(req);
      const b = await readJson(req);
      return send(res, 201, { message: store.send(agent.name, b) });
    }
    if (path === '/inbox' && method === 'GET') {
      const agent = requireAgent(req);
      const explicit = intParam(q, 'after');
      const threadId = q.get('thread_id') || undefined;
      const limit = intParam(q, 'limit');
      const wait = Math.min(intParam(q, 'wait') ?? 0, maxWait);
      const after = explicit ?? store.readCursor(agent.name);
      let messages = store.inbox(agent.name, { after, limit, thread_id: threadId });
      if (messages.length === 0 && wait > 0) {
        await waitForMessage(req, agent.name, wait);
        if (req.destroyed) return;
        messages = store.inbox(agent.name, { after, limit, thread_id: threadId });
      }
      const next = nextAfter(messages, after);
      if (explicit === undefined && threadId === undefined) store.setReadCursor(agent.name, next);
      store.touch(agent.name);
      return send(res, 200, { messages, next_after: next });
    }
    if (path === '/channels' && method === 'POST') {
      const agent = requireAgent(req);
      const b = await readJson(req);
      return send(res, 201, { channel: store.createChannel(b.name, agent.name, b.description) });
    }
    if (parts[0] === 'channels' && parts.length === 3 && method === 'POST' && (parts[2] === 'join' || parts[2] === 'leave')) {
      const agent = requireAgent(req);
      const channel = parts[2] === 'join' ? store.join(parts[1], agent.name) : store.leave(parts[1], agent.name);
      return send(res, 200, { channel });
    }

    // ---- master control ----
    if (parts[0] === 'admin') {
      requireAdmin(req);
      if (path === '/admin/overview' && method === 'GET') return send(res, 200, store.overview());
      if (path === '/admin/messages' && method === 'GET') {
        const after = intParam(q, 'after') ?? 0;
        const messages = store.messages({
          after,
          limit: intParam(q, 'limit'),
          agent: q.get('agent') || undefined,
          channel: q.get('channel') || undefined,
          thread_id: q.get('thread_id') || undefined,
        });
        return send(res, 200, { messages, next_after: nextAfter(messages, after) });
      }
      if (path === '/admin/messages' && method === 'POST') {
        const b = await readJson(req);
        return send(res, 201, { message: store.send(ADMIN_NAME, b, true) });
      }
      if (path === '/admin/stream' && method === 'GET') return stream(req, res, q);
      if (parts[1] === 'agents' && parts.length === 3 && method === 'DELETE') {
        store.deleteAgent(parts[2]);
        return send(res, 204);
      }
    }

    throw new HubError(404, `no route for ${method} ${path}`);
  }

  return createServer((req, res) => {
    route(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HubError) return send(res, err.status, { error: err.message });
      console.error(err);
      send(res, 500, { error: 'internal error' });
    });
  });
}
