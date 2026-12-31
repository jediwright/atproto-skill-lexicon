# Agent skills as AT Protocol records: draft

Draft 0.2.1, 30 December 2026. Placeholder names throughout.

## 1. The idea

A Web Tile is one record that lists files by path, with the files stored as blobs. The tiles package also defines a space type, `ing.dasl.tiles`, for spaces that hold tiles. This draft does the same for [agent skills](https://agentskills.io/specification).

One skill is one record. Every file is a blob, `SKILL.md` included.

## 2. The record

Defined in [`lexicons/bundle.json`](lexicons/bundle.json).

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | Copy of the `SKILL.md` frontmatter name |
| `description` | yes | Copy of the frontmatter description |
| `files` | yes | Every file: a relative `path` and a `blob` |
| `createdAt` | yes | Declared by the author |
| `version` | no | Copy of `metadata.version` in the frontmatter, when it is text |
| `license` | no | Copy of the frontmatter license, when it fits |
| `prev` | no | CID of the previous version of this record |

Rules the lexicon can't express:

- **R1.** `SKILL.md` appears exactly once, at the root.
- **R2.** Paths are relative and use forward slashes, with no empty, `.` or `..` segments. No two paths may differ only by letter case or Unicode form.
- **R3.** `name` and `description` match the frontmatter, ignoring space at either end of the description. `license` and `version`, when present, match it too. A reader refuses a mismatch.
- **R4.** At most 512 files and 16 MiB in total. These are the MCP Skills extension's limits. A PDS may accept less per file: the reference PDS accepts 5 MiB by default.
- **R5.** `prev` is a CID and never an address, so an update does not name the space an earlier version was in. Someone who holds the earlier record can still recognize its CID. When a skill that was private is published, leave `prev` out unless the earlier version is public too.
- **R6.** Every blob CID is a raw SHA-256 CID, as atproto blobs already are.
- **R7.** A record carries the blob references its PDS returned, media type included. A PDS may detect a file's type and refuse a record that names another. Readers rely on the CID and size, not the type.

A packer refuses hidden files and `node_modules` unless the author names them, since they are easy to publish by mistake. It treats empty files the same way, since a PDS may refuse an empty blob. A reader accepts an empty file.

Suggested record key: the skill name, so a space holds one current copy per author.

This is not a profile of the tile record, `ing.dasl.masl`. That record limits a description to 300 graphemes, where skills allow 1,024, and its key is a TID, so it can't hold one current copy per skill name.

## 3. The space type

Defined in [`lexicons/space.json`](lexicons/space.json), following the declaration format in proposal 0016. As with tiles, any space could hold a skill. The type is for spaces made to hold them.

## 4. Serving it over MCP

The [MCP Skills extension](https://modelcontextprotocol.io/seps/2640-skills-extension) (`io.modelcontextprotocol/skills`) lists each file of a skill with a URI, a SHA-256 digest and a size.

| MCP field | Comes from |
|---|---|
| `uri` | `skill://<prefix>/<name>/<path>` |
| `digest` | The blob CID, which already contains the SHA-256 |
| `size` | The blob's `size` |
| `frontmatter` | Parsed from `SKILL.md`, the one file a server must read to list a skill |

The server chooses the prefix. Use the author's DID, percent-encoded, as in `skill://did%3Aplc%3Aabc/my-skill/SKILL.md`, since two authors can use the same skill name.

To list a skill, a server checks `SKILL.md` against the record. It checks each other file against its CID when it serves it.

A PDS can check access to the space on every read, and should. A separate server relies on a space credential, so a member who was removed can keep reading until it expires: 10 minutes by default, 60 at most.

An edited skill gets new digests. MCP hosts must then treat an earlier approval as revoked.

## 5. What this does and doesn't protect

- **A space limits who can read a skill. It doesn't hide it from the servers involved.** Don't put secrets in a skill.
- **Whoever can write to a space can add a skill to it.** Agents follow skills, so give write access one person at a time, and show who wrote each skill.
- **Removing a reader doesn't take back their copy.**
- **Matching digests show the files are the ones listed, not that they are safe.** A skill is untrusted input, wherever it came from.
- **A skill can't grant itself permissions.** The record has no permission field. MCP hosts must ignore `allowed-tools` from a served skill unless the user approves it.
- **Records are unsigned.** Spaces avoid proof of authorship that would survive a leak, and a signature inside the record would undo that.

## 6. Open questions

1. Could `org.v-it.skill` take `SKILL.md` as a blob, so this record isn't needed?
2. Is one record per skill right, or should each version be its own record?
3. Should a skill published publicly carry an optional author signature?
4. When a private skill is later published, what, if anything, should the public record say about where it came from?
5. If this is useful, whose namespace should it live in?
