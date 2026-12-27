import assert from "node:assert/strict";
import { test } from "node:test";
import { clientConfig, shellQuote } from "../src/contract.ts";
import { clean, fit, propositionLine, renderConcepts, renderOverview, renderSearch } from "../src/format.ts";
import { createGraphReader } from "../src/graph-files.ts";
import { checkConcepts, createSearch, topics } from "../src/search.ts";
import { makeDataDir, node, pt } from "./fixture.ts";

const graph = createGraphReader(makeDataDir()).read();
const search = createSearch(graph.propositions);

test("clean strips embedded images, collapses whitespace and truncates", () => {
	assert.equal(clean("see data:image/png;base64,QUJD== here"), "see [image] here");
	assert.equal(clean("a\n\n  b"), "a b");
	assert.equal(clean("x".repeat(50), 10), `${"x".repeat(9)}…`);
});

test("a proposition line names where it was learned", () => {
	assert.match(propositionLine(graph, graph.byId.get("n_race")!), /^\[n_race\] Vaccines pre-win the race: .* \(taught in "how vaccines work", 2026-11-03\)$/);
	assert.match(propositionLine(graph, graph.byId.get("n_lb")!), /practiced in "System Design", 2026-11-04/);
	assert.match(propositionLine(graph, graph.byId.get("n_antibody")!), /read in note "Biology fundamentals", 2026-11-05/);
});

test("a plugin practice session reads as practiced, a plugin teaching session as taught", () => {
	const chat = (id: string, shape: string) => ({ id, title: id, createdAt: "2026-12-27T00:00:00.000Z", messages: [], kind: "drill-kit:drill", version: 3, sessionKindBinding: { shape, recordKindId: "graph" } });
	const g = createGraphReader(makeDataDir({
		nodeLines: [node("n_a", "A", "From plugin practice", [pt("chat_p")]), node("n_b", "B", "From plugin teaching", [pt("chat_t")])],
		chainLines: [],
		chats: { chat_p: chat("chat_p", "practice"), chat_t: chat("chat_t", "teaching") },
	})).read();
	assert.match(propositionLine(g, g.byId.get("n_a")!), /practiced in "chat_p", 2026-12-27/);
	assert.match(propositionLine(g, g.byId.get("n_b")!), /taught in "chat_t", 2026-12-27/);
});

test("identical source labels are listed once", () => {
	const dir = makeDataDir({
		nodeLines: [node("n_dup", "Dup", "Imported twice", [pt("src_a"), pt("src_b")])],
		chainLines: [],
		sources: { src_a: { id: "src_a", filePath: "/a.md", importedAt: "2026-11-03T00:00:00Z" }, src_b: { id: "src_b", filePath: "/b.md", importedAt: "2026-11-03T09:00:00Z" } },
		organization: { placements: { src_a: { name: "Biology fundamentals" }, src_b: { name: "Biology fundamentals" } } },
	});
	const g = createGraphReader(dir).read();
	assert.match(propositionLine(g, g.byId.get("n_dup")!), /\(read in note "Biology fundamentals", 2026-11-03\)$/);
});

test("search results include one step of chains and the graph's freshness", () => {
	const hit = search("clonal expansion weeks")[0]!;
	assert.equal(hit.proposition.id, "n_clone");
	const text = renderSearch(graph, "clonal expansion weeks", [hit], 1);
	assert.match(text, /^1 of 1 matching propositions/);
	assert.match(text, /derives from: \[n_bind\]/);
	assert.match(text, /leads to: \[n_race\]/);
	assert.match(text, /Knowledge graph last changed /);
});

test("no hits says the topic is new to the user", () => {
	assert.match(renderSearch(graph, "quantum", [], 0), /^No propositions [\s\S]* treat the topic as new/);
});

test("fit drops the lowest-ranked blocks and says how many", () => {
	const blocks = Array.from({ length: 50 }, (_, i) => `${i} ${"y".repeat(100)}`);
	const text = fit("header", blocks, "footer", 1000);
	assert.ok(text.length <= 1000);
	assert.match(text, /\(\d+ lower-ranked results omitted to stay within size limits\)\nfooter$/);
	assert.ok(text.includes("\n0 "));
});

test("concept and overview renderings", () => {
	const concepts = renderConcepts(graph, checkConcepts(search, ["antibodies", "quantum"]));
	assert.match(concepts, /^1 of 2 concepts found/);
	assert.match(concepts, /NOT FOUND "quantum"/);
	const linked = renderConcepts(graph, checkConcepts(search, ["clonal expansion"]));
	assert.match(linked, /derives from: \[n_bind\][\s\S]*leads to: \[n_race\]/);
	assert.match(concepts, /not that they mastered it/);
	const overview = renderOverview(graph, topics(graph));
	assert.match(overview, /6 propositions and 2 reasoning chains \(0 of them link ideas from different topics\), learned in 2 tutoring sessions and 1 imported notes/);
	assert.match(overview, /Most connected ideas:\n- \[n_clone\] Clonal expansion takes one to two weeks \(2 links\)/);
	assert.match(overview, /- session "how vaccines work" \(2026-11-03\): 3 propositions; central: \[n_clone\] Clonal expansion/);
	assert.match(overview, /- session "System Design" \(2026-11-04\): 2 propositions\n/);
});

test("client config quotes paths with spaces for the shell and keeps JSON exact", () => {
	assert.equal(shellQuote("/a/b.mjs"), "/a/b.mjs");
	assert.equal(shellQuote("/Users/x/Application Support/it's"), `'/Users/x/Application Support/it'\\''s'`);
	const cfg = clientConfig("/p/Application Support/mcp-server.mjs", "/d/data");
	assert.equal(cfg.claudeCommand, `claude mcp add --scope user learnharness-knowledge -- node '/p/Application Support/mcp-server.mjs' --data /d/data`);
	assert.equal(cfg.piCommand, `pi mcp add learnharness-knowledge -- node '/p/Application Support/mcp-server.mjs' --data /d/data`);
	assert.equal(cfg.codexCommand, `codex mcp add learnharness-knowledge -- node '/p/Application Support/mcp-server.mjs' --data /d/data`);
	assert.deepEqual(JSON.parse(cfg.mcpServersJson), { mcpServers: { "learnharness-knowledge": { command: "node", args: ["/p/Application Support/mcp-server.mjs", "--data", "/d/data"] } } });
});
