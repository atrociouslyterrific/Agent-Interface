// Bundles the app into build/: the Electron main process (with the hub inside it), the window,
// and a single-file copy of the MCP server that AI tools run. Then `npm run dist` packages build/.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(here, 'build');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'resources'), { recursive: true });

if (!existsSync(join(root, 'mcp-server', 'node_modules', '@modelcontextprotocol'))) {
  console.log('installing the MCP server packages…');
  execSync('npm ci --ignore-scripts --no-audit --no-fund', { cwd: join(root, 'mcp-server'), stdio: 'inherit' });
}

const common = { bundle: true, platform: 'node', target: 'node22', logLevel: 'warning', legalComments: 'none' };
await build({ ...common, entryPoints: [join(here, 'src', 'main.ts')], outfile: join(out, 'main.cjs'), format: 'cjs', external: ['electron'] });
await build({ ...common, entryPoints: [join(here, 'src', 'preload.ts')], outfile: join(out, 'preload.cjs'), format: 'cjs', external: ['electron'] });
await build({
  ...common,
  entryPoints: [join(root, 'mcp-server', 'src', 'main.ts')],
  outfile: join(out, 'resources', 'mcp-server.mjs'),
  format: 'esm',
  // Some of the MCP SDK's dependencies are CommonJS and call require().
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
cpSync(join(here, 'ui'), join(out, 'ui'), { recursive: true });
cpSync(join(root, 'public'), join(out, 'resources', 'public'), { recursive: true });
cpSync(join(here, 'assets', 'icon.png'), join(out, 'resources', 'icon.png'));
console.log('built desktop/build/');
