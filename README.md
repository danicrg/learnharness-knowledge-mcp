# Knowledge MCP

A [LearnHarness](https://github.com/amosblomqvist/learnharness) community plugin that lets Claude Code, Claude Desktop, pi and other [MCP](https://modelcontextprotocol.io) clients read your LearnHarness knowledge graph, so their explanations build on what you already know.

It is strictly read-only. The bundled MCP server reads the graph files LearnHarness already keeps in its data folder and writes nothing, anywhere. It runs over stdio, so it opens no network port, and it works while the app is closed.

## What the assistant gets

| Tool | What it does |
| --- | --- |
| `search_knowledge(query, limit)` | Ranked propositions about a topic (BM25 over names, statements and other phrasings), each with where you learned it, plus one step of reasoning chains |
| `get_propositions(ids, depth)` | Full records for proposition ids, with propositions linked within 0 to 2 chain steps |
| `check_concepts(concepts)` | For each prerequisite phrase, the matching propositions or NOT FOUND |
| `knowledge_overview()` | Totals and the sessions and notes your graph was built from |

The server also sends instructions asking the assistant to look up your knowledge before explaining a technical concept, to build on what you hold, and to say which prerequisites it did not find. A match means you met an idea, not that you mastered it: LearnHarness's graph records exposure, not understanding.

Every result is capped at about 12,000 characters and states when the graph last changed.

Matching is lexical: BM25 over each proposition's name, statement and other phrasings, with question words ("how", "why", "work") dropped from queries, word endings folded only onto words the graph already uses ("networking" to "network", "SSRIs" to "SSRI"), hyphenated words also matched joined ("Wi-Fi" as "wifi"), and the session or note title counted toward a card that already matches on its own text. A result is strong when it matches at least two topic words or a third of them; when nothing is strong, the server says the topic looks new, lists at most three weak matches labeled with the word they share, and names the query words no card uses. A proposition can still match on a shared word in another sense ("memory cells" and a cell's epigenetic "memory"); the results show each statement so the assistant can judge, and in testing it did. Ideas worded differently from the query are reached through the reasoning-chain lines and `check_concepts`, not search.

In headless `claude -p` runs, set `MCP_CONNECTION_NONBLOCKING=0` so Claude Code waits for the server before the first turn; without it the first turn can start before the tools are connected. Interactive sessions are not affected.

## Install

1. In LearnHarness 0.9.3 or later, install the plugin (Settings → Plugins) and enable it.
2. Open its settings page. It shows how many propositions it can see and the exact command for your machine.
3. Copy the command into your client. For Claude Code:

   ```sh
   claude mcp add --scope user learnharness-knowledge -- node "<plugins>/knowledge-mcp/dist/mcp-server.mjs" --data "<LearnHarness data folder>"
   ```

   pi and Codex take the same form: `pi mcp add learnharness-knowledge -- node …` and `codex mcp add learnharness-knowledge -- node …`. For Claude Desktop, Cursor and others, merge the `mcpServers` block from the settings page into the client's config.

   The server works with any MCP client over stdio. How often an assistant looks you up depends on how much of the server's instructions the client shows the model; the first sentence carries the trigger, since some clients (pi) show only that line.

The server needs Node.js 20 or later on your PATH. Without `--data` it uses `LH_DATA_DIR`, then the desktop app's default data folder.

## Prior art

[LearnHarness PR #1215](https://github.com/amosblomqvist/learnharness/pull/1215) proposes a broader read-only MCP server in the app itself (sessions, results, sources and graph, with stdio and loopback HTTP). This plugin is narrower and works today without an app change: it focuses on tailoring explanations, with ranked search, chain context, a prerequisite check and assistant instructions. See NOTICE.md for code adapted from LearnHarness and from that PR.

## Development

```sh
npm install
npm run sdk          # type-only plugin API from a LearnHarness checkout (LH_CHECKOUT, default ../learnharness)
npm run typecheck
npm test             # ledger reading, retrieval, formatting, read-only guarantee
npm run test:mcp     # builds, then drives dist/mcp-server.mjs with the official MCP client over stdio
npm run install:local -- "<LearnHarness data folder>/plugins"
```

LearnHarness has no plugin hot reload: restart the app after reinstalling.

## License

AGPL-3.0-only. See LICENSE and NOTICE.md.

## Releasing

`npm run build`, then `node scripts/release.mjs` builds `release/knowledge-mcp-<version>.zip` from `dist/`, checks it against the catalog's ZIP rules, installs the ZIP into a throwaway LearnHarness profile (standalone server from `LH_CHECKOUT`), checks that the plugin activates, that its backend and installed MCP server answer, and that it survives a restart, then deletes the profile. Add `--screenshot out.png` (with `PLAYWRIGHT_DIR` set) to capture the settings page. Then tag `v<version>` and publish a GitHub release with that ZIP as its only asset.

## Benchmarks

`npx tsx scripts/bench.ts --data <data folder> --calls <calls.json>` spawns the built server over stdio, times each call and breaks each result down into proposition text, reasoning-chain lines and source labels. It reads only and makes no model calls. On a graph of 386 propositions and 185 chains (Apple Silicon laptop): start-up and handshake take about 58 ms, the first call (load and index) about 26 ms, and later calls about 2 ms. A search result is about 1,000 to 1,300 tokens, of which 47 to 69% is proposition text, 18 to 37% chain links and 9 to 14% source labels.

Retrieval and answers were checked in Claude Code on a held-out set of 40 questions written blind to the search code, with labeled relevant propositions: 22 on topics the graph covers, 8 on new topics with useful prerequisites in the graph, and 10 on topics it does not cover. Answers were graded blind (0 to 3 for building on what the user knows, 1 to 5 for quality). When it looked the user up, the released search built on their knowledge at 2.5 on covered topics and 2.7 on adjacent ones (an earlier strict coverage floor: 2.0 and 0.3), and adjacent-topic answers scored 5.0 for quality against 4.25 without the server. On uncovered topics no answer claimed knowledge the user lacks; a lookup there costs about 7 seconds. With the released instructions Claude Code looked the user up on 27 of 30 covered or adjacent questions; it most often skips advice-style questions. The remaining error is occasional "you haven't covered X" claims for ideas a proposition words differently.
