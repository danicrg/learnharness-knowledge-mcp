/** Server benchmark: speed and what the results are made of.
 *
 *   npx tsx scripts/bench.ts --data <LearnHarness data folder> --calls <calls.json>
 *
 * calls.json is a list of {"tool": "...", "args": {...}}. Spawns the built
 * dist/mcp-server.mjs over stdio like a real client. Reads only; no model calls. */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const arg = (flag: string) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
const data = arg("--data");
const callsFile = arg("--calls");
const runs = Number(arg("--runs") ?? 20);
if (!data || !callsFile) { console.error("usage: tsx scripts/bench.ts --data <dir> --calls <calls.json> [--runs 20] [--json out.json]"); process.exit(2); }
const calls = JSON.parse(fs.readFileSync(callsFile, "utf8")) as Array<{ tool: string; args: Record<string, unknown> }>;
const server = fileURLToPath(new URL("../dist/mcp-server.mjs", import.meta.url));

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
const p95 = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]!; };

/** Split a result into what it spends characters on. */
export function composition(text: string) {
	let propText = 0, sourceText = 0, chainText = 0, other = 0;
	let props = 0, chains = 0;
	const sources = new Set<string>();
	const ids = new Set<string>();
	for (const line of text.split("\n")) {
		const chainLine = /^\s+(derives from|leads to): /.test(line);
		if (chainLine) {
			chains++;
			chainText += line.length;
			for (const m of line.matchAll(/\[(n_[0-9a-f]+)\]/g)) ids.add(m[1]!);
			continue;
		}
		const prop = line.match(/^(\s*(?:\d+\. )?)\[(n_[0-9a-f]+)\] (.*)$/);
		if (prop) {
			props++;
			ids.add(prop[2]!);
			const rest = prop[3]!;
			const src = rest.match(/ \(((?:taught in|practiced in|read in note|from|a deleted)[^]*)\)$/);
			const srcLen = src ? src[0].length : 0;
			if (src) for (const s of src[1]!.matchAll(/"([^"]+)"/g)) sources.add(s[1]!);
			sourceText += srcLen;
			propText += line.length - srcLen;
			continue;
		}
		other += line.length;
	}
	const total = text.length;
	return { total, props, chains, distinctPropositions: ids.size, distinctSources: sources.size, propText, sourceText, chainText, other };
}

async function main() {
	// Cold start: process spawn to the first tool result.
	const coldStart: number[] = [];
	for (let i = 0; i < 5; i++) {
		const t0 = performance.now();
		const client = new Client({ name: "bench", version: "0" });
		await client.connect(new StdioClientTransport({ command: process.execPath, args: [server, "--data", data!], stderr: "ignore" }));
		const tInit = performance.now();
		await client.callTool({ name: calls[0]!.tool, arguments: calls[0]!.args });
		const tFirst = performance.now();
		coldStart.push(tInit - t0, tFirst - tInit);
		await client.close();
	}
	const initMs = coldStart.filter((_, i) => i % 2 === 0);
	const firstCallMs = coldStart.filter((_, i) => i % 2 === 1);

	const client = new Client({ name: "bench", version: "0" });
	await client.connect(new StdioClientTransport({ command: process.execPath, args: [server, "--data", data!], stderr: "ignore" }));
	const rows = [];
	for (const c of calls) {
		const times: number[] = [];
		let text = "";
		for (let i = 0; i < runs; i++) {
			const t0 = performance.now();
			const r = await client.callTool({ name: c.tool, arguments: c.args }) as { content: Array<{ text: string }> };
			times.push(performance.now() - t0);
			text = r.content[0]!.text;
		}
		rows.push({ tool: c.tool, args: c.args, medianMs: median(times), p95Ms: p95(times), ...composition(text) });
	}
	await client.close();

	const pct = (a: number, b: number) => `${Math.round((100 * a) / Math.max(1, b))}%`;
	console.log(`Graph: ${data}`);
	console.log(`Cold start (5 runs): spawn+initialize median ${median(initMs).toFixed(0)} ms, first call (loads and indexes the graph) median ${median(firstCallMs).toFixed(0)} ms`);
	console.log("\n| Call | Warm median / p95 (ms) | Chars (~tokens) | Propositions | Chain links | Sources named | Proposition text | Source labels | Chain lines | Other |");
	console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
	for (const r of rows) {
		const label = `${r.tool} ${JSON.stringify(r.args).slice(0, 60)}`;
		console.log(`| ${label} | ${r.medianMs.toFixed(1)} / ${r.p95Ms.toFixed(1)} | ${r.total} (~${Math.round(r.total / 4)}) | ${r.props} | ${r.chains} | ${r.distinctSources} | ${pct(r.propText, r.total)} | ${pct(r.sourceText, r.total)} | ${pct(r.chainText, r.total)} | ${pct(r.other, r.total)} |`);
	}
	const out = arg("--json");
	if (out) fs.writeFileSync(path.resolve(out), JSON.stringify({ initMs, firstCallMs, rows }, null, 1));
}

void main();
