// A setting nothing reads is left over from something that is gone: the api carried the address of a dead Redis for
// weeks. Every name a service is given has to appear in that service's code. With no arguments this reads the config in
// the repo. A deploy also pipes in what is set on the live app: `flyctl secrets list --json | check-settings.mjs services/api`.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const configs = {
  'services/api': ['fly.canary.toml', 'fly.jams.toml'],
  'services/audio': ['wrangler.toml'],
  'services/moderation': ['fly.toml'],
  'services/processing': ['fly.toml'],
};
// read by a library, not by our own code
const outside = new Set(['LOGFIRE_WRITE_TOKEN']);

function source(directory) {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).map(entry => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return source(file);
    return /\.(zig|js|ts|py)$/.test(entry.name) ? readFileSync(path.join(root, file), 'utf8') : '';
  }).join('\n');
}

function unread(service, names) {
  const code = source(`${service}/src`);
  return names.filter(name => !outside.has(name) && !new RegExp(`(["']|\\benv\\.)${name}\\b`).test(code));
}

// the names in a toml file's `[env]` or `[vars]` table, and its bindings
function given(file) {
  let table = '';
  const names = [];
  for (const line of readFileSync(path.join(root, file), 'utf8').split('\n')) {
    table = line.match(/^\s*\[+([\w.]+)\]+/)?.[1] ?? table;
    const [, key, value] = line.match(/^\s*(\w+)\s*=\s*"?([^"]*)/) ?? [];
    if (key && (table === 'env' || table === 'vars')) names.push(key);
    if (key === 'binding' || (key === 'name' && table === 'durable_objects.bindings')) names.push(value);
  }
  return names;
}

const failures = [];
const [service] = process.argv.slice(2);
if (service) {
  if (!configs[service]) throw new Error(`unknown service ${service}`);
  const names = JSON.parse(readFileSync(0, 'utf8')).map(secret => secret.Name ?? secret.name);
  if (!names.length) throw new Error('no secrets on stdin');
  for (const name of unread(service, names)) failures.push(`${name} is set on the live app, and ${service} never reads it`);
} else {
  for (const [name, files] of Object.entries(configs)) {
    for (const file of files) {
      const names = given(`${name}/${file}`);
      if (!names.length) failures.push(`${name}/${file} gives no settings; did its format change?`);
      for (const setting of unread(name, names)) failures.push(`${name}/${file} sets ${setting}, and ${name} never reads it`);
    }
  }
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log('every setting has a reader');
