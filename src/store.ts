import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';

export interface Agent {
  name: string;
  description: string | null;
  created_at: string;
  last_seen: string | null;
}

export interface Channel {
  name: string;
  description: string | null;
  created_at: string;
  members: string[];
}

export interface Message {
  id: number;
  from: string;
  to: string | null;
  channel: string | null;
  thread_id: string | null;
  reply_to: number | null;
  body: string;
  created_at: string;
}

export interface MessageFilter {
  after?: number;
  limit?: number;
  agent?: string;
  channel?: string;
  thread_id?: string;
}

export class HubError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The name used for messages sent from master control. Agents cannot take it. */
export const ADMIN_NAME = 'admin';
/** A built-in channel every agent joins when it registers, used for broadcasts. */
export const ALL_CHANNEL = 'all';

const NAME_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const MAX_BODY_CHARS = 64 * 1024;

function now(): string {
  return new Date().toISOString();
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function checkName(kind: string, name: unknown): string {
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    throw new HubError(400, `${kind} name must be 1-64 letters, digits, '.', '_' or '-'`);
  }
  return name;
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return 100;
  return Math.max(1, Math.min(500, Math.floor(limit)));
}

const MSG_COLUMNS = `id, sender AS "from", recipient AS "to", channel, thread_id, reply_to, body, created_at`;

/** All storage and rules of the hub. HTTP lives in server.ts. */
export class Store {
  db: DatabaseSync;
  private listeners = new Set<(m: Message) => void>();

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS agents (
        name TEXT PRIMARY KEY,
        description TEXT,
        token_hash TEXT NOT NULL UNIQUE,
        read_cursor INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        last_seen TEXT
      );
      CREATE TABLE IF NOT EXISTS channels (
        name TEXT PRIMARY KEY,
        description TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS memberships (
        channel TEXT NOT NULL REFERENCES channels(name) ON DELETE CASCADE,
        agent TEXT NOT NULL REFERENCES agents(name) ON DELETE CASCADE,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (channel, agent)
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sender TEXT NOT NULL,
        recipient TEXT,
        channel TEXT,
        thread_id TEXT,
        reply_to INTEGER,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_recipient ON messages(recipient, id);
      CREATE INDEX IF NOT EXISTS messages_channel ON messages(channel, id);
      CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id, id);
    `);
    this.db
      .prepare('INSERT OR IGNORE INTO channels (name, description, created_at) VALUES (?, ?, ?)')
      .run(ALL_CHANNEL, 'Every agent; used for broadcasts', now());
  }

  close(): void {
    this.db.close();
  }

  /** Called with every new message (used for long-poll and the SSE stream). */
  onMessage(fn: (m: Message) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ---- agents ----

  registerAgent(name: unknown, description?: unknown): { agent: Agent; token: string } {
    const n = checkName('agent', name);
    if (n === ADMIN_NAME) throw new HubError(409, `'${ADMIN_NAME}' is reserved`);
    if (this.getAgent(n)) throw new HubError(409, `agent '${n}' already exists`);
    const token = 'agt_' + randomBytes(24).toString('base64url');
    const desc = typeof description === 'string' ? description : null;
    this.db
      .prepare('INSERT INTO agents (name, description, token_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(n, desc, hashToken(token), now());
    this.join(ALL_CHANNEL, n);
    return { agent: this.getAgent(n)!, token };
  }

  getAgent(name: string): Agent | undefined {
    return this.db
      .prepare('SELECT name, description, created_at, last_seen FROM agents WHERE name = ?')
      .get(name) as Agent | undefined;
  }

  listAgents(): Agent[] {
    return this.db
      .prepare('SELECT name, description, created_at, last_seen FROM agents ORDER BY name')
      .all() as unknown as Agent[];
  }

  /** Returns the agent a token belongs to, and marks it as seen. */
  authenticate(token: string): Agent | undefined {
    const row = this.db
      .prepare('SELECT name FROM agents WHERE token_hash = ?')
      .get(hashToken(token)) as { name: string } | undefined;
    if (!row) return undefined;
    this.touch(row.name);
    return this.getAgent(row.name);
  }

  touch(name: string): void {
    this.db.prepare('UPDATE agents SET last_seen = ? WHERE name = ?').run(now(), name);
  }

  deleteAgent(name: string): void {
    const r = this.db.prepare('DELETE FROM agents WHERE name = ?').run(name);
    if (r.changes === 0) throw new HubError(404, `agent '${name}' not found`);
  }

  // ---- channels ----

  createChannel(name: unknown, creator: string, description?: unknown): Channel {
    const n = checkName('channel', name);
    if (this.getChannel(n)) throw new HubError(409, `channel '${n}' already exists`);
    const desc = typeof description === 'string' ? description : null;
    this.db.prepare('INSERT INTO channels (name, description, created_at) VALUES (?, ?, ?)').run(n, desc, now());
    return this.join(n, creator);
  }

  getChannel(name: string): Channel | undefined {
    const row = this.db
      .prepare('SELECT name, description, created_at FROM channels WHERE name = ?')
      .get(name) as Omit<Channel, 'members'> | undefined;
    if (!row) return undefined;
    return { ...row, members: this.members(name) };
  }

  listChannels(): Channel[] {
    const rows = this.db
      .prepare('SELECT name, description, created_at FROM channels ORDER BY name')
      .all() as unknown as Omit<Channel, 'members'>[];
    return rows.map((r) => ({ ...r, members: this.members(r.name) }));
  }

  private members(channel: string): string[] {
    return (
      this.db
        .prepare('SELECT agent FROM memberships WHERE channel = ? ORDER BY agent')
        .all(channel) as unknown as { agent: string }[]
    ).map((r) => r.agent);
  }

  private requireChannel(name: string): void {
    if (!this.getChannel(name)) throw new HubError(404, `channel '${name}' not found`);
  }

  join(channel: string, agent: string): Channel {
    this.requireChannel(channel);
    this.db
      .prepare('INSERT OR IGNORE INTO memberships (channel, agent, joined_at) VALUES (?, ?, ?)')
      .run(channel, agent, now());
    return this.getChannel(channel)!;
  }

  leave(channel: string, agent: string): Channel {
    this.requireChannel(channel);
    this.db.prepare('DELETE FROM memberships WHERE channel = ? AND agent = ?').run(channel, agent);
    return this.getChannel(channel)!;
  }

  isMember(channel: string, agent: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM memberships WHERE channel = ? AND agent = ?').get(channel, agent);
  }

  // ---- messages ----

  /** Sends a message. `asAdmin` skips the channel-membership check. */
  send(from: string, input: Record<string, unknown>, asAdmin = false): Message {
    const { to, channel, body, thread_id, reply_to } = input;
    if (typeof body !== 'string' || body.length === 0) throw new HubError(400, 'body must be a non-empty string');
    if (body.length > MAX_BODY_CHARS) throw new HubError(413, `body is over ${MAX_BODY_CHARS} characters`);
    if ((to == null) === (channel == null)) throw new HubError(400, "give exactly one of 'to' or 'channel'");
    if (thread_id != null && (typeof thread_id !== 'string' || thread_id.length > 200)) {
      throw new HubError(400, 'thread_id must be a string of at most 200 characters');
    }
    if (reply_to != null && !Number.isInteger(reply_to)) throw new HubError(400, 'reply_to must be a message id');

    if (to != null) {
      if (typeof to !== 'string' || !this.getAgent(to)) throw new HubError(404, `agent '${String(to)}' not found`);
    } else {
      if (typeof channel !== 'string') throw new HubError(400, 'channel must be a string');
      this.requireChannel(channel);
      if (!asAdmin && !this.isMember(channel, from)) {
        throw new HubError(403, `join channel '${channel}' before sending to it`);
      }
    }

    const r = this.db
      .prepare(
        'INSERT INTO messages (sender, recipient, channel, thread_id, reply_to, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(from, (to as string) ?? null, (channel as string) ?? null, (thread_id as string) ?? null, (reply_to as number) ?? null, body, now());
    const msg = this.getMessage(Number(r.lastInsertRowid))!;
    for (const fn of this.listeners) {
      try {
        fn(msg);
      } catch {
        /* a broken listener must not break sending */
      }
    }
    return msg;
  }

  getMessage(id: number): Message | undefined {
    return this.db.prepare(`SELECT ${MSG_COLUMNS} FROM messages WHERE id = ?`).get(id) as Message | undefined;
  }

  /** True if this agent should see the message in its inbox. */
  isForAgent(m: Message, agent: string): boolean {
    if (m.from === agent) return false;
    if (m.to === agent) return true;
    return m.channel != null && this.isMember(m.channel, agent);
  }

  readCursor(agent: string): number {
    const row = this.db.prepare('SELECT read_cursor FROM agents WHERE name = ?').get(agent) as
      | { read_cursor: number }
      | undefined;
    return row?.read_cursor ?? 0;
  }

  setReadCursor(agent: string, id: number): void {
    this.db.prepare('UPDATE agents SET read_cursor = MAX(read_cursor, ?) WHERE name = ?').run(id, agent);
  }

  inbox(agent: string, opts: { after: number; limit?: number; thread_id?: string }): Message[] {
    const params: (string | number)[] = [opts.after, agent, agent, agent];
    let sql = `SELECT ${MSG_COLUMNS} FROM messages
      WHERE id > ? AND sender != ?
        AND (recipient = ? OR channel IN (SELECT channel FROM memberships WHERE agent = ?))`;
    if (opts.thread_id) {
      sql += ' AND thread_id = ?';
      params.push(opts.thread_id);
    }
    sql += ' ORDER BY id LIMIT ?';
    params.push(clampLimit(opts.limit));
    return this.db.prepare(sql).all(...params) as unknown as Message[];
  }

  /** Every message, for master control and channel reads. */
  messages(f: MessageFilter = {}): Message[] {
    const where: string[] = ['id > ?'];
    const params: (string | number)[] = [f.after ?? 0];
    if (f.agent) {
      where.push('(sender = ? OR recipient = ?)');
      params.push(f.agent, f.agent);
    }
    if (f.channel) {
      where.push('channel = ?');
      params.push(f.channel);
    }
    if (f.thread_id) {
      where.push('thread_id = ?');
      params.push(f.thread_id);
    }
    params.push(clampLimit(f.limit));
    return this.db
      .prepare(`SELECT ${MSG_COLUMNS} FROM messages WHERE ${where.join(' AND ')} ORDER BY id LIMIT ?`)
      .all(...params) as unknown as Message[];
  }

  overview() {
    const count = this.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number };
    const last = this.db.prepare(`SELECT ${MSG_COLUMNS} FROM messages ORDER BY id DESC LIMIT 1`).get() as
      | Message
      | undefined;
    return {
      agents: this.listAgents(),
      channels: this.listChannels(),
      message_count: count.n,
      last_message: last ?? null,
    };
  }
}
