/** The Knowledge MCP server: four read-only tools over one learning-data folder. */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createGraphReader, GraphReadError, type KnowledgeGraph } from "./graph-files.ts";
import { renderConcepts, renderOverview, renderPropositions, renderSearch } from "./format.ts";
import { checkConcepts, createSearch, expand, topics, type Search } from "./search.ts";

export const SERVER_NAME = "learnharness-knowledge";
export const SERVER_VERSION = "0.1.0";

export const INSTRUCTIONS = [
	"Before almost any answer that explains, compares or teaches something, look up what the user already knows here and build on it.",
	"This server holds the user's personal knowledge graph from LearnHarness: the ideas they have already learned, from tutoring sessions and their own notes, and the reasoning chains that connect them.",
	"Use it for every answer that explains, compares, teaches or reasons about how or why something works, in any field: medicine and pharmacology, biology, chemistry, physics, food and cooking, engineering, networking, software, math, economics, history.",
	"Before writing such an answer, call search_knowledge with the topic, or check_concepts with the ideas your answer will rely on. Lookups take milliseconds and the results are small.",
	"Then build on what the user already knows: connect new material to their propositions by name, keep familiar ground brief, and say which needed ideas were not found so you explain those from scratch.",
	"Skip the lookup only when nothing is being explained, such as small talk, editing a file or running a command.",
	"A match means the user met the idea, not that they mastered it.",
].join(" ");

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const ID = z.string().regex(/^[A-Za-z0-9_-]+$/).max(200);

export interface KnowledgeServerOptions {
	dataDir: string;
	/** Log hook for diagnostics; stdout belongs to the protocol, so the CLI points this at stderr. */
	log?: (message: string) => void;
}

export function createKnowledgeServer({ dataDir, log = () => {} }: KnowledgeServerOptions): McpServer {
	const reader = createGraphReader(dataDir);
	let searchFor: { graph: KnowledgeGraph; search: Search } | null = null;
	const current = () => {
		const graph = reader.read();
		if (searchFor?.graph !== graph) searchFor = { graph, search: createSearch(graph.propositions) };
		return searchFor;
	};

	const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });

	const respond = (name: string, run: () => string): CallToolResult => {
		try {
			return { content: [{ type: "text", text: run() }] };
		} catch (error) {
			// Only messages written for the model are shown; anything else may carry paths or file contents.
			if (error instanceof GraphReadError) return { isError: true, content: [{ type: "text", text: error.message }] };
			log(`[knowledge-mcp] ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
			return { isError: true, content: [{ type: "text", text: "The knowledge graph could not be read. Try again; if it persists, check the LearnHarness app." }] };
		}
	};

	server.registerTool("search_knowledge", {
		title: "Search the user's knowledge",
		description: "Look up what the user already knows about a topic, in any field. Call this before explaining, comparing or teaching anything. Returns the user's ranked propositions with where they learned each, plus one step of reasoning chains (what each derives from, what follows from it).",
		inputSchema: {
			query: z.string().min(1).max(500).describe("Topic or question, in plain words"),
			limit: z.number().int().min(1).max(25).default(8).describe("Results to return (default 8, at most 25)"),
		},
		annotations: READ_ONLY,
	}, ({ query, limit }) => respond("search_knowledge", () => {
		const { graph, search } = current();
		const hits = search(query);
		return renderSearch(graph, query, hits.slice(0, limit), hits.length);
	}));

	server.registerTool("get_propositions", {
		title: "Get propositions by id",
		description: "Get full records for proposition ids from earlier results (statement, other phrasings, sources, reasoning chains), plus propositions linked within `depth` chain steps.",
		inputSchema: {
			ids: z.array(ID).min(1).max(25).describe("Proposition ids, e.g. n_62147af558b9"),
			depth: z.number().int().min(0).max(2).default(1).describe("Chain steps of related propositions to include (0 to 2, default 1)"),
		},
		annotations: READ_ONLY,
	}, ({ ids, depth }) => respond("get_propositions", () => {
		const { graph } = current();
		const unique = [...new Set(ids)];
		const found = unique.flatMap((id) => graph.byId.get(id) ?? []);
		const missing = unique.filter((id) => !graph.byId.has(id));
		const related = depth > 0 ? expand(graph, found.map((p) => p.id), depth) : [];
		return renderPropositions(graph, found, missing, related, depth);
	}));

	server.registerTool("check_concepts", {
		title: "Check which concepts the user knows",
		description: "Check which ideas your answer will rely on the user already knows, in any field. For each short phrase, returns the best matching propositions (the best one with its reasoning links) or NOT FOUND. Use to decide what to explain from scratch.",
		inputSchema: {
			concepts: z.array(z.string().min(1).max(200)).min(1).max(20).describe("Short concept phrases, e.g. [\"eigenvalues\", \"gradient descent\"]"),
		},
		annotations: READ_ONLY,
	}, ({ concepts }) => respond("check_concepts", () => {
		const { graph, search } = current();
		return renderConcepts(graph, checkConcepts(search, concepts));
	}));

	server.registerTool("knowledge_overview", {
		title: "Overview of the user's knowledge",
		description: "Map of the user's knowledge graph: totals, the most connected ideas, and each topic with its central ideas. Use to see what the user knows overall.",
		inputSchema: {},
		annotations: READ_ONLY,
	}, () => respond("knowledge_overview", () => {
		const { graph } = current();
		return renderOverview(graph, topics(graph));
	}));

	return server;
}
