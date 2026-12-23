/** Layer 3: the built dist/mcp-server.mjs, spawned with plain Node and driven over
 * stdio by the official MCP client, exactly as Claude Code runs it. `npm run test:mcp`. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { makeDataDir, treeState } from "./fixture.ts";

const server = fileURLToPath(new URL("../dist/mcp-server.mjs", import.meta.url));

test("dist/mcp-server.mjs is self-contained", () => {
	assert.ok(fs.existsSync(server), "run npm run build first");
	// Copied alone into an empty folder, it must still start: nothing is resolved from node_modules.
	const lone = path.join(makeDataDir({ graph: false }), "lone-server.mjs");
	fs.copyFileSync(server, lone);
	const r = spawnSync(process.execPath, [lone, "--help"], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	assert.match(r.stderr, /Usage: node mcp-server\.mjs --data/);
});

test("stdio: initialize, list, call every tool, and leave the data folder untouched", async () => {
	const dir = makeDataDir();
	const before = treeState(dir);
	const stderr: string[] = [];
	const transport = new StdioClientTransport({ command: process.execPath, args: [server, "--data", dir], stderr: "pipe" });
	transport.stderr?.on("data", (chunk) => stderr.push(String(chunk)));
	const client = new Client({ name: "protocol-test", version: "0" });
	await client.connect(transport);
	try {
		assert.equal(client.getServerVersion()?.name, "learnharness-knowledge");
		assert.match(client.getInstructions() ?? "", /Before writing such an answer/);
		const { tools } = await client.listTools();
		assert.equal(tools.length, 4);
		const calls: Array<[string, Record<string, unknown>, RegExp]> = [
			["knowledge_overview", {}, /6 propositions and 2 reasoning chains/],
			["search_knowledge", { query: "how do vaccines win the race", limit: 2 }, /^1 of 1 matching[\s\S]*\[n_race\]/],
			["search_knowledge", { query: "How does mortgage amortization work?" }, /^No propositions in the user's knowledge graph match/],
			["get_propositions", { ids: ["n_clone"], depth: 1 }, /derives from: \[n_bind\][\s\S]*leads to: \[n_race\]/],
			["check_concepts", { concepts: ["antibodies", "quantum entanglement"] }, /FOUND "antibodies"[\s\S]*NOT FOUND "quantum entanglement"/],
		];
		for (const [name, args, expected] of calls) {
			const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
			assert.notEqual(r.isError, true, `${name}: ${r.content[0]?.text}`);
			assert.match(r.content[0]!.text, expected, name);
		}
	} finally {
		await client.close();
	}
	assert.equal(treeState(dir), before, "the server changed the data folder");
	assert.match(stderr.join(""), /serving /);
});

test("a missing data folder exits with a clear message", () => {
	const r = spawnSync(process.execPath, [server, "--data", "/definitely/not/here"], { encoding: "utf8" });
	assert.equal(r.status, 1);
	assert.match(r.stderr, /data folder was not found/);
});
