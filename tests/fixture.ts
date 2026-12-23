/** Builds a throwaway LearnHarness data folder in the OS temp dir. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const pt = (chatId: string, messageId = "m1") => ({ chatId, messageId });

export const node = (id: string, name: string, statement: string, provenance = [pt("chat_vax")], aliases: string[] = []) =>
	({ id, name, statement, aliases, createdAt: "2026-11-03T04:00:00.000Z", provenance });

export const chain = (id: string, premises: string[], conclusion: string, provenance = [pt("chat_vax")]) =>
	({ id, premises, conclusion, createdAt: "2026-11-03T04:00:00.000Z", provenance });

export const NODES = [
	node("n_bind", "Immune recognition is protein binding", "All immune recognition works through protein binding between a receptor and a molecular shape."),
	node("n_clone", "Clonal expansion takes one to two weeks", "Matching B and T cell clones need one to two weeks to multiply enough to fight an infection."),
	node("n_race", "Vaccines pre-win the race", "A vaccine runs clonal expansion ahead of time so the race against the virus is already won."),
	node("n_antibody", "Antibody neutralization", "An antibody coats a virus so it cannot enter cells.", [pt("src_bio")]),
	node("n_lb", "Load balancer spreads requests", "A load balancer spreads incoming requests across replicas.", [pt("chat_sys")]),
	node("n_cache", "Caches trade freshness for speed", "A cache serves stale data quickly; invalidation decides how stale.", [pt("chat_sys")]),
];

export const CHAINS = [
	chain("c_race", ["n_clone"], "n_race"),
	chain("c_bind", ["n_bind"], "n_clone"),
];

export const CHATS = {
	chat_vax: { id: "chat_vax", title: "how vaccines work", createdAt: "2026-11-03T04:20:53.382Z", updatedAt: "2026-11-03T05:00:00.000Z", messages: [] },
	chat_sys: { id: "chat_sys", title: "System Design", createdAt: "2026-11-04T10:00:00.000Z", updatedAt: "2026-11-04T11:00:00.000Z", messages: [], kind: "practice" },
};

export const SOURCES = { src_bio: { id: "src_bio", filePath: "/notes/bio.md", importedAt: "2026-11-05T00:00:00.000Z" } };
export const ORGANIZATION = { placements: { src_bio: { name: "Biology fundamentals" } } };

export interface FixtureOptions {
	nodeLines?: unknown[];
	chainLines?: unknown[];
	extraNodeText?: string;
	format?: unknown;
	chats?: Record<string, unknown>;
	sources?: unknown;
	organization?: unknown;
	graph?: boolean;
}

const jsonl = (lines: unknown[]) => lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n";

export function makeDataDir(options: FixtureOptions = {}): string {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-mcp-")));
	fs.mkdirSync(path.join(root, "chats"));
	for (const [id, chat] of Object.entries(options.chats ?? CHATS)) fs.writeFileSync(path.join(root, "chats", `${id}.json`), JSON.stringify(chat));
	if (options.graph === false) return root;
	const graph = path.join(root, "graph");
	fs.mkdirSync(graph);
	fs.writeFileSync(path.join(graph, "format.json"), JSON.stringify(options.format ?? { version: 1 }));
	fs.writeFileSync(path.join(graph, "nodes.jsonl"), jsonl(options.nodeLines ?? NODES) + (options.extraNodeText ?? ""));
	fs.writeFileSync(path.join(graph, "chains.jsonl"), jsonl(options.chainLines ?? CHAINS));
	fs.writeFileSync(path.join(graph, "sources.json"), JSON.stringify(options.sources ?? SOURCES));
	fs.writeFileSync(path.join(graph, "source-organization.json"), JSON.stringify(options.organization ?? ORGANIZATION));
	fs.writeFileSync(path.join(graph, "positions.json"), "{}");
	return root;
}

/** Content plus metadata of every entry, to prove a run changed nothing (idea from LearnHarness PR #1215). */
export function treeState(root: string): string {
	const hash = createHash("sha256");
	const walk = (dir: string) => {
		for (const name of fs.readdirSync(dir).sort()) {
			const file = path.join(dir, name);
			const stat = fs.lstatSync(file);
			hash.update(`${path.relative(root, file)}|${stat.mode}|${stat.size}|${stat.mtimeMs}\n`);
			if (stat.isSymbolicLink()) hash.update(fs.readlinkSync(file));
			else if (stat.isDirectory()) walk(file);
			else hash.update(fs.readFileSync(file));
		}
	};
	walk(root);
	return hash.digest("hex");
}

/** Bump a file's mtime clearly past filesystem timestamp granularity. */
export function touchLater(file: string, seconds = 5): void {
	const later = new Date(Date.now() + seconds * 1000);
	fs.utimesSync(file, later, later);
}
