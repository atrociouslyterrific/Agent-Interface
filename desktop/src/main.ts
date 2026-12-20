/**
 * Agent Hub desktop app: starts the hub, shows master control in a window, and connects the AI
 * tools on this computer (Claude Code, Gemini CLI, the Claude desktop app) with one click.
 */
import { app, BrowserWindow, ipcMain, shell, dialog, Menu } from 'electron';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../../src/store.ts';
import { createHub } from '../../src/server.ts';
import { loadLoginShellPath, findNode, toolStatuses, connectTool, type ToolId, type McpLauncher } from './tools.ts';

const PORT = Number(process.env.HUB_PORT ?? 4000);
const HUB_URL = `http://127.0.0.1:${PORT}`;

type HubState =
  | { kind: 'starting' }
  | { kind: 'own'; url: string; db: string } // this app started it
  | { kind: 'external'; url: string } // a hub (e.g. from setup.sh) was already running
  | { kind: 'error'; message: string };

let hubState: HubState = { kind: 'starting' };
let stopHub: (() => void) | undefined;
let win: BrowserWindow | undefined;

/** Where the app's own files live: inside the package once built, next to build/ in development. */
function resourcesDir(): string {
  return app.isPackaged ? process.resourcesPath : join(__dirname, 'resources');
}

async function hubIsUp(): Promise<boolean> {
  try {
    const r = await fetch(`${HUB_URL}/health`, { signal: AbortSignal.timeout(1500) });
    return ((await r.json()) as { ok?: boolean }).ok === true;
  } catch {
    return false;
  }
}

async function startHub(): Promise<HubState> {
  if (await hubIsUp()) return { kind: 'external', url: HUB_URL };
  const dataDir = join(app.getPath('userData'), 'data');
  mkdirSync(dataDir, { recursive: true });
  const db = join(dataDir, 'hub.db');
  const store = new Store(db);
  const server = createHub({
    store,
    adminToken: process.env.HUB_ADMIN_TOKEN || undefined,
    staticDir: join(resourcesDir(), 'public'),
  });
  return new Promise((resolve) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      store.close();
      resolve({
        kind: 'error',
        message:
          err.code === 'EADDRINUSE'
            ? `Another program is already using port ${PORT}, so the hub can't start. Close that program and open Agent Hub again.`
            : `The hub couldn't start: ${err.message}`,
      });
    });
    server.listen(PORT, '127.0.0.1', () => {
      stopHub = () => {
        server.close();
        server.closeAllConnections();
        store.close();
      };
      resolve({ kind: 'own', url: HUB_URL, db });
    });
  });
}

/**
 * How AI tools start the MCP server: this app's own program, run as plain Node.js
 * (ELECTRON_RUN_AS_NODE), on a copy of the server kept in a folder that never moves.
 * So the user needs no Node.js install of their own.
 */
async function mcpLauncher(): Promise<McpLauncher> {
  const script = join(app.getPath('userData'), 'mcp-server.mjs');
  copyFileSync(join(resourcesDir(), 'mcp-server.mjs'), script);
  const appImage = process.env.APPIMAGE;
  if (appImage) {
    // An AppImage's own files sit in a temporary mount that changes every launch, and starting the
    // AppImage itself for each AI tool is slow. Use the computer's Node.js when it has one.
    const node = await findNode();
    if (node) return { command: node, script, hubUrl: HUB_URL, usesNode: true };
    return { command: appImage, script, hubUrl: HUB_URL };
  }
  return { command: process.execPath, script, hubUrl: HUB_URL };
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 760,
    minHeight: 500,
    title: 'Agent Hub',
    backgroundColor: '#f6f6f4',
    icon: join(resourcesDir(), 'icon.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  win.loadFile(join(__dirname, 'ui', 'index.html'));
  // Links to the docs or the web open in the normal browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => (win = undefined));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
        { role: 'fileMenu' },
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
      ]),
    );
    // Tools are looked up with the terminal's PATH, which takes a moment to read.
    const ready = loadLoginShellPath().then(mcpLauncher);

    ipcMain.handle('hub:state', () => hubState);
    ipcMain.handle('tools:status', async () => {
      return toolStatuses(await ready);
    });
    ipcMain.handle('tools:connect', async (_e, id: ToolId) => {
      return connectTool(id, await ready);
    });
    ipcMain.handle('open:external', (_e, url: string) => {
      if (/^https?:/.test(url)) shell.openExternal(url);
    });

    hubState = await startHub();
    createWindow();
    if (hubState.kind === 'error') dialog.showErrorBox('Agent Hub', hubState.message);
  });

  // Closing the window quits the app (and the hub with it), on every system.
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => stopHub?.());
}
