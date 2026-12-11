// Adds (or replaces) one MCP server entry in a JSON config file that has an "mcpServers" object,
// such as ~/.gemini/settings.json or claude_desktop_config.json. Everything else in the file is kept.
//
//   node scripts/add-mcp-entry.mjs <config-file> <server-name> '<entry as JSON>'
//
// Exit codes: 0 written, 1 bad arguments, 2 the file exists but isn't JSON we can safely rewrite.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const [file, name, entryJson] = process.argv.slice(2);
if (!file || !name || !entryJson) {
  console.error('usage: add-mcp-entry.mjs <config-file> <server-name> <entry-json>');
  process.exit(1);
}
const entry = JSON.parse(entryJson);

let config = {};
if (existsSync(file)) {
  const text = readFileSync(file, 'utf8');
  if (text.trim()) {
    try {
      config = JSON.parse(text);
    } catch {
      console.error(`${file} isn't plain JSON (it may have comments), so it was left alone.`);
      process.exit(2);
    }
  }
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    console.error(`${file} doesn't hold a JSON object, so it was left alone.`);
    process.exit(2);
  }
}

const before = JSON.stringify(config.mcpServers?.[name]);
if (before === JSON.stringify(entry)) {
  console.log('unchanged');
  process.exit(0);
}

if (existsSync(file)) copyFileSync(file, `${file}.bak`);
config.mcpServers = { ...(config.mcpServers ?? {}), [name]: entry };
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
console.log(before === undefined ? 'added' : 'updated');
