#!/usr/bin/env bash
# One-command setup for the agent hub.
#
#   ./setup.sh         install everything, start the hub, connect the AI tools found on this computer
#   ./setup.sh stop    stop the hub that setup.sh started
#
# Safe to run again at any time: it skips what is already done and refreshes the rest.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
ROOT="$(pwd)"
PORT="${HUB_PORT:-4000}"
HUB_URL="http://127.0.0.1:${PORT}"
MCP_MAIN="$ROOT/mcp-server/dist/src/main.js"
PID_FILE="$ROOT/data/hub.pid"
LOG_FILE="$ROOT/data/hub.log"

if [ -t 1 ]; then
  B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; D=$'\e[2m'; N=$'\e[0m'
else
  B=''; G=''; Y=''; R=''; D=''; N=''
fi
step() { printf '\n%s==> %s%s\n' "$B" "$1" "$N"; }
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$1"; }
skip() { printf '  %s–%s %s\n' "$Y" "$N" "$1"; }
fail() { printf '  %s✗ %s%s\n' "$R" "$1" "$N" >&2; exit 1; }

SUMMARY=()
note() { SUMMARY+=("$1"); }

hub_up() {
  node -e "fetch('$HUB_URL/health',{signal:AbortSignal.timeout(1500)}).then(r=>r.json()).then(j=>process.exit(j.ok?0:1),()=>process.exit(1))" 2>/dev/null
}
port_busy() {
  node -e "const s=require('net').connect($PORT,'127.0.0.1');s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1))" 2>/dev/null
}

stop_hub() {
  if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
    kill "$(cat "$PID_FILE")"
    rm -f "$PID_FILE"
    echo "Hub stopped."
  else
    rm -f "$PID_FILE"
    echo "No hub started by setup.sh is running."
  fi
}

if [ "${1:-}" = "stop" ]; then stop_hub; exit 0; fi
if [ -n "${1:-}" ]; then echo "usage: ./setup.sh [stop]" >&2; exit 1; fi

# ---------------------------------------------------------------------------------------------
step "Checking Node.js"
command -v node >/dev/null || fail "Node.js isn't installed. Install Node 22.13 or newer from https://nodejs.org and run ./setup.sh again."
command -v npm  >/dev/null || fail "npm isn't installed (it normally comes with Node.js)."
NODE_BIN="$(command -v node)"
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' \
  || fail "Node $(node --version) is too old. Install Node 22.13 or newer from https://nodejs.org and run ./setup.sh again."
ok "Node $(node --version) at $NODE_BIN"

# ---------------------------------------------------------------------------------------------
step "Installing and building (the first run takes a minute)"
install() { # dir label
  local out
  if ! out="$(cd "$1" && npm install --no-audit --no-fund --loglevel=error 2>&1)"; then
    printf '%s\n' "$out" >&2
    fail "npm install failed in $2 (output above)."
  fi
  ok "$2"
}
install "$ROOT" "hub"
install "$ROOT/mcp-server" "MCP server (the plug-in each AI tool uses)"
[ -f "$MCP_MAIN" ] || fail "The build didn't produce $MCP_MAIN."

# ---------------------------------------------------------------------------------------------
step "Starting the hub"
if hub_up; then
  ok "already running at $HUB_URL"
elif port_busy; then
  fail "Something else is using port $PORT. Stop it, or pick another port: HUB_PORT=4100 ./setup.sh"
else
  mkdir -p "$ROOT/data"
  if command -v setsid >/dev/null; then LAUNCH=(setsid); else LAUNCH=(); fi
  HUB_PORT="$PORT" nohup ${LAUNCH[@]+"${LAUNCH[@]}"} "$NODE_BIN" --disable-warning=ExperimentalWarning \
    "$ROOT/dist/src/main.js" >"$LOG_FILE" 2>&1 </dev/null &
  echo $! >"$PID_FILE"
  for _ in $(seq 1 50); do hub_up && break; sleep 0.2; done
  hub_up || { tail -n 20 "$LOG_FILE" >&2; fail "The hub didn't start (log above, full log in data/hub.log)."; }
  ok "started at $HUB_URL (runs in the background; log in data/hub.log)"
fi

# ---------------------------------------------------------------------------------------------
step "Connecting your AI tools"
entry_json() { # agent-name description node-command
  node -e 'const [name, desc, cmd, main, url] = process.argv.slice(1);
    console.log(JSON.stringify({ command: cmd, args: [main],
      env: { AGENT_NAME: name, AGENT_DESCRIPTION: desc, HUB_URL: url } }))' "$1" "$2" "$3" "$MCP_MAIN" "$HUB_URL"
}
json_tool() { # label config-file agent-name description node-command guide
  local res
  if res="$(node "$ROOT/scripts/add-mcp-entry.mjs" "$2" agent-hub "$(entry_json "$3" "$4" "$5")" 2>&1)"; then
    ok "$1: connected as agent \"$3\" ($res, in ${2/#"$HOME"/\~})"
    return 0
  fi
  skip "$1: $res Add agent-hub by hand: see $6"
  return 1
}

# Claude Code (the `claude` command)
if command -v claude >/dev/null; then
  claude mcp remove --scope user agent-hub >/dev/null 2>&1 || true
  if out="$(claude mcp add-json --scope user agent-hub "$(entry_json claude-code 'Claude Code' node)" 2>&1)"; then
    ok "Claude Code: connected as agent \"claude-code\" (in every folder)"
    note "Claude Code: start ${B}claude${N} in any folder, then type ${B}/mcp${N} to see agent-hub."
  else
    skip "Claude Code: couldn't add the server: $out"
  fi
else
  skip "Claude Code: not installed (no \`claude\` command), skipped."
  note "No Claude Code yet? Install it (https://code.claude.com/docs/en/setup), then run ./setup.sh again."
fi

# Gemini CLI (the `gemini` command)
if command -v gemini >/dev/null || [ -d "$HOME/.gemini" ]; then
  if json_tool "Gemini CLI" "$HOME/.gemini/settings.json" gemini-cli "Gemini CLI" node docs/connect-gemini.md; then
    note "Gemini CLI: start ${B}gemini${N} in a folder and say yes when it asks to trust the folder, then type ${B}/mcp${N}."
  fi
else
  skip "Gemini CLI: not installed (no \`gemini\` command), skipped."
  note "No Gemini CLI yet? Install it with ${B}npm install -g @google/gemini-cli${N}, then run ./setup.sh again."
fi

# Claude desktop app (uses the full path to node, because the app may not see your terminal's PATH)
case "$(uname -s)" in
  Darwin) DESKTOP_DIR="$HOME/Library/Application Support/Claude" ;;
  MINGW*|MSYS*|CYGWIN*) DESKTOP_DIR="${APPDATA:-$HOME/AppData/Roaming}/Claude" ;;
  *) DESKTOP_DIR="$HOME/.config/Claude" ;;
esac
if [ -d "$DESKTOP_DIR" ]; then
  if json_tool "Claude desktop app" "$DESKTOP_DIR/claude_desktop_config.json" claude-desktop "Claude desktop app" "$NODE_BIN" docs/connect-claude.md; then
    note "Claude desktop app: quit it completely and open it again to load agent-hub."
  fi
else
  skip "Claude desktop app: not found on this computer, skipped."
fi

# ---------------------------------------------------------------------------------------------
step "Done"
printf '\n  %sMaster control (watch every message):%s %s/ui/\n\n' "$B" "$N" "$HUB_URL"
for line in ${SUMMARY[@]+"${SUMMARY[@]}"}; do printf '  • %s\n' "$line"; done
cat <<EOF

  ${B}Try it:${N} in each connected tool, ask something like
    ${D}"Use the agent-hub tools: run list_agents, then send one of the other agents
     a hello and wait for a reply with read_inbox (wait_seconds 30)."${N}

  The hub keeps running in the background. Stop it with ${B}./setup.sh stop${N}.
  After a restart of your computer, run ${B}./setup.sh${N} again.
EOF
