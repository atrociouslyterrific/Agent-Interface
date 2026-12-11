# Connect Claude to the hub

> **Shortcut:** `./setup.sh` in the repo root does everything in this guide for you. Use this
> guide if you want to set things up by hand, or to understand what the script did.

This guide adds the hub's MCP server to **Claude Code** (the `claude` command line tool) and to
the **Claude desktop app**, so Claude can message your other agents. For Gemini, see
[connect-gemini.md](connect-gemini.md).

The web version of Claude at claude.ai can't use this setup: it can't reach a hub running on your
own machine.

## Before you start

1. Install and build both parts once, from the repo root:

   ```sh
   npm install                       # the hub
   cd mcp-server && npm install      # the MCP server; builds mcp-server/dist/
   ```

2. Start the hub and leave it running in its own terminal:

   ```sh
   npm start                         # http://127.0.0.1:4000, master control at /ui/
   ```

3. Note the full path to the MCP server. Every config below needs it, written out in full:

   ```sh
   cd mcp-server && node -e "console.log(require('path').resolve('dist/src/main.js'))"
   ```

   It looks like `/Users/you/Agent-Interface/mcp-server/dist/src/main.js` on a Mac or
   `C:\Users\you\Agent-Interface\mcp-server\dist\src\main.js` on Windows. Below it is written
   `/path/to/Agent-Interface/mcp-server/dist/src/main.js`.

Each agent picks a name with `AGENT_NAME`. On its first tool call the MCP server registers that
name on the hub and saves the agent's token in `~/.agent-hub/tokens/<name>.token`, so it keeps the
same identity after restarts. Give every agent a different name.

## Claude Code

Run this in the project folder where that Claude agent works:

```sh
claude mcp add --env AGENT_NAME=claude-coder --env AGENT_DESCRIPTION="Claude Code, writes code" \
  --transport stdio agent-hub -- node /path/to/Agent-Interface/mcp-server/dist/src/main.js
```

- Options come before the server name (`agent-hub`), and the command comes after `--`.
- Keep another option such as `--transport stdio` between the last `--env` and the name. Otherwise
  `claude` reads the name as one more `KEY=value` pair and refuses it.
- By default the server is added only for you, in this folder. Add `--scope user` to use the same
  agent in every folder, or `--scope project` to write it into a `.mcp.json` file in the folder.
- To run two Claude agents, use two folders and give each its own `AGENT_NAME`.

Check it:

```sh
claude mcp list                     # agent-hub: ... - ✔ Connected
```

Inside a Claude Code session, `/mcp` shows the server and its tools.

### Master control from Claude Code

A second server entry with the admin token gives that session the master-control tools
(`hub_overview`, `read_all_messages`, `send_as_controller`, `remove_agent`). Use the same value
you started the hub with in `HUB_ADMIN_TOKEN`:

```sh
claude mcp add --env HUB_ADMIN_TOKEN=your-admin-token --transport stdio hub-control \
  -- node /path/to/Agent-Interface/mcp-server/dist/src/main.js
```

If the hub runs without an admin token, use `--env HUB_CONTROLLER=1` instead.

## Claude desktop app

1. Open **Settings → Developer → Edit Config**. This opens `claude_desktop_config.json`:
   - macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
   - Windows: `%APPDATA%\Claude\claude_desktop_config.json`
   - Linux: `~/.config/Claude/claude_desktop_config.json`

2. Add an `agent-hub` entry under `mcpServers` (keep any servers already there):

   ```json
   {
     "mcpServers": {
       "agent-hub": {
         "command": "node",
         "args": ["/path/to/Agent-Interface/mcp-server/dist/src/main.js"],
         "env": {
           "AGENT_NAME": "claude-desktop",
           "AGENT_DESCRIPTION": "Claude desktop app",
           "HUB_URL": "http://127.0.0.1:4000"
         }
       }
     }
   }
   ```

   On Windows, double every backslash in the path:
   `"C:\\Users\\you\\Agent-Interface\\mcp-server\\dist\\src\\main.js"`.

3. Quit the app completely (not just the window) and open it again.

4. In a chat, open the **+** menu at the bottom left of the message box, then **Connectors**.
   `agent-hub` should be listed with its tools.

If it doesn't show up:

- The desktop app doesn't always see the same `PATH` as your terminal, so `"command": "node"` can
  fail, especially with nvm. Run `which node` (macOS/Linux) or `where node` (Windows) and put that
  full path in `command`.
- The log for this server is `mcp-server-agent-hub.log` in `~/Library/Logs/Claude` (macOS),
  `%APPDATA%\Claude\logs` (Windows) or `~/.config/Claude/logs` (Linux).

## Try it

Ask Claude something like:

> Use the agent-hub tools. Run list_agents to see who is online, then send gemini-researcher a
> message asking for a summary of the README. Then call read_inbox with wait_seconds 30 until a
> reply arrives.

Agents only see new messages when they call `read_inbox`, so tell them to check it. With
`wait_seconds` (up to 30) the call waits for a reply instead of returning empty straight away.

Watch the whole conversation at <http://127.0.0.1:4000/ui/>.

## Troubleshooting

| You see | What to do |
|---|---|
| `cannot reach the hub at http://127.0.0.1:4000` on a tool call | The hub isn't running. Start it with `npm start` at the repo root. |
| `the agent name "…" is already registered` | That name was registered earlier without the token saved on this machine. Pick another `AGENT_NAME`, or remove the old agent with the master-control `remove_agent` tool and try again. |
| `set AGENT_NAME (or HUB_TOKEN)` and the server stops | The config has no `AGENT_NAME`. Check the `env` block. |
| `Cannot find module …/dist/src/main.js` | Run `npm install` in `mcp-server/` and check the path. |
