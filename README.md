# atproto-skill-lexicon

A draft AT Protocol record for agent skills, modeled on [Web Tiles](https://webtil.es): one record lists every file in the skill, and every file is a blob, `SKILL.md` included. The aim is a skill that can live in an [atproto space](https://github.com/bluesky-social/proposals/tree/main/0016-permissioned-data) and be served to an agent over MCP.

It started from a question by [@ngerakines.me](https://bsky.app/profile/ngerakines.me) on Bluesky, asking for a lexicon like webtiles but for agent skills. This is my sketch of an answer. It is not affiliated with that project or endorsed by it.

## Status

Early draft, open for feedback. The `example.temp.*` names are placeholders, not a namespace I am claiming. Nothing here should be published to a real repo yet.

**Tested, offline:** packing a skill, checking it, mapping it to an MCP skills entry, and unpacking it byte for byte.

**Tested on a local network, with a separate script:** saving skills to a space on Bluesky's reference PDS software, reading them from a member's account on a second PDS, being refused as a non-member, and listing and verifying them with the official MCP client library.

I also tried it locally on a second, independent PDS implementation: saving skills to a space and reading them from a member's account.

**Not tested:** a hosted PDS and a finished MCP host. This tool has no network code, so it can't publish yet.

## What's here

| Path | What it is |
|---|---|
| [`SPEC.md`](SPEC.md) | The record, its rules, the MCP mapping, trust limits and open questions |
| [`lexicons/bundle.json`](lexicons/bundle.json) | The skill record |
| [`lexicons/space.json`](lexicons/space.json) | A space type for skills |
| [`src/`](src/) | The pack, verify, entry and unpack tool. It makes no network requests |
| [`test/`](test/) | Tests, with a small example skill |

## Try it

Needs Node 22 or later.

```
npm ci
npm test
npm run skill -- check  path/to/my-skill
npm run skill -- pack   path/to/my-skill out/my-skill
npm run skill -- entry  out/my-skill did:plc:example
npm run skill -- unpack out/my-skill out/copy
```

`check` and `pack` list every file they include. They refuse hidden files, such as `.env`, and `node_modules`. They also refuse empty files, such as a bare `__init__.py`, because some PDSs won't store them. A one-line comment in the file is enough. To include a hidden or empty file on purpose, name it: `--allow .example`. `check` also prints the length of `SKILL.md`, for comparison with records that hold it as text.

To replace an earlier version, pass its record CID to `pack` with `--prev`.

If you write the record to a PDS yourself, first pass it through `withUploadedBlobs()` with the references `uploadBlob` returned. See rule R7 in [`SPEC.md`](SPEC.md).

`package.json` sets `zod` to 4.6.7. The version `@atproto/lexicon` asks for has a known memory-exhaustion issue ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)). Remove the override once `@atproto/lexicon` moves to a fixed version.

## Why not `org.v-it.skill`?

[vit](https://github.com/solpbc/vit) already has a skill record, and one shared record would be better than two. The difference that matters here is that vit holds `SKILL.md` as text, limited to 15,000 graphemes, with at most 16 other files. Many skills fit, but some don't. If vit could also take `SKILL.md` as a blob, I would rather see that than a second lexicon.

## Feedback

Open an issue. The most useful answers are to the open questions at the end of [`SPEC.md`](SPEC.md).

## Related

Part of a wider set of work on governed boundaries between systems: see the [Seam Stack blueprint](https://github.com/jediwright/seam-stack/blob/main/BLUEPRINT.md).

[Governed Crossing](https://github.com/jediwright/governedcrossing) is another draft AT Protocol lexicon of mine. It records when content leaves a person's own system for shared infrastructure, and who authorized it. This repo does not depend on it.

---

MIT License · Built with AI-collaborative methods · Intellectual direction and authorial responsibility: Jedi Wright · [Systems of Thought](https://www.systemsofthought.com/) · UX Minds, LLC
