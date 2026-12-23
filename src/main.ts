/** Settings page: status plus copyable client configuration. No model work, no writes. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import type { KnowledgeInfo } from "./contract.ts";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

export function activate(ctx: PluginFrontendContext): void {
	ctx.registerSettings((container, signal) => {
		const root = el("div", "lh-knowledge-mcp");
		container.append(root);

		const block = (title: string, body: string, hint: string) => {
			const section = el("section", "lh-knowledge-mcp-block");
			const head = el("div", "lh-knowledge-mcp-head");
			head.append(el("h4", undefined, title));
			const copySlot = el("div");
			head.append(copySlot);
			const pre = el("pre", "lh-knowledge-mcp-code", body);
			section.append(head, el("p", "lh-knowledge-mcp-hint", hint), pre);
			const button = ctx.ui.mountButton(copySlot, {
				label: "Copy", size: "sm", variant: "outline",
				onClick: async () => {
					await navigator.clipboard.writeText(body);
					button.update({ label: "Copied" });
				},
			}, { signal });
			return section;
		};

		const render = (info: KnowledgeInfo) => {
			root.replaceChildren();
			const status = el("p", info.ok ? "lh-knowledge-mcp-status" : "lh-knowledge-mcp-status lh-knowledge-mcp-error");
			status.textContent = info.ok
				? `Serving ${info.propositions} propositions and ${info.chains} reasoning chains, read-only.${info.lastChange ? ` Last graph change ${new Date(info.lastChange).toLocaleString()}.` : ""}`
				: info.error;
			const refresh = el("div");
			const top = el("div", "lh-knowledge-mcp-head");
			top.append(status, refresh);
			ctx.ui.mountButton(refresh, { label: "Refresh", size: "sm", variant: "ghost", onClick: load }, { signal });
			root.append(
				top,
				el("p", "lh-knowledge-mcp-hint", "Connect an assistant once; it reads your graph directly, also when this app is closed. Requires Node.js on your PATH."),
				block("Claude Code", info.claudeCommand, "Run in a terminal. Registers the server for all your projects."),
				block("pi", info.piCommand, "Run in a terminal, then /reload in open sessions."),
				block("Codex", info.codexCommand, "Run in a terminal."),
				block("Claude Desktop, Cursor and other MCP clients", info.mcpServersJson, "Merge into the client's MCP config file."),
				el("p", "lh-knowledge-mcp-hint", `Data folder: ${info.dataDir}`),
			);
		};

		async function load(): Promise<void> {
			try {
				const info = await ctx.call<KnowledgeInfo>("info");
				if (!signal.aborted) render(info);
			} catch (error) {
				if (signal.aborted) return;
				root.replaceChildren(el("p", "lh-knowledge-mcp-status lh-knowledge-mcp-error", error instanceof Error ? error.message : "Could not load status."));
			}
		}

		void load();
		return () => container.replaceChildren();
	});
}
