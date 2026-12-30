// Pack an agent skill folder into one record plus content-addressed files,
// check it, map it to an MCP skills entry, and unpack it again. No network.
import { Lexicons, jsonToLex } from '@atproto/lexicon';
import { CID } from 'multiformats/cid';
import * as raw from 'multiformats/codecs/raw';
import { sha256 } from 'multiformats/hashes/sha2';
import { parse as parseYaml } from 'yaml';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const lexicon = JSON.parse(readFileSync(new URL('../lexicons/bundle.json', import.meta.url), 'utf8'));
const lexicons = new Lexicons([lexicon]);

export const NSID = lexicon.id;
export const MAX_FILES = 512;
export const MAX_BYTES = 16 * 1024 * 1024;
const IGNORED = new Set(['.DS_Store', '.git']);
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Every file under dir, as sorted relative paths. Links are refused, not followed. */
export function listFiles(dir, prefix = '') {
  const out = [];
  for (const e of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    if (IGNORED.has(e.name)) continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, rel));
    else if (e.isFile()) out.push(rel);
    else throw new Error(`Not a regular file: ${rel}`);
  }
  return out.sort();
}

export function isSafePath(p) {
  return typeof p === 'string' && p !== '' && !/[\\\u0000-\u001f]/.test(p) &&
    p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

export function frontmatter(bytes) {
  const m = Buffer.from(bytes).toString('utf8').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) throw new Error('SKILL.md has no YAML frontmatter');
  const fm = parseYaml(m[1]);
  if (typeof fm?.name !== 'string' || typeof fm?.description !== 'string') {
    throw new Error('SKILL.md frontmatter needs name and description');
  }
  return fm;
}

async function cidOf(bytes) {
  return CID.createV1(raw.code, await sha256.digest(bytes)).toString();
}

/** The SHA-256 a blob's CID already carries, in the form MCP uses. */
export function digestOf(cid) {
  const c = CID.parse(cid);
  if (c.code !== raw.code || c.multihash.code !== sha256.code) throw new Error(`Not a raw SHA-256 CID: ${cid}`);
  return 'sha256:' + Buffer.from(c.multihash.digest).toString('hex');
}

/** Checks that need only the record: the schema, then rules R1, R2 and R4. */
export function checkRecord(record) {
  lexicons.assertValidRecord(NSID, jsonToLex(record));
  if (!NAME.test(record.name)) throw new Error(`Invalid skill name: ${record.name}`);
  const paths = record.files.map((f) => f.path);
  for (const p of paths) if (!isSafePath(p)) throw new Error(`Unsafe path: ${JSON.stringify(p)}`);
  // Compared without case or Unicode form, since some file systems merge such names.
  const folded = paths.map((p) => p.normalize('NFC').toLowerCase());
  if (new Set(folded).size !== folded.length) throw new Error('Duplicate path');
  if (!paths.includes('SKILL.md')) throw new Error('SKILL.md is missing');
  if (paths.length > MAX_FILES) throw new Error(`More than ${MAX_FILES} files`);
  if (record.files.reduce((n, f) => n + f.blob.size, 0) > MAX_BYTES) throw new Error('Larger than 16 MiB');
  record.files.forEach((f) => digestOf(f.blob.ref.$link));
}

/** Checks a file's bytes against its entry in the record. */
export async function checkFile(file, bytes) {
  if (bytes.length !== file.blob.size) throw new Error(`Size mismatch: ${file.path}`);
  if ((await cidOf(bytes)) !== file.blob.ref.$link) throw new Error(`Content mismatch: ${file.path}`);
}

/** Full check. blobs is a Map of CID string to bytes. Returns the frontmatter. */
export async function verify(record, blobs) {
  checkRecord(record);
  for (const f of record.files) {
    const bytes = blobs.get(f.blob.ref.$link);
    if (!bytes) throw new Error(`Missing file content: ${f.path}`);
    await checkFile(f, bytes);
  }
  const fm = frontmatter(blobs.get(record.files.find((f) => f.path === 'SKILL.md').blob.ref.$link));
  if (fm.name !== record.name || fm.description.trim() !== record.description) {
    throw new Error('Record name or description does not match SKILL.md');
  }
  return fm;
}

export async function pack(dir, { createdAt = new Date().toISOString() } = {}) {
  const blobs = new Map();
  const files = [];
  for (const path of listFiles(dir)) {
    const bytes = readFileSync(join(dir, path));
    const cid = await cidOf(bytes);
    blobs.set(cid, bytes);
    files.push({
      path,
      blob: { $type: 'blob', ref: { $link: cid }, mimeType: 'application/octet-stream', size: bytes.length },
    });
  }
  if (!files.some((f) => f.path === 'SKILL.md')) throw new Error('SKILL.md is missing');
  const fm = frontmatter(readFileSync(join(dir, 'SKILL.md')));
  const record = { $type: NSID, name: fm.name, description: fm.description.trim(), files, createdAt };
  await verify(record, blobs);
  return { record, blobs };
}

/** The entry an MCP server would return from skills/list or skills/get. */
export async function mcpEntry(record, blobs, prefix = '') {
  const fm = await verify(record, blobs);
  const base = `skill://${prefix ? prefix + '/' : ''}${record.name}`;
  const uri = (p) => `${base}/${p.split('/').map(encodeURIComponent).join('/')}`;
  return {
    uri: uri('SKILL.md'),
    frontmatter: fm,
    resources: record.files.map((f) => ({ uri: uri(f.path), digest: digestOf(f.blob.ref.$link), size: f.blob.size })),
  };
}

export async function unpack(record, blobs, dest) {
  await verify(record, blobs);
  if (existsSync(dest)) throw new Error(`Refusing to write into an existing path: ${dest}`);
  for (const f of record.files) {
    const target = join(dest, ...f.path.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, blobs.get(f.blob.ref.$link), { flag: 'wx' });
  }
}

// A bundle on disk is record.json plus blobs/<cid>.
export function writeBundle({ record, blobs }, dest) {
  if (existsSync(dest)) throw new Error(`Refusing to write into an existing path: ${dest}`);
  mkdirSync(join(dest, 'blobs'), { recursive: true });
  writeFileSync(join(dest, 'record.json'), JSON.stringify(record, null, 2) + '\n');
  for (const [cid, bytes] of blobs) writeFileSync(join(dest, 'blobs', cid), bytes);
}

export function readBundle(dir) {
  const record = JSON.parse(readFileSync(join(dir, 'record.json'), 'utf8'));
  checkRecord(record); // before any value from the record is used as a file name
  const blobs = new Map();
  for (const f of record.files) {
    const cid = f.blob.ref.$link;
    const path = join(dir, 'blobs', cid);
    if (existsSync(path)) blobs.set(cid, readFileSync(path));
  }
  return { record, blobs };
}

