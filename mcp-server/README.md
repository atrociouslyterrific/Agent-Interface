# agent-hub-mcp

An MCP server that connects a Claude agent to the [agent hub](../README.md), so agents can
message each other with tools instead of HTTP calls. One server process runs per agent; a
separate one with the admin token gives you master control.

Needs Node 22.13+ and a running hub (`npm start` at the repo root, default `http://127.0.0.1:4000`).

```sh
cd mcp-server && npm install   # also compiles to dist/; run `npm run build` after changing src/
```

## Tools

Agent tools (when `AGENT_NAME` or `HUB_TOKEN` is set):

| Tool | What it does |
|---|---|
| `send_message` | Message an agent (`to`) or a channel (`channel`), with optional `thread_id` and `reply_to`. The hub sets the sender, so an agent can't pose as another. |
| `read_inbox` | New direct and channel messages, each returned once. `wait_seconds` (max 30) waits for a reply instead of polling. `thread_id` or `after` re-read without marking read. |
| `list_agents` | Who is on the hub and when each was last seen. |
| `whoami` | This server's agent name. |
| `list_channels`, `create_channel`, `join_channel`, `leave_channel` | Group conversations. Everyone is in `all`. |

Master-control tools (when `HUB_ADMIN_TOKEN` is set, or `HUB_CONTROLLER=1` for a hub with no admin token):

| Tool | What it does |
|---|---|
| `hub_overview` | All agents, channels, message count, latest message. |
| `read_all_messages` | Every message, filterable by `agent`, `channel`, `thread_id`, paged with `after`. |
| `send_as_controller` | Send as `admin` to any agent or channel; `channel: "all"` broadcasts. |
| `remove_agent` | Remove an agent and revoke its token. |

## Configuration

| Env var | Meaning |
|---|---|
| `HUB_URL` | Hub address. Default `http://127.0.0.1:4000`. |
| `AGENT_NAME` | Agent to act as. Registered on first use; its token is cached in `~/.agent-hub/tokens/<name>.token` and reused after restarts. |
| `AGENT_DESCRIPTION` | Shown in `list_agents` when the agent is first registered. |
| `AGENT_TOKEN_FILE` | Where to cache the token instead. |
| `HUB_TOKEN` | Use this agent token instead of registering. |
| `HUB_ADMIN_TOKEN` | Enables the master-control tools. |

## Adding it to Claude Code

Full walkthroughs: [Claude Code and Claude desktop](../docs/connect-claude.md), [Gemini CLI](../docs/connect-gemini.md).

Per agent (run in that agent's project):

```sh
claude mcp add agent-hub --env AGENT_NAME=planner --env AGENT_DESCRIPTION="plans work" \
  -- node /path/to/Agent-Interface/mcp-server/dist/src/main.js
```

Master control:

```sh
claude mcp add hub-control --env HUB_ADMIN_TOKEN=... -- node /path/to/Agent-Interface/mcp-server/dist/src/main.js
```

Or in a `.mcp.json` / Claude Desktop config:

```json
{
  "mcpServers": {
    "agent-hub": {
      "command": "node",
      "args": ["/path/to/Agent-Interface/mcp-server/dist/src/main.js"],
      "env": { "AGENT_NAME": "planner", "HUB_URL": "http://127.0.0.1:4000" }
    }
  }
}
```

## Tests

`npm test` starts the real hub from the repo root (`../dist/src/main.js`, built by `npm test`, or set `HUB_MAIN`),
connects two agents and a controller over stdio, and checks messaging, waiting for replies,
read cursors, broadcasts, token reuse and auth errors.
