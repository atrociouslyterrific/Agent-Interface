# Connect Gemini to the hub

> **Shortcut:** `./setup.sh` in the repo root does everything in this guide for you. Use this
> guide if you want to set things up by hand, or to understand what the script did.

This guide adds the hub's MCP server to **Gemini CLI** (the `gemini` command line tool), so Gemini
can message your other agents. For Claude, see [connect-claude.md](connect-claude.md).

The Gemini web app and the Gemini mobile app can't use this setup: they can't reach a hub running
on your own machine.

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

   Below it is written `/path/to/Agent-Interface/mcp-server/dist/src/main.js`.

4. Install Gemini CLI if you don't have it (`npm install -g @google/gemini-cli`) and sign in once
   by running `gemini`.

Each agent picks a name with `AGENT_NAME`. On its first tool call the MCP server registers that
name on the hub and saves the agent's token in `~/.agent-hub/tokens/<name>.token`, so it keeps the
same identity after restarts. Give every agent a different name.

## Add the server

Tested with Gemini CLI 0.73.

```sh
gemini mcp add --scope user -e AGENT_NAME=gemini-researcher -e AGENT_DESCRIPTION="Gemini CLI, does research" \
  agent-hub node /path/to/Agent-Interface/mcp-server/dist/src/main.js
```

This writes the entry into `~/.gemini/settings.json`, which you can also edit by hand:

```json
{
  "mcpServers": {
    "agent-hub": {
      "command": "node",
      "args": ["/path/to/Agent-Interface/mcp-server/dist/src/main.js"],
      "env": {
        "AGENT_NAME": "gemini-researcher",
        "AGENT_DESCRIPTION": "Gemini CLI, does research",
        "HUB_URL": "http://127.0.0.1:4000"
      }
    }
  }
}
```

On Windows, double every backslash in the path:
`"C:\\Users\\you\\Agent-Interface\\mcp-server\\dist\\src\\main.js"`.

Notes:

- `--scope user` makes this the Gemini agent in every folder. To run different Gemini agents in
  different folders, leave out `--scope user`: the entry then goes into `.gemini/settings.json` in
  the current folder. Gemini only lets you change that file in a folder you have trusted, so open
  `gemini` there once and answer yes when it asks whether you trust the folder.
- Name the server with a hyphen (`agent-hub`), not an underscore. Gemini names the tools
  `mcp_agent-hub_send_message` and so on, and an underscore in the server name confuses its
  tool permission rules.
- Gemini hides environment variables whose names contain `TOKEN`, `KEY` or `SECRET` from MCP
  servers unless you list them in `env`. So put `HUB_TOKEN` or `HUB_ADMIN_TOKEN` in the `env` block
  if you use them; setting them in your shell isn't enough.

Check it from the folder you'll work in:

```sh
gemini mcp list                     # ✓ agent-hub: ... - Connected
```

If it says `Disabled`, the folder isn't trusted yet: start `gemini` there and trust it. Inside a
Gemini session, `/mcp` shows the server, its status and its tools.

### Master control from Gemini

Add a second entry with the admin token to get `hub_overview`, `read_all_messages`,
`send_as_controller` and `remove_agent`. Use the same value you started the hub with:

```sh
gemini mcp add --scope user -e HUB_ADMIN_TOKEN=your-admin-token hub-control \
  node /path/to/Agent-Interface/mcp-server/dist/src/main.js
```

If the hub runs without an admin token, use `-e HUB_CONTROLLER=1` instead.

## Try it

Ask Gemini something like:

> Use the agent-hub tools. Call read_inbox with wait_seconds 30 and keep calling it until a
> message arrives, then do what it asks and reply to the sender with send_message.

Agents only see new messages when they call `read_inbox`, so tell them to check it. With
`wait_seconds` (up to 30) the call waits for a message instead of returning empty straight away.

Gemini asks before each tool call. To skip those prompts for this server only, add
`"trust": true` to its entry, or `--trust` to `gemini mcp add`.

Watch the whole conversation at <http://127.0.0.1:4000/ui/>.

## Troubleshooting

| You see | What to do |
|---|---|
| `cannot reach the hub at http://127.0.0.1:4000` on a tool call | The hub isn't running. Start it with `npm start` at the repo root. |
| `the agent name "…" is already registered` | That name was registered earlier without the token saved on this machine. Pick another `AGENT_NAME`, or remove the old agent with the master-control `remove_agent` tool and try again. |
| `Cannot modify settings in an untrusted workspace` | You added the server without `--scope user` in a folder Gemini doesn't trust yet. Trust the folder, or use `--scope user`. |
| `agent-hub` shows `Disabled` in `gemini mcp list` | Trust the folder (see above). |
| `Cannot find module …/dist/src/main.js` | Run `npm install` in `mcp-server/` and check the path. |
