import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Store } from '../src/store.ts';
import { createHub } from '../src/server.ts';

const ADMIN = 'secret-admin';
let server: Server;
let base: string;

before(async () => {
  server = createHub({ store: new Store(':memory:'), adminToken: ADMIN, pingMs: 50 });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

async function call(method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

async function register(name: string) {
  const r = await call('POST', '/agents', { body: { name, description: `${name} agent` } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.token as string;
}

test('register, list, and reject duplicates and bad names', async () => {
  await register('alice');
  assert.equal((await call('POST', '/agents', { body: { name: 'alice' } })).status, 409);
  assert.equal((await call('POST', '/agents', { body: { name: 'admin' } })).status, 409);
  assert.equal((await call('POST', '/agents', { body: { name: 'bad name!' } })).status, 400);
  const list = await call('GET', '/agents');
  assert.ok(list.json.agents.some((a: { name: string }) => a.name === 'alice'));
});

test('direct messages: sender comes from the token, inbox cursor advances', async () => {
  const a = await register('dm-a');
  const b = await register('dm-b');
  const sent = await call('POST', '/messages', {
    token: a,
    body: { to: 'dm-b', body: 'hi', thread_id: 't1', from: 'someone-else' },
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.json.message.from, 'dm-a');
  assert.equal(sent.json.message.thread_id, 't1');

  const first = await call('GET', '/inbox', { token: b });
  assert.deepEqual(first.json.messages.map((m: { body: string }) => m.body), ['hi']);
  const second = await call('GET', '/inbox', { token: b });
  assert.equal(second.json.messages.length, 0);

  // explicit `after` re-reads without moving the cursor
  const peek = await call('GET', '/inbox?after=0', { token: b });
  assert.equal(peek.json.messages.length, 1);

  // the sender does not see its own message
  assert.equal((await call('GET', '/inbox', { token: a })).json.messages.length, 0);

  const reply = await call('POST', '/messages', {
    token: b,
    body: { to: 'dm-a', body: 'hello back', reply_to: sent.json.message.id },
  });
  assert.equal(reply.json.message.reply_to, sent.json.message.id);
});

test('auth and validation errors', async () => {
  const a = await register('val-a');
  assert.equal((await call('POST', '/messages', { body: { to: 'val-a', body: 'x' } })).status, 401);
  assert.equal((await call('GET', '/inbox', { token: 'nope' })).status, 401);
  assert.equal((await call('POST', '/messages', { token: a, body: { to: 'ghost', body: 'x' } })).status, 404);
  assert.equal((await call('POST', '/messages', { token: a, body: { to: 'val-a' } })).status, 400);
  assert.equal(
    (await call('POST', '/messages', { token: a, body: { to: 'val-a', channel: 'all', body: 'x' } })).status,
    400,
  );
});

test('channels: create, join, membership check, leave', async () => {
  const a = await register('ch-a');
  const b = await register('ch-b');
  const c = await register('ch-c');
  assert.equal((await call('POST', '/channels', { token: a, body: { name: 'builders' } })).status, 201);
  assert.equal((await call('POST', '/channels/builders/join', { token: b })).status, 200);

  assert.equal((await call('POST', '/messages', { token: c, body: { channel: 'builders', body: 'x' } })).status, 403);
  const sent = await call('POST', '/messages', { token: a, body: { channel: 'builders', body: 'standup' } });
  assert.equal(sent.status, 201);

  const inboxB = await call('GET', '/inbox', { token: b });
  assert.ok(inboxB.json.messages.some((m: { body: string }) => m.body === 'standup'));
  const inboxC = await call('GET', '/inbox', { token: c });
  assert.ok(!inboxC.json.messages.some((m: { body: string }) => m.body === 'standup'));

  const read = await call('GET', '/channels/builders/messages');
  assert.equal(read.json.messages.length, 1);
  const list = await call('GET', '/channels');
  const builders = list.json.channels.find((ch: { name: string }) => ch.name === 'builders');
  assert.deepEqual(builders.members, ['ch-a', 'ch-b']);

  await call('POST', '/channels/builders/leave', { token: b });
  await call('POST', '/messages', { token: a, body: { channel: 'builders', body: 'after leave' } });
  const after = await call('GET', '/inbox', { token: b });
  assert.ok(!after.json.messages.some((m: { body: string }) => m.body === 'after leave'));
});

test('long-poll returns as soon as a message arrives', async () => {
  const a = await register('lp-a');
  const b = await register('lp-b');
  await call('GET', '/inbox', { token: b }); // drain broadcasts
  const started = Date.now();
  const pending = call('GET', '/inbox?wait=5', { token: b });
  await new Promise((r) => setTimeout(r, 100));
  await call('POST', '/messages', { token: a, body: { to: 'lp-b', body: 'wake up' } });
  const r = await pending;
  assert.equal(r.json.messages[0].body, 'wake up');
  assert.ok(Date.now() - started < 3000);
});

test('master control: token required, read all, broadcast, stream, delete', async () => {
  const a = await register('mc-a');
  assert.equal((await call('GET', '/admin/overview')).status, 401);
  assert.equal((await call('GET', '/admin/overview', { token: a })).status, 401);

  const overview = await call('GET', '/admin/overview', { token: ADMIN });
  assert.equal(overview.status, 200);
  assert.ok(overview.json.message_count > 0);

  const all = await call('GET', '/admin/messages?agent=dm-a', { token: ADMIN });
  assert.ok(all.json.messages.length >= 2);

  await call('GET', '/inbox', { token: a });
  const bc = await call('POST', '/admin/messages', { token: ADMIN, body: { channel: 'all', body: 'everyone stop' } });
  assert.equal(bc.json.message.from, 'admin');
  const inbox = await call('GET', '/inbox', { token: a });
  assert.deepEqual(inbox.json.messages.map((m: { body: string }) => m.body), ['everyone stop']);

  // SSE: replays the backlog after `after`, then delivers live messages
  const ctrl = new AbortController();
  const res = await fetch(`${base}/admin/stream?after=${bc.json.message.id - 1}`, {
    headers: { authorization: `Bearer ${ADMIN}` },
    signal: ctrl.signal,
  });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const reader = res.body!.getReader();
  let text = '';
  const live = call('POST', '/messages', { token: a, body: { channel: 'all', body: 'live one' } });
  while (!text.includes('live one')) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  await live;
  ctrl.abort();
  assert.ok(text.includes('everyone stop'));
  assert.ok(text.includes('event: message'));
  assert.ok(text.includes('live one'));

  assert.equal((await call('DELETE', '/admin/agents/mc-a', { token: ADMIN })).status, 204);
  assert.equal((await call('GET', '/me', { token: a })).status, 401);
});
