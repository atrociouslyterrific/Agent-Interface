/**
 * End-to-end: starts the real hub, then two agent MCP servers and a controller MCP server
 * over stdio, and drives them through the MCP client.
 * Runs from the compiled dist/ folder. Finds the hub at $HUB_MAIN, else the repo root's
 * built hub (dist/src/main.js; `npm test` builds both).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = dirname(fileURLToPath(import.meta.url)); // mcp-server/dist/test
const repoRoot = resolve(here, '../../..');
const hubMain = process.env.HUB_MAIN ?? join(repoRoot, 'dist/src/main.js');
const serverMain = resolve(here, '../src/main.js');
const port = 4100 + Math.floor(Math.random() * 800);
const HUB_URL = `http://127.0.0.1:${port}`;
const ADMIN = 'test-admin-token';
const tokenDir = mkdtempSync(join(tmpdir(), 'hub-mcp-'));

let hub: ChildProcess;
const clients: Client[] = [];

async function connect(env: Record<string, string>): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--disable-warning=ExperimentalWarning', serverMain],
    env: { PATH: process.env.PATH ?? '', HUB_URL, ...env },
    stderr: 'inherit',
  });
  const client = new Client({ name: 'e2e', version: '0' });
  await client.connect(transport);
  clients.push(client);
  return client;
}

async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  return { isError: !!r.isError, text, data: r.isError ? undefined : JSON.parse(text) };
}

before(async () => {
  if (!existsSync(hubMain)) throw new Error(`hub not found at ${hubMain}; set HUB_MAIN`);
  hub = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', hubMain], {
    cwd: process.env.HUB_MAIN ? dirname(dirname(hubMain)) : repoRoot,
    env: { ...process.env, HUB_PORT: String(port), HUB_DB: ':memory:', HUB_ADMIN_TOKEN: ADMIN },
    stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    if (await fetch(`${HUB_URL}/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('hub did not start');
});

after(async () => {
  await Promise.all(clients.map((c) => c.close()));
  hub?.kill();
});

test('two agents message each other, and the controller sees and steers it all', async () => {
  const planner = await connect({ AGENT_NAME: 'planner', AGENT_DESCRIPTION: 'plans work', AGENT_TOKEN_FILE: join(tokenDir, 'planner') });
  const coder = await connect({ AGENT_NAME: 'coder', AGENT_TOKEN_FILE: join(tokenDir, 'coder') });
  const control = await connect({ HUB_ADMIN_TOKEN: ADMIN });

  // Agent servers expose agent tools only; the controller only master-control tools.
  const agentTools = (await planner.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(agentTools, ['create_channel', 'join_channel', 'leave_channel', 'list_agents', 'list_channels', 'read_inbox', 'send_message', 'whoami']);
  const controlTools = (await control.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(controlTools, ['hub_overview', 'read_all_messages', 'remove_agent', 'send_as_controller']);

  assert.equal((await call(planner, 'whoami')).data.agent.name, 'planner');
  await call(coder, 'whoami'); // registers coder
  const names = (await call(planner, 'list_agents')).data.agents.map((a: { name: string }) => a.name).sort();
  assert.deepEqual(names, ['coder', 'planner']);

  // coder waits for mail while planner sends it.
  const waiting = call(coder, 'read_inbox', { wait_seconds: 5 });
  await new Promise((r) => setTimeout(r, 200));
  const sent = await call(planner, 'send_message', { to: 'coder', body: 'please write the parser', thread_id: 'task-1' });
  assert.equal(sent.data.message.from, 'planner');
  const got = (await waiting).data.messages;
  assert.equal(got.length, 1);
  assert.equal(got[0].body, 'please write the parser');

  // Reading again returns nothing new: the cursor moved.
  assert.equal((await call(coder, 'read_inbox')).data.messages.length, 0);

  await call(coder, 'send_message', { to: 'planner', body: 'done', thread_id: 'task-1', reply_to: got[0].id });
  const reply = (await call(planner, 'read_inbox')).data.messages;
  assert.equal(reply[0].reply_to, got[0].id);

  // Bad input is a tool error, not a crash.
  const both = await call(planner, 'send_message', { to: 'coder', channel: 'all', body: 'x' });
  assert.ok(both.isError);
  const nobody = await call(planner, 'send_message', { to: 'ghost', body: 'x' });
  assert.ok(nobody.isError);

  // Master control: sees all traffic and broadcasts.
  const all = (await call(control, 'read_all_messages', { thread_id: 'task-1' })).data.messages;
  assert.deepEqual(all.map((m: { body: string }) => m.body), ['please write the parser', 'done']);
  await call(control, 'send_as_controller', { channel: 'all', body: 'pause for review' });
  for (const c of [planner, coder]) {
    const msgs = (await call(c, 'read_inbox')).data.messages;
    assert.equal(msgs.at(-1).from, 'admin');
    assert.equal(msgs.at(-1).body, 'pause for review');
  }
  assert.equal((await call(control, 'hub_overview')).data.agents.length, 2);
});

test('a restarted agent server reuses its cached token', async () => {
  const again = await connect({ AGENT_NAME: 'planner', AGENT_TOKEN_FILE: join(tokenDir, 'planner') });
  assert.equal((await call(again, 'whoami')).data.agent.name, 'planner');
});

test('a taken name without a cached token gives a clear error', async () => {
  const imposter = await connect({ AGENT_NAME: 'planner', AGENT_TOKEN_FILE: join(tokenDir, 'none') });
  const r = await call(imposter, 'whoami');
  assert.ok(r.isError);
  assert.match(r.text, /already registered/);
});

test('a wrong admin token is refused', async () => {
  const bad = await connect({ HUB_ADMIN_TOKEN: 'wrong' });
  const r = await call(bad, 'hub_overview');
  assert.ok(r.isError);
  assert.match(r.text, /401/);
});
