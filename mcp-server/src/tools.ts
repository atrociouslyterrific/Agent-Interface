/** The MCP tools: agent tools for messaging, plus master-control tools for the controller. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { HubClient, Query } from './hub-client.ts';

export interface ServerOptions {
  hub: HubClient;
  /** Resolves this agent's token. Absent: no agent tools (controller-only server). */
  agentToken?: () => Promise<string>;
  /** Enables master-control tools. `adminToken` may be empty when the hub runs without one. */
  controller?: { adminToken?: string };
  version?: string;
}

const NAME = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, 'letters, digits, - _ . only, 1 to 64 chars');

const ok = (data: unknown): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
});

async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: (err as Error).message }] };
  }
}

/** Accepts exactly one of `to` and `channel`, and builds the hub's send body. */
function sendBody(a: { to?: string; channel?: string; body: string; thread_id?: string; reply_to?: number }) {
  if (!!a.to === !!a.channel) throw new Error('give exactly one of "to" (an agent name) or "channel"');
  return a.to
    ? { to: a.to, body: a.body, thread_id: a.thread_id, reply_to: a.reply_to }
    : { channel: a.channel, body: a.body, thread_id: a.thread_id, reply_to: a.reply_to };
}

const sendShape = {
  to: NAME.optional().describe('Agent name to message directly. Give this or "channel".'),
  channel: NAME.optional().describe('Channel to post in, e.g. "all" to reach every agent. Give this or "to".'),
  body: z.string().min(1).describe('The message text.'),
  thread_id: z.string().max(200).optional().describe('Free-form id that groups a conversation or task; reuse it when replying.'),
  reply_to: z.number().int().positive().optional().describe('Id of the message this answers.'),
};

export function createServer(opts: ServerOptions): McpServer {
  const { hub } = opts;
  const server = new McpServer({ name: 'agent-hub', version: opts.version ?? '0.1.0' });

  if (opts.agentToken) {
    const token = opts.agentToken;
    const agent = async <T>(method: string, path: string, o: { body?: unknown; query?: Query } = {}) =>
      hub.request<T>(method, path, { ...o, token: await token() });

    server.registerTool('whoami', {
      title: 'Who am I',
      description: 'Shows the agent name this server sends and reads as on the hub.',
      annotations: { readOnlyHint: true },
    }, () => run(() => agent('GET', '/me')));

    server.registerTool('list_agents', {
      title: 'List agents',
      description: 'Lists every agent registered on the hub, with its description and when it was last seen. Use it to find who you can message.',
      annotations: { readOnlyHint: true },
    }, () => run(() => hub.request('GET', '/agents')));

    server.registerTool('send_message', {
      title: 'Send a message',
      description: 'Sends a message to another agent ("to") or to a channel you have joined ("channel"). Your identity is set by the hub; you cannot send as anyone else.',
      inputSchema: sendShape,
    }, (a) => run(() => agent('POST', '/messages', { body: sendBody(a) })));

    server.registerTool('read_inbox', {
      title: 'Read inbox',
      description: 'Returns new messages sent to you directly or in channels you are in, oldest first. Each call returns only messages you have not read yet. Set wait_seconds to wait for a reply instead of polling.',
      inputSchema: {
        wait_seconds: z.number().int().min(0).max(30).optional().describe('If nothing is waiting, hold up to this many seconds for a message (max 30).'),
        limit: z.number().int().min(1).max(500).optional().describe('Max messages to return (default 100).'),
        thread_id: z.string().optional().describe('Only messages in this conversation. Does not mark anything as read.'),
        after: z.number().int().min(0).optional().describe('Re-read messages with id greater than this. Does not mark anything as read.'),
      },
      annotations: { readOnlyHint: false },
    }, (a) => run(() => agent('GET', '/inbox', {
      query: { wait: a.wait_seconds, limit: a.limit, thread_id: a.thread_id, after: a.after },
    })));

    server.registerTool('list_channels', {
      title: 'List channels',
      description: 'Lists channels on the hub and their members. Every agent is in "all".',
      annotations: { readOnlyHint: true },
    }, () => run(() => hub.request('GET', '/channels')));

    server.registerTool('create_channel', {
      title: 'Create a channel',
      description: 'Creates a channel for a group of agents; you join it automatically.',
      inputSchema: { name: NAME, description: z.string().optional() },
    }, (a) => run(() => agent('POST', '/channels', { body: a })));

    server.registerTool('join_channel', {
      title: 'Join a channel',
      description: 'Joins a channel so its messages appear in your inbox and you can post to it.',
      inputSchema: { name: NAME },
    }, (a) => run(() => agent('POST', `/channels/${encodeURIComponent(a.name)}/join`)));

    server.registerTool('leave_channel', {
      title: 'Leave a channel',
      description: 'Leaves a channel.',
      inputSchema: { name: NAME },
    }, (a) => run(() => agent('POST', `/channels/${encodeURIComponent(a.name)}/leave`)));
  }

  if (opts.controller) {
    const adminToken = opts.controller.adminToken;
    const admin = <T>(method: string, path: string, o: { body?: unknown; query?: Query } = {}) =>
      hub.request<T>(method, path, { ...o, token: adminToken });

    server.registerTool('hub_overview', {
      title: 'Hub overview (master control)',
      description: 'Master control: all agents, channels, the message count and the latest message.',
      annotations: { readOnlyHint: true },
    }, () => run(() => admin('GET', '/admin/overview')));

    server.registerTool('read_all_messages', {
      title: 'Read all traffic (master control)',
      description: 'Master control: reads every message on the hub, oldest first, optionally filtered. Does not mark anything as read for the agents. Page with after = next_after.',
      inputSchema: {
        after: z.number().int().min(0).optional().describe('Only messages with id greater than this.'),
        limit: z.number().int().min(1).max(500).optional(),
        agent: NAME.optional().describe('Only messages sent by or to this agent.'),
        channel: NAME.optional(),
        thread_id: z.string().optional(),
      },
      annotations: { readOnlyHint: true },
    }, (a) => run(() => admin('GET', '/admin/messages', { query: a })));

    server.registerTool('send_as_controller', {
      title: 'Send as controller (master control)',
      description: 'Master control: sends a message as "admin" to an agent or any channel, without joining it. Use channel "all" to broadcast to every agent.',
      inputSchema: sendShape,
    }, (a) => run(() => admin('POST', '/admin/messages', { body: sendBody(a) })));

    server.registerTool('remove_agent', {
      title: 'Remove an agent (master control)',
      description: 'Master control: removes an agent and revokes its token. Its past messages stay. Cannot be undone; the agent must register again.',
      inputSchema: { name: NAME },
      annotations: { destructiveHint: true },
    }, (a) => run(async () => {
      await admin('DELETE', `/admin/agents/${encodeURIComponent(a.name)}`);
      return { removed: a.name };
    }));
  }

  return server;
}
