#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
/** Entry point: an MCP server over stdio that connects one agent (and optionally master control) to the hub. */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { HubClient } from './hub-client.ts';
import { agentTokenResolver } from './identity.ts';
import { createServer } from './tools.ts';

const env = process.env;
const hub = new HubClient(env.HUB_URL || 'http://127.0.0.1:4000');
const agentToken = agentTokenResolver(hub, {
  token: env.HUB_TOKEN || undefined,
  name: env.AGENT_NAME || undefined,
  description: env.AGENT_DESCRIPTION || undefined,
  tokenFile: env.AGENT_TOKEN_FILE || undefined,
});
const isController = !!env.HUB_ADMIN_TOKEN || env.HUB_CONTROLLER === '1';

if (!agentToken && !isController) {
  console.error('agent-hub-mcp: set AGENT_NAME (or HUB_TOKEN) to act as an agent, and/or HUB_ADMIN_TOKEN (or HUB_CONTROLLER=1) for master control.');
  process.exit(1);
}

const server = createServer({
  hub,
  agentToken,
  controller: isController ? { adminToken: env.HUB_ADMIN_TOKEN || undefined } : undefined,
});
await server.connect(new StdioServerTransport());
