/** Works out which agent this MCP server speaks for, registering it on the hub if needed. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { HubError, type HubClient } from './hub-client.ts';

export interface IdentityConfig {
  /** A token from POST /agents. Wins over everything else. */
  token?: string;
  /** Agent name to register (or reuse a cached token for). */
  name?: string;
  description?: string;
  /** Where a registered agent's token is cached. */
  tokenFile?: string;
}

export function defaultTokenFile(name: string): string {
  return join(homedir(), '.agent-hub', 'tokens', `${name}.token`);
}

/** Returns a function that resolves the agent token once, on first use. */
export function agentTokenResolver(hub: HubClient, cfg: IdentityConfig): (() => Promise<string>) | undefined {
  if (!cfg.token && !cfg.name) return undefined;
  let pending: Promise<string> | undefined;
  return () => {
    pending ??= resolve(hub, cfg).catch((err) => {
      pending = undefined; // let a later call retry, e.g. once the hub is up
      throw err;
    });
    return pending;
  };
}

async function resolve(hub: HubClient, cfg: IdentityConfig): Promise<string> {
  if (cfg.token) return cfg.token;
  const name = cfg.name!;
  const file = cfg.tokenFile ?? defaultTokenFile(name);
  const cached = await readFile(file, 'utf8').then((s) => s.trim(), () => '');
  if (cached) {
    try {
      await hub.request('GET', '/me', { token: cached });
      return cached;
    } catch (err) {
      // 401: the agent was removed on the hub, so register again below.
      if (!(err instanceof HubError && err.status === 401)) throw err;
    }
  }
  try {
    const r = await hub.request<{ token: string }>('POST', '/agents', {
      body: { name, description: cfg.description },
    });
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    await writeFile(file, r.token + '\n', { mode: 0o600 });
    return r.token;
  } catch (err) {
    if (err instanceof HubError && err.status === 409) {
      throw new HubError(409, `the agent name "${name}" is already registered on the hub and no valid token for it is cached at ${file}. Set HUB_TOKEN to its token, or pick another AGENT_NAME.`);
    }
    throw err;
  }
}
