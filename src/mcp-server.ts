/** Stdio entry point, bundled to dist/mcp-server.mjs.
 *
 *   node mcp-server.mjs --data "<LearnHarness data folder>"
 *
 * Without --data it uses LH_DATA_DIR, then the desktop app's default folder. */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { GraphReadError, resolveDataDir } from "./graph-files.ts";
import { createKnowledgeServer } from "./server.ts";

function argValue(args: string[], flag: string): string | undefined {
	const i = args.indexOf(flag);
	if (i >= 0) return args[i + 1];
	const prefixed = args.find((a) => a.startsWith(`${flag}=`));
	return prefixed?.slice(flag.length + 1);
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		process.stderr.write("Usage: node mcp-server.mjs --data <LearnHarness data folder>\n");
		return;
	}
	const log = (m: string) => process.stderr.write(`${m}\n`);
	let dataDir: string;
	try {
		dataDir = resolveDataDir(argValue(args, "--data"));
	} catch (error) {
		log(`[knowledge-mcp] ${error instanceof GraphReadError ? error.message : String(error)}`);
		process.exitCode = 1;
		return;
	}
	const server = createKnowledgeServer({ dataDir, log });
	await server.connect(new StdioServerTransport());
	log(`[knowledge-mcp] serving ${dataDir}`);
}

void main();
