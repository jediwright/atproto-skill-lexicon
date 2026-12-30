import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRecord, listFiles, mcpEntry, pack, readBundle, unpack, verify, writeBundle } from '../src/bundle.mjs';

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
  const entry = await mcpEntry(record, blobs, 'alice');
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

test('unpack will not write into an existing folder', async () => {
  const { record, blobs } = await packed();
  await assert.rejects(unpack(record, blobs, temp()), /existing path/);
});
