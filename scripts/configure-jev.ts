/** Run interactively: bun run configure:jev. Never reads a key from command arguments. */
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, chmod, lstat } from 'node:fs/promises';
import { emitKeypressEvents } from 'node:readline';

const provider = process.argv[2] ?? 'jev';
if (!['jev', 'haiku'].includes(provider)) throw new Error('Choose jev or haiku');
const variable = provider === 'jev' ? 'TYPESAFE_API_KEY' : 'ANTHROPIC_API_KEY';
const label = provider === 'jev' ? 'TypeSafe/Jev' : 'Anthropic/Haiku';

if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run this command in your own interactive terminal');
execFileSync('git', ['check-ignore', '-q', '.env.local']);
try { if ((await lstat('.env.local')).isSymbolicLink()) throw new Error('Refusing symlink .env.local'); }
catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
process.stdout.write(`Paste your ${label} API key (hidden), then press Enter: `);
emitKeypressEvents(process.stdin);
process.stdin.setRawMode(true);
let key = '';
try {
  key = await new Promise<string>((resolve, reject) => {
    let value = '';
    const listener = (text: string, info: { name?: string; ctrl?: boolean }) => {
      if (info.ctrl && info.name === 'c') { process.stdin.off('keypress', listener); reject(new Error('Cancelled')); }
      else if (info.name === 'return') { process.stdin.off('keypress', listener); resolve(value); }
      else if (info.name === 'backspace') value = value.slice(0, -1);
      else if (text && !info.ctrl) value += text;
    };
    process.stdin.on('keypress', listener);
    process.stdin.resume();
  });
} finally { process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); }
if (!/^[A-Za-z0-9_.\-]+$/.test(key)) throw new Error('Invalid key characters; file was not changed');
let existing = '';
try {
  await chmod('.env.local', 0o600);
  existing = await readFile('.env.local', 'utf8');
} catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
const lines = existing.split('\n').filter(line => !new RegExp(`^\\s*(?:export\\s+)?${variable}\\s*=`).test(line));
await writeFile('.env.local', `${lines.join('\n').trimEnd()}\n${variable}=${key}\n`, { mode: 0o600 });
await chmod('.env.local', 0o600);
key = '';
console.log(`Saved ${variable} to ignored .env.local (owner-only permissions).`);
