import assert from "node:assert/strict";
import { test } from "node:test";
import { createGraphReader } from "../src/graph-files.ts";
import { checkConcepts, chainIndex, createGraphSearch, createSearch, crossTopicChains, degrees, expand, fold, queryWords, SEARCH_COVERAGE_FLOOR, sourceTitles, tiers, topics, words } from "../src/search.ts";
import { renderWeak } from "../src/format.ts";
import { pt } from "./fixture.ts";
import { makeDataDir, node } from "./fixture.ts";

const graph = createGraphReader(makeDataDir()).read();
const search = createSearch(graph.propositions);

test("tokenizer drops stop words and folds plurals conservatively", () => {
	assert.deepEqual(words("How do the antibodies and caches work?"), ["how", "antibody", "cache", "work"]);
	assert.equal(fold("classes"), "class");
	assert.equal(fold("virus"), "virus");
	assert.equal(fold("analysis"), "analysis");
	assert.equal(fold("gas"), "gas");
	assert.equal(fold("h2s"), "h2s");
});

test("BM25 ranks the proposition about the query first", () => {
	assert.equal(search("how do vaccines win the race")[0]!.proposition.id, "n_race");
	assert.equal(search("load balancer")[0]!.proposition.id, "n_lb");
	assert.equal(search("antibodies")[0]!.proposition.id, "n_antibody");
});

test("empty and stop-word-only queries return nothing", () => {
	assert.deepEqual(search(""), []);
	assert.deepEqual(search("the of and"), []);
	assert.deepEqual(search("quantum chromodynamics"), []);
});

test("an alias that matched is reported", () => {
	const s = createSearch([node("n_x", "Gradient descent", "Step against the gradient.", undefined, ["Steepest descent minimizes a loss"])]);
	assert.equal(s("minimizes loss")[0]!.matchedAlias, "Steepest descent minimizes a loss");
	assert.equal(s("gradient")[0]!.matchedAlias, undefined);
});

test("chain neighborhood: what a proposition derives from and leads to", () => {
	const around = chainIndex(graph).around("n_clone");
	assert.deepEqual(around.from.map((c) => c.id), ["c_bind"]);
	assert.deepEqual(around.to.map((c) => c.id), ["c_race"]);
	assert.equal(chainIndex(graph), chainIndex(graph));
});

test("expand walks chains to the requested depth, excluding the start", () => {
	assert.deepEqual(expand(graph, ["n_race"], 0), []);
	assert.deepEqual(expand(graph, ["n_race"], 1), ["n_clone"]);
	assert.deepEqual(expand(graph, ["n_race"], 2), ["n_clone", "n_bind"]);
	assert.deepEqual(expand(graph, ["n_lb"], 2), []);
});

test("check_concepts separates found from not found", () => {
	const results = checkConcepts(search, ["antibodies", "load balancers", "quantum entanglement", "clonal expansion"]);
	assert.deepEqual(results.map((r) => r.found), [true, true, false, true]);
	assert.equal(results[0]!.matches[0]!.proposition.id, "n_antibody");
	assert.ok(results.every((r) => r.matches.length <= 3));
});

test("a single shared common word is not enough to count a concept as found", () => {
	const [r] = checkConcepts(search, ["virus taxonomy classification"]);
	assert.equal(r!.found, false);
});

test("topics count propositions per source, largest first", () => {
	assert.deepEqual(topics(graph).map((t) => [t.title, t.kind, t.propositions]), [
		["how vaccines work", "session", 3],
		["System Design", "session", 2],
		["Biology fundamentals", "note", 1],
	]);
});

test("degrees count chain links; central ideas and cross-topic chains", () => {
	assert.deepEqual(Object.fromEntries(degrees(graph)), { n_clone: 2, n_race: 1, n_bind: 1 });
	assert.deepEqual(topics(graph)[0]!.central, [{ id: "n_clone", links: 2 }, { id: "n_bind", links: 1 }, { id: "n_race", links: 1 }]);
	assert.equal(crossTopicChains(graph), 0);
	const g = createGraphReader(makeDataDir({ chainLines: [{ id: "c_x", premises: ["n_lb"], conclusion: "n_race", createdAt: "2026-11-03T00:00:00Z", provenance: [] }] })).read();
	assert.equal(crossTopicChains(g), 1);
});

test("question framing is not part of the topic", () => {
	assert.deepEqual(queryWords("How does a load balancer work?"), ["load", "balancer"]);
	assert.deepEqual(queryWords("Why is the cache different from the replica?"), ["cache", "replica"]);
	// "works" in a card ("recognition works through binding") must not pull it into every how-it-works question.
	const search = createSearch(graph.propositions);
	assert.deepEqual(search("How does a load balancer work?").map((h) => h.proposition.id), ["n_lb"]);
	assert.deepEqual(search("how does it work"), []);
});

test("an unfamiliar topic sharing one incidental word returns nothing", () => {
	const search = createSearch(graph.propositions);
	// Only "requests" overlaps (1 of 4 topic words), below the coverage floor.
	assert.deepEqual(search("mortgage amortization payment requests"), []);
	// Two of four words overlap: kept.
	assert.deepEqual(search("load balancer mortgage amortization").map((h) => h.proposition.id), ["n_lb"]);
});

test("a session's title words count toward its cards' coverage", () => {
	const wifi = { chat_wifi: { id: "chat_wifi", title: "How does wifi work", createdAt: "2026-11-03T00:00:00Z", updatedAt: "2026-11-03T00:00:00Z", messages: [] } };
	const g = createGraphReader(makeDataDir({ chats: wifi, nodeLines: [node("n_ap", "Wireless access point", "An access point bridges radio clients onto the wired LAN.", [pt("chat_wifi")])] })).read();
	assert.deepEqual(sourceTitles(g)(g.byId.get("n_ap")!), ["How does wifi work"]);
	// Without titles "wifi" is in no card; with them, the card covers 2 of 2 topic words.
	assert.deepEqual(createSearch(g.propositions)("wifi router"), []);
	const hit = createGraphSearch(g, SEARCH_COVERAGE_FLOOR)("wifi access")[0]!;
	assert.equal(hit.proposition.id, "n_ap");
	assert.deepEqual(hit.matched.sort(), ["access", "wifi"]);
	// A title alone never matches: the card's own text must match a query word too.
	assert.deepEqual(createGraphSearch(g)("wifi"), []);
	// Title words add coverage, not score: the card that names wifi itself ranks first.
	const both = createGraphSearch(createGraphReader(makeDataDir({ chats: wifi, nodeLines: [
		node("n_ap", "Wireless access point", "Bridges radio clients.", [pt("chat_wifi")]),
		node("n_ssid", "Wifi network names", "A wifi network is named by its SSID.", [pt("chat_wifi")]),
	] })).read());
	assert.equal(both("wifi")[0]!.proposition.id, "n_ssid");
});

test("-ing and -ed fold onto base words the graph uses, and nothing else", () => {
	const props = [node("n_net", "Hierarchical network", "Routers encode a network as a tree."), node("n_str", "Strings", "A string of beads.")];
	const s = createSearch(props, { inflections: true });
	assert.equal(s("networking")[0]?.proposition.id, "n_net");
	assert.equal(s("encoded")[0]?.proposition.id, "n_net"); // "-ed" to the "-e" base
	assert.equal(s("string")[0]?.proposition.id, "n_str"); // never "str"
	assert.deepEqual(createSearch(props)("networking"), []);
});

test("hyphenated compounds also match written joined", () => {
	const props = [node("n_wifi", "Shared radio medium", "Wi-Fi clients share one radio channel.")];
	assert.equal(createSearch(props, { compounds: true })("wifi")[0]?.proposition.id, "n_wifi");
	assert.equal(createSearch(props, { compounds: true })("Wi-Fi channel")[0]?.coverage, 1);
	assert.deepEqual(createSearch(props)("wifi"), []);
});

test("with no strong match, a few weak matches are shown and labeled as possibly unrelated", () => {
	const s = createGraphSearch(graph);
	const { strong, weak } = tiers(s("mortgage amortization payment requests"));
	assert.equal(strong.length, 0);
	assert.deepEqual(weak.map((h) => h.proposition.id), ["n_lb"]);
	const text = renderWeak(graph, "mortgage amortization payment requests", weak);
	assert.match(text, /^No strong match for "mortgage amortization payment requests"[\s\S]*treat the topic as new[\s\S]*\[n_lb\][\s\S]*shares only: request/);
	assert.match(renderWeak(graph, "quantum chromodynamics", []), /^No propositions in the user's knowledge graph match/);
});

test("leftover plurals and -ism fold onto words the graph uses", () => {
	const props = [node("n_s", "SSRI", "An SSRI blocks reuptake."), node("n_p", "Tensor parallel", "Split each microbatch across parallel GPUs.")];
	const s = createSearch(props, { inflections: true, compounds: true });
	assert.equal(s("SSRIs")[0]?.proposition.id, "n_s");
	assert.equal(s("parallelism")[0]?.proposition.id, "n_p");
	assert.equal(s("micro-batches")[0]?.proposition.id, "n_p");
	assert.deepEqual(words("Newton's law"), ["newton", "law"]);
});

test("a long padded query keeps cards that match two of its words", () => {
	const s = createSearch([node("n_x", "Lactic fermentation", "Bacteria make lactic acid.")]);
	// 2 of 6 topic words is under the coverage floor, but two matched words make it strong.
	assert.equal(tiers(s("sourdough starter lactic bacteria crumb crust")).strong.length, 1);
});
