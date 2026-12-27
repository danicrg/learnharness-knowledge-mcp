/** Renders tool results as compact text for a model. Pure. */
import type { KnowledgeGraph, Proposition } from "./graph-files.ts";
import { chainIndex, crossTopicChains, degrees, type ConceptResult, type SearchHit, type Topic } from "./search.ts";

export const MAX_CHARS = 12_000;
const IMAGE_DATA = /data:image\/[^;\s]+;base64,[A-Za-z0-9+/=]+/g;

/** Strip embedded images and collapse whitespace, so one field cannot flood the output. */
export function clean(text: string, max = 600): string {
	const flat = text.replace(IMAGE_DATA, "[image]").replace(/\s+/g, " ").trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const day = (iso?: string) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : undefined);

export function sourcesLine(graph: KnowledgeGraph, p: Proposition): string {
	const seen = new Set<string>();
	const parts: string[] = [];
	for (const pt of p.provenance) {
		if (seen.has(pt.chatId)) continue;
		seen.add(pt.chatId);
		const s = graph.sources.get(pt.chatId);
		if (!s) continue;
		const when = day(s.date);
		const verb = s.kind === "note" ? "read in note" : s.kind === "session" ? (s.sessionShape === "practice" ? "practiced in" : "taught in") : "from";
		const part = s.kind === "unknown" ? s.title : `${verb} "${clean(s.title, 80)}"${when ? `, ${when}` : ""}`;
		// Two imports of the same note, or two same-titled sessions on one day, read as one source.
		if (!parts.includes(part)) parts.push(part);
	}
	if (parts.length > 3) return `${parts.slice(0, 3).join("; ")}; +${parts.length - 3} more`;
	return parts.join("; ");
}

export function propositionLine(graph: KnowledgeGraph, p: Proposition): string {
	const src = sourcesLine(graph, p);
	return `[${p.id}] ${clean(p.name, 120)}: ${clean(p.statement)}${src ? ` (${src})` : ""}`;
}

const ref = (graph: KnowledgeGraph, id: string) => `[${id}] ${clean(graph.byId.get(id)?.name ?? id, 80)}`;

/** One step of reasoning around a proposition, indented under it. */
export function chainLines(graph: KnowledgeGraph, id: string, maxEach = 4): string[] {
	const { from, to } = chainIndex(graph).around(id);
	const lines: string[] = [];
	for (const c of from.slice(0, maxEach)) lines.push(`    derives from: ${c.premises.map((p) => ref(graph, p)).join(" + ")}`);
	if (from.length > maxEach) lines.push(`    (+${from.length - maxEach} more derivations)`);
	for (const c of to.slice(0, maxEach)) {
		const others = c.premises.filter((p) => p !== id);
		lines.push(`    leads to: ${ref(graph, c.conclusion)}${others.length ? ` (with ${others.map((p) => ref(graph, p)).join(" + ")})` : ""}`);
	}
	if (to.length > maxEach) lines.push(`    (+${to.length - maxEach} more consequences)`);
	return lines;
}

/** Join blocks under a header and footer, dropping the last blocks until the text fits. */
export function fit(header: string, blocks: string[], footer: string, max = MAX_CHARS, unit = "results"): string {
	let kept = blocks.length;
	const render = (n: number) => {
		const cut = blocks.length - n;
		const note = cut > 0 ? `\n(${cut} lower-ranked ${unit} omitted to stay within size limits)` : "";
		return [header, ...blocks.slice(0, n)].join("\n") + note + (footer ? `\n${footer}` : "");
	};
	let text = render(kept);
	while (text.length > max && kept > 0) text = render(--kept);
	return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

export function freshness(graph: KnowledgeGraph): string {
	return graph.lastChange ? `Knowledge graph last changed ${graph.lastChange}.` : "No knowledge graph yet.";
}

/** "Not in the graph: x, y." for query words no card uses, so the assistant can retry in other words. */
function unknownNote(unknown: readonly string[]): string {
	return unknown.length ? ` Words found in no card: ${unknown.slice(0, 10).join(", ")}.` : "";
}

export function renderSearch(graph: KnowledgeGraph, query: string, hits: SearchHit[], total: number, unknown: readonly string[] = []): string {
	if (hits.length === 0) {
		return `No propositions in the user's knowledge graph match "${clean(query, 200)}".${unknownNote(unknown)} If the topic rests on general mechanisms (for example a feedback loop or an enzyme), try check_concepts with those; otherwise treat the topic as new to them.\n${freshness(graph)}`;
	}
	const blocks = hits.map((h, i) => [`${i + 1}. ${propositionLine(graph, h.proposition)}`, ...chainLines(graph, h.proposition.id)].join("\n"));
	return fit(`${hits.length} of ${total} matching propositions for "${clean(query, 200)}":${unknownNote(unknown)}`, blocks, freshness(graph));
}

/** No strong match: say the topic looks new, and show the few cards that share a word so the
 * assistant can judge whether any is genuinely related (one shared word can be either). */
export function renderWeak(graph: KnowledgeGraph, query: string, weak: SearchHit[], unknown: readonly string[] = []): string {
	if (weak.length === 0) return renderSearch(graph, query, [], 0, unknown);
	const blocks = weak.map((h) => `- ${propositionLine(graph, h.proposition)}\n    shares only: ${h.matched.join(", ")}`);
	return fit(
		`No strong match for "${clean(query, 200)}" in the user's knowledge graph; treat the topic as new to them.${unknownNote(unknown)} These cards share a word with the query and may be unrelated; build on one only if it is genuinely relevant:`,
		blocks, freshness(graph));
}

export function renderPropositions(graph: KnowledgeGraph, found: Proposition[], missing: string[], related: string[], depth: number): string {
	const blocks = found.map((p) => [propositionLine(graph, p), ...p.aliases.slice(0, 5).map((a) => `    also phrased: ${clean(a, 300)}`), ...chainLines(graph, p.id, 8)].join("\n"));
	if (related.length) blocks.push(`Related within ${depth} step${depth === 1 ? "" : "s"}:\n` + related.map((id) => `  ${propositionLine(graph, graph.byId.get(id)!)}`).join("\n"));
	const header = missing.length ? `Not found: ${missing.join(", ")}` : `${found.length} proposition${found.length === 1 ? "" : "s"}:`;
	return fit(header, blocks, freshness(graph), MAX_CHARS, "entries");
}

export function renderConcepts(graph: KnowledgeGraph, results: ConceptResult[]): string {
	const found = results.filter((r) => r.found).length;
	// The best match carries its reasoning links, so the assistant sees how the idea connects.
	const blocks = results.map((r) => r.found
		? [`FOUND "${clean(r.concept, 120)}":`, ...r.matches.flatMap((m, i) => [`  ${propositionLine(graph, m.proposition)}`, ...(i === 0 ? chainLines(graph, m.proposition.id, 2) : [])])].join("\n")
		: `NOT FOUND "${clean(r.concept, 120)}": nothing in the graph covers this; explain it from scratch if you rely on it.`);
	return fit(`${found} of ${results.length} concepts found in the user's knowledge graph.`, blocks, `A match means the user met the idea, not that they mastered it. ${freshness(graph)}`, MAX_CHARS, "concepts");
}

export const OVERVIEW_HUBS = 12;

export function renderOverview(graph: KnowledgeGraph, list: Topic[]): string {
	const sessions = list.filter((t) => t.kind === "session").length;
	const notes = list.filter((t) => t.kind === "note").length;
	const degree = degrees(graph);
	const hubs = [...degree].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, OVERVIEW_HUBS);
	const header = [
		`The user's knowledge graph: ${graph.propositions.length} propositions and ${graph.chains.length} reasoning chains (${crossTopicChains(graph)} of them link ideas from different topics), learned in ${sessions} tutoring sessions and ${notes} imported notes.`,
		`Most connected ideas:`,
		...hubs.map(([id, n]) => `- [${id}] ${clean(graph.byId.get(id)?.name ?? id, 100)} (${n} links)`),
		`Topics, with each one's central ideas:`,
	].join("\n");
	const blocks = list.map((t) => {
		const label = `- ${t.kind === "note" ? "note" : t.kind === "session" ? "session" : "other"} "${clean(t.title, 100)}"${day(t.date) ? ` (${day(t.date)})` : ""}: ${t.propositions} propositions`;
		return t.central.length ? `${label}; central: ${t.central.map((c) => `[${c.id}] ${clean(graph.byId.get(c.id)?.name ?? c.id, 70)}`).join("; ")}` : label;
	});
	return fit(header, blocks, `Use search_knowledge or get_propositions for details. ${freshness(graph)}`, MAX_CHARS, "topics");
}
