import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkFormat, createGraphReader, GraphReadError, mergeLedger, parseJsonl, resolveDataDir, sessionShapeOfRecord } from "../src/graph-files.ts";
import { chain, makeDataDir, node, NODES, pt, touchLater } from "./fixture.ts";

test("merges repeated node lines: first line defines, later lines add phrasings and provenance", () => {
	const { propositions } = mergeLedger([
		node("n_a", "A", "First statement", [pt("chat_1", "m1")], ["alias one"]),
		node("n_a", "A renamed", "Second statement", [pt("chat_1", "m1"), pt("chat_2", "m9")], ["alias one", "alias two"]),
		node("n_a", "A", "First statement", [pt("chat_3")]),
	], []);
	assert.equal(propositions.length, 1);
	const [a] = propositions;
	assert.equal(a!.name, "A");
	assert.equal(a!.statement, "First statement");
	assert.deepEqual(a!.aliases, ["alias one", "Second statement", "alias two"]);
	assert.deepEqual(a!.provenance, [pt("chat_1", "m1"), pt("chat_2", "m9"), pt("chat_3")]);
});

test("merges chains by premise set and conclusion, in any premise order", () => {
	const nodes = ["n_a", "n_b", "n_c"].map((id) => node(id, id, id));
	const { chains } = mergeLedger(nodes, [
		chain("c_1", ["n_a", "n_b"], "n_c", [pt("chat_1")]),
		chain("c_2", ["n_b", "n_a"], "n_c", [pt("chat_2")]),
		chain("c_3", ["n_a"], "n_c"),
	]);
	assert.equal(chains.length, 2);
	assert.equal(chains[0]!.id, "c_1");
	assert.deepEqual(chains[0]!.provenance, [pt("chat_1"), pt("chat_2")]);
});

test("drops chains whose endpoints no longer exist", () => {
	const { chains } = mergeLedger([node("n_a", "a", "a")], [chain("c_1", ["n_a"], "n_gone"), chain("c_2", ["n_gone"], "n_a")]);
	assert.deepEqual(chains, []);
});

test("skips blank, malformed and wrongly shaped lines", () => {
	const lines = parseJsonl(`${JSON.stringify(NODES[0])}\n\n{not json\n${JSON.stringify({ id: "n_x", name: 3 })}\n["array"]\n`);
	assert.equal(lines.length, 3);
	assert.equal(mergeLedger(lines, []).propositions.length, 1);
});

test("format check: missing and corrupt read as version 1, a newer version is refused", () => {
	assert.doesNotThrow(() => checkFormat(null));
	assert.doesNotThrow(() => checkFormat("{oops"));
	assert.doesNotThrow(() => checkFormat(JSON.stringify({ version: 1 })));
	assert.throws(() => checkFormat(JSON.stringify({ version: 2 })), (e: unknown) => e instanceof GraphReadError && e.code === "format-newer" && /version 2/.test(e.message));
});

test("reads a data folder and resolves sources to titles", () => {
	const graph = createGraphReader(makeDataDir()).read();
	assert.equal(graph.propositions.length, NODES.length);
	assert.equal(graph.chains.length, 2);
	assert.deepEqual(graph.sources.get("chat_vax"), { id: "chat_vax", kind: "session", title: "how vaccines work", date: "2026-11-03T04:20:53.382Z", sessionKind: "teach", sessionShape: "teaching" });
	assert.equal(graph.sources.get("chat_sys")!.sessionKind, "practice");
	assert.equal(graph.sources.get("chat_sys")!.sessionShape, "practice");
	assert.deepEqual(graph.sources.get("src_bio"), { id: "src_bio", kind: "note", title: "Biology fundamentals", date: "2026-11-05T00:00:00.000Z" });
	assert.match(graph.lastChange!, /^\d{4}-\d{2}-\d{2}T/);
});

test("plugin session kinds read their shape from the saved binding, like LearnHarness savedSessionKindBinding", () => {
	const bound = (shape: unknown, extra: Record<string, unknown> = {}) => ({ kind: "drill-kit:drill", version: 3, sessionKindBinding: { shape, recordKindId: "graph", ...extra } });
	assert.equal(sessionShapeOfRecord(bound("practice")), "practice");
	assert.equal(sessionShapeOfRecord(bound("teaching")), "teaching");
	assert.equal(sessionShapeOfRecord(bound("free", { recordKindId: undefined })), "free");
	assert.equal(sessionShapeOfRecord(bound("practice", { lifecycle: "selected" })), "practice");
	// Invalid or legacy bindings fall back to the native mapping (a plugin kind reads as teaching).
	assert.equal(sessionShapeOfRecord({ ...bound("practice"), version: 2 }), "teaching");
	assert.equal(sessionShapeOfRecord(bound("quiz")), "teaching");
	assert.equal(sessionShapeOfRecord(bound("free", { lifecycle: "selected" })), "teaching");
	assert.equal(sessionShapeOfRecord(bound("practice", { recordKindId: "Not A Kind" })), "teaching");
	assert.equal(sessionShapeOfRecord({ kind: "practice", version: 3, sessionKindBinding: { shape: "teaching" } }), "practice");
	assert.equal(sessionShapeOfRecord({}), "teaching");

	const dir = makeDataDir({
		nodeLines: [node("n_drill", "Drilled", "Learned in a plugin practice session", [pt("chat_drill")])],
		chainLines: [],
		chats: { chat_drill: { id: "chat_drill", title: "Drills", createdAt: "2026-12-27T00:00:00.000Z", messages: [], ...bound("practice") } },
	});
	const source = createGraphReader(dir).read().sources.get("chat_drill");
	assert.deepEqual(source, { id: "chat_drill", kind: "session", title: "Drills", date: "2026-12-27T00:00:00.000Z", sessionKind: "drill-kit:drill", sessionShape: "practice" });
});

test("a note without a display name falls back to its path; a deleted source is labeled honestly", () => {
	const dir = makeDataDir({ organization: {}, nodeLines: [...NODES, node("n_orphan", "Orphan", "From a deleted chat", [pt("chat_deleted")])] });
	const graph = createGraphReader(dir).read();
	assert.equal(graph.sources.get("src_bio")!.title, "/notes/bio.md");
	assert.deepEqual(graph.sources.get("chat_deleted"), { id: "chat_deleted", kind: "unknown", title: "a deleted session or note" });
});

test("a newer graph format is refused at read time", () => {
	assert.throws(() => createGraphReader(makeDataDir({ format: { version: 9 } })).read(), (e: unknown) => e instanceof GraphReadError && e.code === "format-newer");
});

test("no graph folder yet reads as an empty graph", () => {
	const graph = createGraphReader(makeDataDir({ graph: false })).read();
	assert.equal(graph.propositions.length, 0);
	assert.equal(graph.lastChange, null);
});

test("returns the cached graph until a file changes, then re-reads", () => {
	const dir = makeDataDir();
	const reader = createGraphReader(dir);
	const first = reader.read();
	assert.equal(reader.read(), first);
	fs.appendFileSync(path.join(dir, "graph", "nodes.jsonl"), JSON.stringify(node("n_new", "New", "A new idea")) + "\n");
	const second = reader.read();
	assert.notEqual(second, first);
	assert.equal(second.propositions.length, NODES.length + 1);
});

test("a renamed session is picked up without a ledger change", () => {
	const dir = makeDataDir();
	const reader = createGraphReader(dir);
	assert.equal(reader.read().sources.get("chat_vax")!.title, "how vaccines work");
	const file = path.join(dir, "chats", "chat_vax.json");
	fs.writeFileSync(file, JSON.stringify({ id: "chat_vax", title: "Vaccines, renamed", createdAt: "2026-11-03T04:20:53.382Z" }));
	touchLater(file);
	assert.equal(reader.read().sources.get("chat_vax")!.title, "Vaccines, renamed");
});

test("symlinked graph files are not followed", () => {
	const dir = makeDataDir();
	const outside = makeDataDir({ nodeLines: [node("n_secret", "Secret", "Should not be read")] });
	const nodes = path.join(dir, "graph", "nodes.jsonl");
	fs.rmSync(nodes);
	fs.symlinkSync(path.join(outside, "graph", "nodes.jsonl"), nodes);
	assert.equal(createGraphReader(dir).read().propositions.length, 0);
});

test("resolveDataDir: explicit path, env fallback, missing and symlinked folders", () => {
	const dir = makeDataDir();
	assert.equal(resolveDataDir(dir, {}), dir);
	assert.equal(resolveDataDir(undefined, { LH_DATA_DIR: dir }), dir);
	assert.throws(() => resolveDataDir(path.join(dir, "nope"), {}), (e: unknown) => e instanceof GraphReadError && e.code === "data-missing");
	const link = `${dir}-link`;
	fs.symlinkSync(dir, link);
	assert.throws(() => resolveDataDir(link, {}), (e: unknown) => e instanceof GraphReadError && e.code === "data-unsafe");
});
