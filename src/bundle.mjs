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

const isPrivate = (p) => p.split('/').some((s) => s.startsWith('.') || s === 'node_modules');

/**
 * Every file under dir, as sorted relative paths. Links are refused, not followed.
 * Hidden files and node_modules are refused too, since they are easy to publish by
 * mistake. Name a hidden file in allow to include it on purpose.
 */
export function listFiles(dir, { allow = [] } = {}) {
  const files = walk(dir);
  const blocked = files.filter((p) => isPrivate(p) && !allow.includes(p));
  if (blocked.length) {
    const more = blocked.length > 5 ? ` and ${blocked.length - 5} more` : '';
    throw new Error(`Hidden or dependency files found: ${blocked.slice(0, 5).join(', ')}${more}. Remove them, or allow each one by name`);
  }
  return files;
}

function walk(dir, prefix = '') {
  const out = [];
  for (const e of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    if (IGNORED.has(e.name)) continue;
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(dir, rel));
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

/** Checks SKILL.md against the record. The only file a server needs to list a skill. */
export async function checkSkillMd(record, bytes) {
  checkRecord(record);
  await checkFile(record.files.find((f) => f.path === 'SKILL.md'), bytes);
  const fm = frontmatter(bytes);
  if (fm.name !== record.name || fm.description.trim() !== record.description) {
    throw new Error('Record name or description does not match SKILL.md');
  }
  const copies = copiedFields(fm);
  for (const k of ['license', 'version']) {
    if (record[k] !== undefined && record[k] !== copies[k]) throw new Error(`Record ${k} does not match SKILL.md`);
  }
  return fm;
}

// Copied only when the author wrote text that fits the record. A version such as
// 1.10 without quotes is a number in YAML and would lose its zero, so it is left out.
function copiedFields(fm) {
  const text = (v, max) => (typeof v === 'string' && v !== '' && Buffer.byteLength(v) <= max ? v : undefined);
  const out = { license: text(fm.license, 256), version: text(fm.metadata?.version, 64) };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

/** Full check. blobs is a Map of CID string to bytes. Returns the frontmatter. */
export async function verify(record, blobs) {
  checkRecord(record);
  for (const f of record.files) {
    const bytes = blobs.get(f.blob.ref.$link);
    if (!bytes) throw new Error(`Missing file content: ${f.path}`);
    await checkFile(f, bytes);
  }
  return checkSkillMd(record, blobs.get(record.files.find((f) => f.path === 'SKILL.md').blob.ref.$link));
}

/**
 * Empty files are refused unless named in allow, since some PDSs refuse them.
 * prev is the CID of the record this one replaces, as the PDS reported it.
 */
export async function pack(dir, { createdAt = new Date().toISOString(), allow = [], prev } = {}) {
  const blobs = new Map();
  const files = [];
  const empty = [];
  for (const path of listFiles(dir, { allow })) {
    const bytes = readFileSync(join(dir, path));
    if (!bytes.length && !allow.includes(path)) empty.push(path);
    const cid = await cidOf(bytes);
    blobs.set(cid, bytes);
    files.push({
      path,
      blob: { $type: 'blob', ref: { $link: cid }, mimeType: 'application/octet-stream', size: bytes.length },
    });
  }
  if (empty.length) {
    const more = empty.length > 5 ? ` and ${empty.length - 5} more` : '';
    throw new Error(`Empty files found: ${empty.slice(0, 5).join(', ')}${more}. Some PDSs refuse them. Add a line to each, remove them, or allow each one by name`);
  }
  if (!files.some((f) => f.path === 'SKILL.md')) throw new Error('SKILL.md is missing');
  const fm = frontmatter(readFileSync(join(dir, 'SKILL.md')));
  const record = { $type: NSID, name: fm.name, description: fm.description.trim(), files, ...copiedFields(fm), createdAt };
  if (prev) record.prev = { $link: CID.parse(prev).toString() };
  await verify(record, blobs);
  return { record, blobs };
}

/**
 * Returns the record with the blob references a PDS gave back from uploadBlob.
 * A PDS may detect a file's type and refuse a record that names another one, so
 * use this before writing the record. uploaded is a Map of CID string to reference.
 */
export function withUploadedBlobs(record, uploaded) {
  const files = record.files.map((f) => {
    const cid = f.blob.ref.$link;
    const got = uploaded.get(cid);
    if (!got) throw new Error(`Not uploaded: ${f.path}`);
    const gotCid = typeof got.ref === 'string' ? got.ref : got.ref?.$link ?? String(got.ref);
    if (gotCid !== cid || got.size !== f.blob.size) throw new Error(`Upload does not match: ${f.path}`);
    return { ...f, blob: { $type: 'blob', ref: { $link: cid }, mimeType: got.mimeType, size: got.size } };
  });
  const out = { ...record, files };
  checkRecord(out);
  return out;
}

/**
 * The entry an MCP server would return from skills/list or skills/get. Needs only
 * SKILL.md. Check every other file with checkFile when it is read. Use the author's
 * DID as the prefix, so that two authors can share a skill name.
 */
export async function mcpEntry(record, skillMd, prefix = '') {
  const fm = await checkSkillMd(record, skillMd);
  const base = ['skill:/', ...prefix.split('/').filter(Boolean).map(encodeURIComponent), record.name].join('/');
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

