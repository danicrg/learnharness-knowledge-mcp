/** Shared between the backend and the settings page. Pure, browser-safe. */

export const MCP_NAME = "learnharness-knowledge";

export interface ClientConfig {
	/** Shell command that registers the server with Claude Code for all projects. */
	claudeCommand: string;
	/** `mcpServers` JSON for Claude Desktop, pi and other clients. */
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
	return {
		claudeCommand: `claude mcp add --scope user ${MCP_NAME} -- node ${shellQuote(serverPath)} --data ${shellQuote(dataDir)}`,
		mcpServersJson: JSON.stringify({ mcpServers: { [MCP_NAME]: { command: "node", args: [serverPath, "--data", dataDir] } } }, null, 2),
	};
}
