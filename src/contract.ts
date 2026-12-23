/** Shared between the backend and the settings page. Pure, browser-safe. */

export const MCP_NAME = "learnharness-knowledge";

export interface ClientConfig {
	/** Shell command that registers the server with Claude Code for all projects. */
	claudeCommand: string;
	/** Shell command that registers the server with pi (user level). */
	piCommand: string;
	/** Shell command that registers the server with OpenAI Codex. */
	codexCommand: string;
	/** `mcpServers` JSON for Claude Desktop, Cursor and other clients. */
	mcpServersJson: string;
}

export type KnowledgeInfo = ClientConfig & {
	dataDir: string;
	serverPath: string;
} & (
	| { ok: true; propositions: number; chains: number; lastChange: string | null }
	| { ok: false; error: string }
);

/** POSIX single-quote a shell argument. */
export function shellQuote(value: string): string {
	return /^[A-Za-z0-9_\/.:=@%+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export function clientConfig(serverPath: string, dataDir: string): ClientConfig {
	const launch = `node ${shellQuote(serverPath)} --data ${shellQuote(dataDir)}`;
	return {
		claudeCommand: `claude mcp add --scope user ${MCP_NAME} -- ${launch}`,
		piCommand: `pi mcp add ${MCP_NAME} -- ${launch}`,
		codexCommand: `codex mcp add ${MCP_NAME} -- ${launch}`,
		mcpServersJson: JSON.stringify({ mcpServers: { [MCP_NAME]: { command: "node", args: [serverPath, "--data", dataDir] } } }, null, 2),
	};
}
