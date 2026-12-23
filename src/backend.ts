/** Plugin backend: one read-only operation that tells the settings page what to show.
 * It reads the graph with the same reader the MCP server uses and writes nothing. */
import path from "node:path";
import type { PluginBackendContext } from "learnharness-plugin-api";
import { createGraphReader, GraphReadError } from "./graph-files.ts";
import { clientConfig, type KnowledgeInfo } from "./contract.ts";

export function activate(ctx: PluginBackendContext): void {
	const dataDir = ctx.learning.directory;
	const serverPath = path.join(ctx.directory, "mcp-server.mjs");
	const reader = createGraphReader(dataDir);

	ctx.cleanup(ctx.handle("info", (): KnowledgeInfo => {
		const base = { dataDir, serverPath, ...clientConfig(serverPath, dataDir) };
		try {
			const graph = reader.read();
			return { ...base, ok: true, propositions: graph.propositions.length, chains: graph.chains.length, lastChange: graph.lastChange };
		} catch (error) {
			return { ...base, ok: false, error: error instanceof GraphReadError ? error.message : "The knowledge graph could not be read." };
		}
	}));
}
