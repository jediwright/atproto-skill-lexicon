import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRecord, checkSkillMd, listFiles, mcpEntry, pack, readBundle, unpack, verify, withUploadedBlobs, writeBundle } from '../src/bundle.mjs';

const SKILL = fileURLToPath(new URL('./fixtures/hello-skill', import.meta.url));
const temp = () => mkdtempSync(join(tmpdir(), 'skill-'));
const packed = () => pack(SKILL, { createdAt: '2026-01-01T00:00:00.000Z' });
const withFile = (r, path) => ({ ...r, files: [...r.files, { ...r.files.find((f) => f.path !== 'SKILL.md'), path }] });

test('a skill survives pack, write, read and unpack byte for byte', async () => {
  const dir = temp();
  writeBundle(await packed(), join(dir, 'bundle'));
  const { record, blobs } = readBundle(join(dir, 'bundle'));
  await unpack(record, blobs, join(dir, 'skill'));
  assert.deepEqual(listFiles(join(dir, 'skill')), listFiles(SKILL));
  for (const f of listFiles(SKILL)) assert.deepEqual(readFileSync(join(dir, 'skill', f)), readFileSync(join(SKILL, f)));
});

test('the MCP entry lists every file, with digests that match the bytes', async () => {
  const { record, blobs } = await packed();
  const entry = await mcpEntry(record, readFileSync(join(SKILL, 'SKILL.md')), 'alice');
  assert.equal(entry.uri, 'skill://alice/hello-skill/SKILL.md');
  assert.equal(entry.resources.length, listFiles(SKILL).length);
  for (const r of entry.resources) {
    const bytes = readFileSync(join(SKILL, r.uri.replace('skill://alice/hello-skill/', '')));
    assert.equal(r.digest, 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
    assert.equal(r.size, bytes.length);
  }
});

test('changed content is refused', async () => {
  const { record, blobs } = await packed();
  const [cid, bytes] = [...blobs][0];
  const changed = Buffer.from(bytes);
  changed[0] ^= 1;
  await assert.rejects(verify(record, new Map(blobs).set(cid, changed)), /Content mismatch/);
});

test('missing content is refused', async () => {
  const { record } = await packed();
  await assert.rejects(verify(record, new Map()), /Missing file content/);
});

test('a description that differs from SKILL.md is refused', async () => {
  const { record, blobs } = await packed();
  await assert.rejects(verify({ ...record, description: 'Something else' }, blobs), /does not match SKILL.md/);
});

for (const path of ['../evil', '/etc/evil', 'a/../../evil', 'a\\evil', './evil', 'a//evil']) {
  test(`unsafe path is refused: ${path}`, async () => {
    const { record } = await packed();
    assert.throws(() => checkRecord(withFile(record, path)), /Unsafe path/);
  });
}

test('paths that differ only by case are refused', async () => {
  const { record } = await packed();
  assert.throws(() => checkRecord(withFile(record, 'skill.md')), /Duplicate path/);
});

test('a record without SKILL.md is refused', async () => {
  const { record } = await packed();
  assert.throws(() => checkRecord({ ...record, files: record.files.filter((f) => f.path !== 'SKILL.md') }), /SKILL.md is missing/);
});

test('a record that breaks the lexicon is refused', async () => {
  const { record } = await packed();
  const { createdAt, ...rest } = record;
  assert.throws(() => checkRecord(rest), /createdAt/);
});

test('a skill over 16 MiB is refused', async () => {
  const dir = join(temp(), 's');
  mkdirSync(dir);
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: big\ndescription: Big.\n---\n');
  for (const n of ['a', 'b']) writeFileSync(join(dir, n), Buffer.alloc(9 * 1024 * 1024, n));
  await assert.rejects(pack(dir), /16 MiB/);
});

test('symbolic links are refused', async () => {
  const dir = join(temp(), 's');
  mkdirSync(dir);
  symlinkSync('/etc/hosts', join(dir, 'link'));
  assert.throws(() => listFiles(dir), /Not a regular file/);
});

const skillWith = (files, extra = '') => {
  const dir = join(temp(), 's');
  mkdirSync(dir);
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: s\ndescription: Test.\n${extra}---\n`);
  for (const [p, v] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), v);
  }
  return dir;
};

for (const p of ['.env', 'references/.env', '.config/key', 'node_modules/x/i.js']) {
  test(`a file that is easy to publish by mistake is refused: ${p}`, async () => {
    await assert.rejects(pack(skillWith({ [p]: 'x' })), (e) => e.message.includes(p));
  });
}

test('a hidden file can be allowed by name, and only that one', async () => {
  const dir = skillWith({ '.keep': 'x' });
  const { record } = await pack(dir, { allow: ['.keep'] });
  assert.deepEqual(record.files.map((f) => f.path), ['.keep', 'SKILL.md']);
  writeFileSync(join(dir, '.env'), 'x');
  await assert.rejects(pack(dir, { allow: ['.keep'] }), /\.env/);
});

test('empty files are refused, and each can be allowed by name', async () => {
  const dir = skillWith({ '__init__.py': '', 'lib/__init__.py': '' });
  await assert.rejects(pack(dir), /Empty files found: __init__\.py, lib\/__init__\.py/);
  await assert.rejects(pack(dir, { allow: ['__init__.py'] }), /Empty files found: lib\/__init__\.py/);
  const { record, blobs } = await pack(dir, { allow: ['__init__.py', 'lib/__init__.py'] });
  await verify(record, blobs);
});

const uploads = (record, change = {}) =>
  new Map(record.files.map((f) => [f.blob.ref.$link, { ...f.blob, mimeType: 'image/png', ...change }]));

test('the type a PDS returns for an upload replaces ours', async () => {
  const { record, blobs } = await packed();
  const out = withUploadedBlobs(record, uploads(record));
  assert.ok(out.files.every((f) => f.blob.mimeType === 'image/png'));
  assert.equal(record.files[0].blob.mimeType, 'application/octet-stream');
  await verify(out, blobs);
});

test('an upload that is missing, or has another CID or size, is refused', async () => {
  const { record } = await packed();
  assert.throws(() => withUploadedBlobs(record, new Map()), /Not uploaded/);
  assert.throws(() => withUploadedBlobs(record, uploads(record, { size: 1 })), /does not match/);
  assert.throws(() => withUploadedBlobs(record, uploads(record, { ref: { $link: 'other' } })), /does not match/);
});

test('an MCP entry refuses a changed SKILL.md', async () => {
  const { record } = await packed();
  const bytes = Buffer.from(readFileSync(join(SKILL, 'SKILL.md')));
  bytes[bytes.length - 1] ^= 1;
  await assert.rejects(mcpEntry(record, bytes), /Content mismatch/);
});

test('a DID prefix is percent-encoded', async () => {
  const { record } = await packed();
  const { uri } = await mcpEntry(record, readFileSync(join(SKILL, 'SKILL.md')), 'did:plc:abc');
  assert.equal(uri, 'skill://did%3Aplc%3Aabc/hello-skill/SKILL.md');
});

test('license, version and prev are filled in, and copies must match', async () => {
  const dir = skillWith({}, 'license: MIT\nmetadata:\n  version: "1.10"\n');
  const prev = (await packed()).record.files[0].blob.ref.$link;
  const { record } = await pack(dir, { prev });
  assert.equal(record.license, 'MIT');
  assert.equal(record.version, '1.10');
  assert.deepEqual(record.prev, { $link: prev });
  const md = readFileSync(join(dir, 'SKILL.md'));
  await assert.rejects(checkSkillMd({ ...record, license: 'GPL-3.0' }, md), /license does not match/);
  await assert.rejects(checkSkillMd({ ...record, version: '2' }, md), /version does not match/);
});

test('an unquoted number version, or a license too long for the record, is left out', async () => {
  const { record } = await pack(skillWith({}, `license: ${'x'.repeat(300)}\nmetadata:\n  version: 1.10\n`));
  assert.equal('license' in record, false);
  assert.equal('version' in record, false);
});

test('unpack will not write into an existing folder', async () => {
  const { record, blobs } = await packed();
  await assert.rejects(unpack(record, blobs, temp()), /existing path/);
});
