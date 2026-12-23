import assert from "node:assert/strict";
import { test } from "node:test";
import { createGraphReader } from "../src/graph-files.ts";
import { checkConcepts, chainIndex, createSearch, crossTopicChains, degrees, expand, fold, queryWords, topics, words } from "../src/search.ts";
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
