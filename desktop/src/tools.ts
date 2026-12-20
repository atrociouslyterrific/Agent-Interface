/** Finding and connecting the AI tools on this computer. Mirrors what setup.sh does, without a terminal. */
import { execFile } from 'node:child_process';
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export type ToolId = 'claude-code' | 'gemini-cli' | 'claude-desktop';

export interface McpLauncher {
  /** Program the AI tool runs: this app's own executable. */
  command: string;
  /** The MCP server script, at a path that doesn't change between app launches. */
  script: string;
  hubUrl: string;
  /** command is a Node.js install rather than this app. */
  usesNode?: boolean;
}

export interface ToolStatus {
  id: ToolId;
  name: string;
  installed: boolean;
  /** An agent-hub entry exists in the tool's settings. */
  connected: boolean;
  /** That entry points at this copy of the app (false if setup.sh or an older copy wrote it). */
  connectedHere: boolean;
  /** One plain sentence for the user. */
  detail: string;
  /** What to tell the user after connecting. */
  nextStep: string;
  installUrl: string;
}

export interface ConnectResult {
  ok: boolean;
  message: string;
}

const SERVER_NAME = 'agent-hub';
const home = homedir();

/**
 * Apps opened from a desktop menu don't get the PATH that a terminal has (nvm, ~/.local/bin,
 * npm global folders), so `claude` and `gemini` wouldn't be found. Ask the login shell for it.
 */
export async function loadLoginShellPath(): Promise<void> {
  const extra = [join(home, '.local', 'bin'), join(home, '.claude', 'local'), join(home, '.npm-global', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'];
  if (process.platform !== 'win32') {
    const sh = process.env.SHELL || '/bin/bash';
    const out = await run(sh, ['-ilc', 'printf "__PATH__%s__PATH__" "$PATH"'], 8000).catch(() => '');
    const m = /__PATH__(.*)__PATH__/.exec(out);
    if (m) extra.unshift(...m[1].split(':'));
  } else {
    const appData = process.env.APPDATA;
    if (appData) extra.push(join(appData, 'npm'));
  }
  const parts = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const p of extra) if (p && !parts.includes(p)) parts.push(p);
  process.env.PATH = parts.join(delimiter);
}

function which(cmd: string): string | undefined {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = join(dir, cmd + ext);
      try {
        if (!statSync(file).isFile()) continue;
        if (process.platform !== 'win32') accessSync(file, constants.X_OK);
        return file;
      } catch {
        /* keep looking */
      }
    }
  }
  return undefined;
}

/** The computer's own Node.js, if it has version 20 or newer. */
export async function findNode(): Promise<string | undefined> {
  const node = which('node');
  if (!node) return undefined;
  const v = await run(node, ['-p', 'process.versions.node'], 5000).catch(() => '0');
  return Number(v.split('.')[0]) >= 20 ? node : undefined;
}

function run(cmd: string, args: string[], timeoutMs = 30000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, env: process.env, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || stdout || err.message).trim()));
      else resolve(stdout);
    });
  });
}

function claudeDesktopConfig(): string {
  if (process.platform === 'darwin') return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (process.platform === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
  return join(home, '.config', 'Claude', 'claude_desktop_config.json');
}
const geminiConfig = () => join(home, '.gemini', 'settings.json');
const claudeCodeConfig = () => join(home, '.claude.json');

function entry(l: McpLauncher, agentName: string, description: string) {
  return {
    command: l.command,
    args: [l.script],
    env: { ...(l.usesNode ? {} : { ELECTRON_RUN_AS_NODE: '1' }), AGENT_NAME: agentName, AGENT_DESCRIPTION: description, HUB_URL: l.hubUrl },
  };
}

function readJson(file: string): Record<string, any> | undefined {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

function existingEntry(file: string): { command?: string; args?: string[] } | undefined {
  return readJson(file)?.mcpServers?.[SERVER_NAME];
}

/** Adds or replaces the agent-hub entry in a JSON file with an "mcpServers" object, keeping everything else. */
export function writeMcpEntry(file: string, value: object): ConnectResult {
  let config: Record<string, any> = {};
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8');
    if (text.trim()) {
      const parsed = readJson(file);
      if (!parsed) return { ok: false, message: `${file} isn't plain JSON (it may have comments), so it was left alone. Add agent-hub to it by hand.` };
      config = parsed;
    }
    copyFileSync(file, `${file}.bak`);
  }
  config.mcpServers = { ...(config.mcpServers ?? {}), [SERVER_NAME]: value };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  return { ok: true, message: 'saved' };
}

interface ToolDef {
  id: ToolId;
  name: string;
  agentName: string;
  installUrl: string;
  nextStep: string;
  installed(): boolean;
  configFile(): string;
  connect(l: McpLauncher): Promise<ConnectResult>;
}

const TOOLS: ToolDef[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    agentName: 'claude-code',
    installUrl: 'https://code.claude.com/docs/en/setup',
    nextStep: 'Start claude in any folder (restart it if it was open), then type /mcp to see agent-hub.',
    installed: () => !!which('claude'),
    configFile: claudeCodeConfig,
    async connect(l) {
      const bin = which('claude');
      if (!bin) return { ok: false, message: 'Claude Code isn\'t installed (no "claude" command found).' };
      const json = JSON.stringify({ type: 'stdio', ...entry(l, 'claude-code', 'Claude Code') });
      if (/\.(cmd|bat)$/i.test(bin)) {
        // Windows batch launchers mangle JSON arguments, so write the user-level setting directly.
        return writeMcpEntry(claudeCodeConfig(), JSON.parse(json));
      }
      await run(bin, ['mcp', 'remove', '--scope', 'user', SERVER_NAME]).catch(() => '');
      await run(bin, ['mcp', 'add-json', '--scope', 'user', SERVER_NAME, json]);
      return { ok: true, message: 'saved' };
    },
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    agentName: 'gemini-cli',
    installUrl: 'https://github.com/google-gemini/gemini-cli#quick-install',
    nextStep: 'Start gemini in a folder (restart it if it was open), say yes when it asks to trust the folder, then type /mcp.',
    installed: () => !!which('gemini') || existsSync(join(home, '.gemini')),
    configFile: geminiConfig,
    connect: async (l) => writeMcpEntry(geminiConfig(), entry(l, 'gemini-cli', 'Gemini CLI')),
  },
  {
    id: 'claude-desktop',
    name: 'Claude desktop app',
    agentName: 'claude-desktop',
    installUrl: 'https://claude.ai/download',
    nextStep: 'Quit the Claude desktop app completely and open it again to load agent-hub.',
    installed: () => existsSync(dirname(claudeDesktopConfig())),
    configFile: claudeDesktopConfig,
    connect: async (l) => writeMcpEntry(claudeDesktopConfig(), entry(l, 'claude-desktop', 'Claude desktop app')),
  },
];

export function toolStatuses(l: McpLauncher): ToolStatus[] {
  return TOOLS.map((t) => {
    const installed = t.installed();
    const e = existingEntry(t.configFile());
    const connected = !!e;
    const connectedHere = !!e && e.command === l.command && e.args?.[0] === l.script;
    let detail: string;
    if (!installed) detail = `Not found on this computer.`;
    else if (connectedHere) detail = `Connected. It joins the hub as the agent "${t.agentName}".`;
    else if (connected) detail = 'Connected through the terminal setup. Click Connect to switch it to this app.';
    else detail = 'Found, not connected yet.';
    return { id: t.id, name: t.name, installed, connected, connectedHere, detail, nextStep: t.nextStep, installUrl: t.installUrl };
  });
}

export async function connectTool(id: ToolId, l: McpLauncher): Promise<ConnectResult> {
  const t = TOOLS.find((x) => x.id === id);
  if (!t) return { ok: false, message: 'Unknown tool.' };
  try {
    const r = await t.connect(l);
    return r.ok ? { ok: true, message: `Next: ${t.nextStep}` } : r;
  } catch (err) {
    return { ok: false, message: `Couldn't connect ${t.name}: ${(err as Error).message}` };
  }
}
