#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mcpEntry, pack, readBundle, unpack, verify, writeBundle } from './bundle.mjs';

const USAGE = `Usage:
  npm run skill -- check  <skill folder>
  npm run skill -- pack   <skill folder> <new bundle folder>
  npm run skill -- verify <bundle folder>
  npm run skill -- entry  <bundle folder> [prefix]
  npm run skill -- unpack <bundle folder> <new skill folder>`;

const [command, a, b] = process.argv.slice(2);
const summary = (r) => `${r.name}: ${r.files.length} file(s), ${r.files.reduce((n, f) => n + f.blob.size, 0)} bytes`;

const commands = {
  async check() {
    const { record } = await pack(a);
    const text = readFileSync(join(a, 'SKILL.md'), 'utf8');
    console.log(`OK ${summary(record)}, SKILL.md ${[...new Intl.Segmenter().segment(text)].length} graphemes`);
  },
  async pack() { const p = await pack(a); writeBundle(p, b); console.log(`Packed ${summary(p.record)}`); },
  async verify() { const { record, blobs } = readBundle(a); await verify(record, blobs); console.log(`OK ${summary(record)}`); },
  async entry() { const { record, blobs } = readBundle(a); console.log(JSON.stringify(await mcpEntry(record, blobs, b), null, 2)); },
  async unpack() { const { record, blobs } = readBundle(a); await unpack(record, blobs, b); console.log(`Unpacked ${summary(record)}`); },
};

if (!Object.hasOwn(commands, command ?? '') || !a || (['pack', 'unpack'].includes(command) && !b)) {
  console.error(USAGE);
  process.exitCode = 2;
} else {
  try { await commands[command](); } catch (e) { console.error(`FAILED: ${e.message}`); process.exitCode = 1; }
}
