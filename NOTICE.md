# Notices

Knowledge MCP is licensed under AGPL-3.0-only (see LICENSE).

Parts of it are adapted from [LearnHarness](https://github.com/amosblomqvist/learnharness) (AGPL-3.0-only, Copyright Amos Blomqvist and contributors), at v0.9.3:

| Here | Adapted from |
| --- | --- |
| `src/search.ts`: tokenizer, stop words and BM25 scoring | `src/core/proposition-candidates.ts` (`createPropositionCandidateSearch`) |
| `src/graph-files.ts`: ledger merge | `src/core/graph.ts` (`getGraph`) |
| `src/graph-files.ts`: graph format check | `src/store/graph-format.ts` (`assertGraphFormat`) |
| `src/graph-files.ts`: session shape of a saved chat (main after v0.9.3, #1745) | `src/core/session-kinds.ts` (`savedSessionKindBinding`, `sessionShapeOf`) |
| `src/graph-files.ts`: data-folder resolution and symlink refusal; `src/format.ts`: image stripping; `tests/mcp.protocol.ts`: tree-hash read-only check | [PR #1215](https://github.com/amosblomqvist/learnharness/pull/1215) by manyakaistha (`src/mcp/data-location.ts`, `src/mcp/paging.ts`, `tests/mcp-server.test.ts`) |

`THIRD-PARTY-LICENSES.txt` in the built package lists the bundled runtime dependencies (the MCP TypeScript SDK and its dependencies) with their licenses.
