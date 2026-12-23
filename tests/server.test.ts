import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { activate } from "../src/backend.ts";
import type { KnowledgeInfo } from "../src/contract.ts";
import { MAX_CHARS } from "../src/format.ts";
import { createKnowledgeServer, INSTRUCTIONS } from "../src/server.ts";
import { makeDataDir, node, treeState } from "./fixture.ts";

async function connect(dataDir: string) {
	const server = createKnowledgeServer({ dataDir });
	const client = new Client({ name: "test", version: "0" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(a), client.connect(b)]);
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const result = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ type: string; text: string }> };
		return { isError: result.isError === true, text: result.content[0]!.text };
	};
	return { client, call, close: () => client.close() };
}

const EVERY_CALL: Array<[string, Record<string, unknown>]> = [
	["knowledge_overview", {}],
	["search_knowledge", { query: "vaccine race", limit: 3 }],
	["get_propositions", { ids: ["n_race", "n_missing"], depth: 2 }],
	["check_concepts", { concepts: ["antibodies", "quantum"] }],
];

test("lists four read-only tools and sends the instructions", async () => {
	const { client, close } = await connect(makeDataDir());
	const { tools } = await client.listTools();
	assert.deepEqual(tools.map((t) => t.name).sort(), ["check_concepts", "get_propositions", "knowledge_overview", "search_knowledge"]);
	assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true && t.annotations?.destructiveHint === false));
	assert.equal(client.getInstructions(), INSTRUCTIONS);
	await close();
});

test("every tool answers on the fixture", async () => {
	const { call, close } = await connect(makeDataDir());
	for (const [name, args] of EVERY_CALL) {
		const r = await call(name, args);
		assert.equal(r.isError, false, `${name}: ${r.text}`);
		assert.ok(r.text.length > 0 && r.text.length <= MAX_CHARS, name);
	}
	const props = await call("get_propositions", { ids: ["n_race", "n_missing"], depth: 2 });
	assert.match(props.text, /^Not found: n_missing/);
	assert.match(props.text, /Related within 2 steps:[\s\S]*\[n_clone\][\s\S]*\[n_bind\]/);
	await close();
});

test("input limits are enforced", async () => {
	const { call, close } = await connect(makeDataDir());
	assert.equal((await call("search_knowledge", { query: "x", limit: 26 })).isError, true);
	assert.equal((await call("get_propositions", { ids: ["../../etc/passwd"] })).isError, true);
	assert.equal((await call("get_propositions", { ids: Array.from({ length: 26 }, (_, i) => `n_${i}`) })).isError, true);
	assert.equal((await call("check_concepts", { concepts: Array.from({ length: 21 }, () => "a") })).isError, true);
	await close();
});

test("a large graph stays under the size cap", async () => {
	const many = Array.from({ length: 300 }, (_, i) => node(`n_${i}`, `Vaccine fact ${i}`, `Vaccine statement ${i} ${"detail ".repeat(80)}`));
	const { call, close } = await connect(makeDataDir({ nodeLines: many, chainLines: [] }));
	const r = await call("search_knowledge", { query: "vaccine", limit: 25 });
	assert.ok(r.text.length <= MAX_CHARS);
	assert.match(r.text, /lower-ranked results omitted/);
	assert.ok((await call("knowledge_overview")).text.length <= MAX_CHARS);
	await close();
});

test("results follow the files: a new proposition appears on the next call", async () => {
	const dir = makeDataDir();
	const { call, close } = await connect(dir);
	assert.match((await call("search_knowledge", { query: "photosynthesis" })).text, /^No propositions/);
	fs.appendFileSync(path.join(dir, "graph", "nodes.jsonl"), JSON.stringify(node("n_photo", "Photosynthesis", "Plants turn light into sugar.")) + "\n");
	assert.match((await call("search_knowledge", { query: "photosynthesis" })).text, /\[n_photo\]/);
	await close();
});

test("errors are messages for the model, without paths", async () => {
	const { call, close } = await connect(makeDataDir({ format: { version: 7 } }));
	const r = await call("knowledge_overview");
	assert.equal(r.isError, true);
	assert.match(r.text, /format version 7.*Update the Knowledge MCP plugin/);
	assert.doesNotMatch(r.text, /\/tmp|\/var|knowledge-mcp-/);
	await close();
});

test("read-only: a full session leaves every file's bytes, size, mode and mtime unchanged", async () => {
	const dir = makeDataDir();
	const before = treeState(dir);
	const { client, call, close } = await connect(dir);
	await client.listTools();
	for (const [name, args] of EVERY_CALL) await call(name, args);
	await close();
	assert.equal(treeState(dir), before);
});

test("backend info reports counts and a ready-to-paste command, and writes nothing", async () => {
	const dir = makeDataDir();
	const before = treeState(dir);
	const handlers = new Map<string, (input: unknown) => unknown>();
	const ctx = {
		directory: "/Users/me/Application Support/LearnHarness/data/plugins/knowledge-mcp/dist",
		learning: { directory: dir },
		handle: (name: string, fn: (input: unknown) => unknown) => { handlers.set(name, fn); return () => handlers.delete(name); },
		cleanup: () => {},
	};
	activate(ctx as never);
	const info = await handlers.get("info")!(undefined) as KnowledgeInfo;
	assert.equal(info.ok, true);
	if (info.ok) assert.deepEqual([info.propositions, info.chains], [6, 2]);
	assert.equal(info.serverPath, path.join(ctx.directory, "mcp-server.mjs"));
	assert.match(info.claudeCommand, /^claude mcp add --scope user learnharness-knowledge -- node '\/Users\/me\/Application Support\/.*\/dist\/mcp-server\.mjs' --data /);
	assert.equal(treeState(dir), before);
});

test("backend info reports a readable error instead of throwing", async () => {
	const handlers = new Map<string, (input: unknown) => unknown>();
	activate({ directory: "/x", learning: { directory: makeDataDir({ format: { version: 3 } }) }, handle: (n: string, f: (i: unknown) => unknown) => { handlers.set(n, f); return () => {}; }, cleanup: () => {} } as never);
	const info = await handlers.get("info")!(undefined) as KnowledgeInfo;
	assert.equal(info.ok, false);
	if (!info.ok) assert.match(info.error, /format version 3/);
});
