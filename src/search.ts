/**
 * Retrieval over the merged graph. Pure: no file or network access.
 *
 * The BM25 index is adapted from LearnHarness `createPropositionCandidateSearch`
 * (src/core/proposition-candidates.ts, AGPL-3.0-only): same tokenizer, stop words,
 * k1 = 1.2, b = 0.75, and per-phrasing scoring so aliases never inflate a score.
 * It is changed to take a free-text query, to report which query words matched, to count
 * the name twice (a simple field weight), and to
 * fold simple English plurals ("antibodies" finds "antibody"), since assistants phrase
 * concepts freely. The host avoids stemming because it matches the graph against itself.
 */
import type { Chain, KnowledgeGraph, Proposition } from "./graph-files.ts";

const STOP_WORDS = new Set((
	"a an the and or of to in on at by for from with as is are was were be been being " +
	"it its this that these those which who whose their them they we our you your " +
	"can could may might must will would should has have had does do did " +
	"such than then when where each every any all also into through"
).split(" "));

/** Conservative plural folding: only clear "-ies", "-sses" and "-s" endings on longer words. */
export function fold(word: string): string {
	if (word.length <= 3 || /\d/.test(word)) return word;
	if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
	if (word.endsWith("sses")) return word.slice(0, -2);
	if (word.endsWith("s") && !/(ss|us|is|ous)$/.test(word)) return word.slice(0, -1);
	return word;
}

/** Words that frame a question rather than name its topic. Dropped from queries only, never
 * from the index. Without this, "how does X work" matches any card that says "how" and "work". */
const QUESTION_WORDS = new Set((
	"how why what whats which work working happen happening explain explained difference different differ " +
	"compare comparison versus vs between actually really basically keep make get turn use used mean meaning " +
	"tell know understand learn"
).split(" ").map(fold));

/** Query words that name the topic: the tokenizer's words minus question framing. */
export function queryWords(text: string): string[] {
	return words(text).filter((w) => !QUESTION_WORDS.has(w));
}

/** A search hit must match at least this share of the query's topic words. Below it, matches are
 * coincidental word overlap (a "rate" in a mortgage question and in a neuroscience card). */
export const SEARCH_COVERAGE_FLOOR = 0.34;

export function words(text: string): string[] {
	return (text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP_WORDS.has(w)).map(fold);
}

interface TextIndex { terms: Map<string, number>; length: number; alias?: string }

function indexText(text: string, alias?: string): TextIndex {
	const tokens = words(text);
	const terms = new Map<string, number>();
	for (const t of tokens) terms.set(t, (terms.get(t) ?? 0) + 1);
	return { terms, length: tokens.length, alias };
}

export interface SearchHit {
	proposition: Proposition;
	score: number;
	/** Share of the distinct query words found in the best-matching phrasing, 0 to 1. */
	coverage: number;
	/** The alias whose own wording matched, when it scored best. */
	matchedAlias?: string;
}

export type Search = (query: string) => SearchHit[];

export function createSearch(propositions: readonly Proposition[]): Search {
	const indexed = propositions.map((p) => ({
		p,
		texts: [
			// The name counts twice: a proposition named for the query should beat one that mentions it.
			indexText(`${p.name} ${p.name} ${p.statement}`),
			...[...new Set(p.aliases)].filter((a) => a !== p.statement).map((a) => indexText(`${p.name} ${p.name} ${a}`, a)),
		],
	}));
	const frequency = new Map<string, number>();
	let totalLength = 0;
	let textCount = 0;
	for (const entry of indexed) {
		const seen = new Set<string>();
		for (const t of entry.texts) {
			totalLength += t.length;
			textCount++;
			for (const term of t.terms.keys()) seen.add(term);
		}
		for (const term of seen) frequency.set(term, (frequency.get(term) ?? 0) + 1);
	}
	const averageLength = totalLength / textCount || 1;

	return (query: string) => {
		const terms = [...new Set(queryWords(query))];
		if (terms.length === 0) return [];
		const hits: SearchHit[] = [];
		for (const { p, texts } of indexed) {
			let best = 0;
			let bestCoverage = 0;
			let matchedAlias: string | undefined;
			for (const t of texts) {
				let score = 0;
				let matched = 0;
				for (const term of terms) {
					const tf = t.terms.get(term) ?? 0;
					if (tf === 0) continue;
					matched++;
					const df = frequency.get(term)!;
					const idf = Math.log(1 + (indexed.length - df + 0.5) / (df + 0.5));
					score += idf * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * t.length / averageLength));
				}
				if (score > best) {
					best = score;
					bestCoverage = matched / terms.length;
					matchedAlias = t.alias && words(t.alias).some((w) => terms.includes(w)) ? t.alias : undefined;
				}
			}
			if (best > 0 && bestCoverage >= SEARCH_COVERAGE_FLOOR) hits.push({ proposition: p, score: best, coverage: bestCoverage, matchedAlias });
		}
		return hits.sort((a, b) => b.score - a.score || (a.proposition.id < b.proposition.id ? -1 : a.proposition.id > b.proposition.id ? 1 : 0));
	};
}

// ─── Chain neighborhood ──────────────────────────────────────────────────────

export interface Neighborhood {
	/** Chains concluding in the proposition: what it derives from. */
	from: Chain[];
	/** Chains using the proposition as a premise: what follows from it. */
	to: Chain[];
}

type ChainIndex = { around(id: string): Neighborhood };
const chainIndexes = new WeakMap<KnowledgeGraph, ChainIndex>();

/** Memoized per graph object; a re-read graph gets a fresh index. */
export function chainIndex(graph: KnowledgeGraph): ChainIndex {
	let index = chainIndexes.get(graph);
	if (!index) chainIndexes.set(graph, (index = buildChainIndex(graph)));
	return index;
}

function buildChainIndex(graph: KnowledgeGraph): ChainIndex {
	const byConclusion = new Map<string, Chain[]>();
	const byPremise = new Map<string, Chain[]>();
	for (const c of graph.chains) {
		(byConclusion.get(c.conclusion) ?? byConclusion.set(c.conclusion, []).get(c.conclusion)!).push(c);
		for (const p of new Set(c.premises)) (byPremise.get(p) ?? byPremise.set(p, []).get(p)!).push(c);
	}
	return {
		around(id: string): Neighborhood {
			return { from: byConclusion.get(id) ?? [], to: byPremise.get(id) ?? [] };
		},
	};
}

/** Propositions reachable from `ids` through chains within `depth` steps, in visit order, excluding the start ids. */
export function expand(graph: KnowledgeGraph, ids: readonly string[], depth: number): string[] {
	const index = chainIndex(graph);
	const seen = new Set(ids);
	const order: string[] = [];
	let frontier = [...ids];
	for (let step = 0; step < depth && frontier.length > 0; step++) {
		const next: string[] = [];
		for (const id of frontier) {
			const { from, to } = index.around(id);
			for (const c of [...from, ...to]) {
				for (const other of [...c.premises, c.conclusion]) {
					if (seen.has(other) || !graph.byId.has(other)) continue;
					seen.add(other);
					order.push(other);
					next.push(other);
				}
			}
		}
		frontier = next;
	}
	return order;
}

// ─── Concept check ───────────────────────────────────────────────────────────

/** A concept counts as found when a proposition matches at least this share of its words. */
export const CONCEPT_COVERAGE_FLOOR = 0.6;
export const CONCEPT_MATCHES = 3;

export interface ConceptResult {
	concept: string;
	found: boolean;
	matches: SearchHit[];
}

export function checkConcepts(search: Search, concepts: readonly string[]): ConceptResult[] {
	return concepts.map((concept) => {
		const matches = search(concept).filter((h) => h.coverage >= CONCEPT_COVERAGE_FLOOR).slice(0, CONCEPT_MATCHES);
		return { concept, found: matches.length > 0, matches };
	});
}

// ─── Overview ────────────────────────────────────────────────────────────────

export interface Topic {
	id: string;
	kind: "session" | "note" | "unknown";
	title: string;
	date?: string;
	propositions: number;
	/** The topic's most connected propositions, most links first. */
	central: Array<{ id: string; links: number }>;
}

/** Chain links touching each proposition (as premise or conclusion). */
export function degrees(graph: KnowledgeGraph): Map<string, number> {
	const d = new Map<string, number>();
	for (const c of graph.chains) for (const id of new Set([...c.premises, c.conclusion])) d.set(id, (d.get(id) ?? 0) + 1);
	return d;
}

/** Chains whose propositions were learned in more than one source: ideas the user connected across topics. */
export function crossTopicChains(graph: KnowledgeGraph): number {
	const first = (id: string) => graph.byId.get(id)?.provenance[0]?.chatId;
	return graph.chains.filter((c) => new Set([...c.premises, c.conclusion].map(first)).size > 1).length;
}

/** One topic per session or note that contributed propositions, largest first. */
export function topics(graph: KnowledgeGraph, centralPerTopic = 3): Topic[] {
	const members = new Map<string, string[]>();
	for (const p of graph.propositions) {
		for (const id of new Set(p.provenance.map((pt) => pt.chatId))) (members.get(id) ?? members.set(id, []).get(id)!).push(p.id);
	}
	const degree = degrees(graph);
	const out: Topic[] = [];
	for (const [id, ids] of members) {
		const source = graph.sources.get(id);
		const central = ids.map((pid) => ({ id: pid, links: degree.get(pid) ?? 0 })).filter((x) => x.links > 0)
			.sort((a, b) => b.links - a.links || (a.id < b.id ? -1 : 1)).slice(0, centralPerTopic);
		out.push({ id, kind: source?.kind ?? "unknown", title: source?.title ?? "a deleted session or note", date: source?.date, propositions: ids.length, central });
	}
	return out.sort((a, b) => b.propositions - a.propositions || a.title.localeCompare(b.title));
}
