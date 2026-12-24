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
	// A possessive "'s" is not a word: "Newton's" must not match every card with an "'s" in it.
	return (text.normalize("NFKC").toLowerCase().replace(/(?<=\p{L})['\u2019]s\b/gu, "").match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !STOP_WORDS.has(w)).map(fold);
}

export interface SearchHit {
	proposition: Proposition;
	score: number;
	/** Share of the distinct query words found in the best-matching phrasing (with its source title), 0 to 1. */
	coverage: number;
	/** The alias whose own wording matched, when it scored best. */
	matchedAlias?: string;
	/** Query topic words found in the best-matching phrasing or its source title. */
	matched: string[];
}

/** When no hit reaches the coverage floor, search_knowledge shows this many weak hits, labeled. */
export const WEAK_MATCHES = 3;

/** A hit matching this many distinct topic words is strong however long the query is, so a padded
 * six-word query does not reject a card that matches two of its words. */
export const STRONG_WORDS = 2;

/** Strong hits match at least STRONG_WORDS topic words or SEARCH_COVERAGE_FLOOR of them; the rest are weak. */
export function isStrong(hit: SearchHit): boolean {
	return hit.matched.length >= STRONG_WORDS || hit.coverage >= SEARCH_COVERAGE_FLOOR;
}

export function tiers(hits: readonly SearchHit[]): { strong: SearchHit[]; weak: SearchHit[] } {
	return { strong: hits.filter(isStrong), weak: hits.filter((h) => !isStrong(h)) };
}

export type Search = ((query: string) => SearchHit[]) & {
	/** The query's topic words that appear nowhere in the graph. */
	unknownWords(query: string): string[];
};

export interface SearchOptions {
	/** Drop hits below this coverage (default SEARCH_COVERAGE_FLOOR; 0 keeps every hit). */
	floor?: number;
	/** Titles of the sessions or notes a proposition came from. Their words count toward coverage (not
	 * score), since a session's topic word ("wifi") is often missing from its cards, but only when the
	 * card's own text matches a query word too, so a title never pulls in a whole session by itself. */
	titles?: (p: Proposition) => readonly string[];
	/** Fold "-ing", "-ed", "-ism" and leftover "-s" forms onto a base word the graph already uses
	 * ("networking" to "network", "SSRIs" to "SSRI"). */
	inflections?: boolean;
	/** Also index hyphenated compounds joined ("Wi-Fi" as "wifi"). */
	compounds?: boolean;

}

const COMPOUND = /[\p{L}\p{N}]+(?:[-\u2010\u2011][\p{L}\p{N}]+)+/gu;

/** Joined forms of the hyphenated compounds in a text, folded like other words. */
function compounds(text: string): string[] {
	return (text.normalize("NFKC").toLowerCase().match(COMPOUND) ?? []).map((c) => fold(c.replace(/[-\u2010\u2011]/g, "")));
}

/** Base forms an "-ing" or "-ed" word may come from, most likely first. */
export function inflectionBases(w: string): string[] {
	const out: string[] = [];
	const add = (stem: string) => {
		out.push(stem, `${stem}e`);
		if (stem.length > 2 && stem.at(-1) === stem.at(-2)) out.push(stem.slice(0, -1)); // "mapping" to "map"
	};
	if (w.length >= 6 && w.endsWith("ing")) add(w.slice(0, -3));
	else if (w.length >= 5 && w.endsWith("ed")) add(w.slice(0, -2));
	else if (w.length >= 7 && w.endsWith("ism")) out.push(w.slice(0, -3)); // "parallelism" to "parallel"
	else if (w.length >= 4 && w.endsWith("s")) out.push(w.slice(0, -1)); // plurals fold() leaves alone: "ssris", "gpus"
	else if (/(ch|sh|x|z)e$/.test(w)) out.push(w.slice(0, -1)); // fold() turns "batches" into "batche"
	return out.filter((b) => b.length >= 3);
}

export function createSearch(propositions: readonly Proposition[], options: SearchOptions | number = {}): Search {
	const opts: SearchOptions = typeof options === "number" ? { floor: options } : options;
	const floor = opts.floor ?? SEARCH_COVERAGE_FLOOR;
	const tokenize = (text: string) => opts.compounds ? [...words(text), ...compounds(text)] : words(text);

	const raw = propositions.map((p) => ({
		p,
		texts: [
			// The name counts twice: a proposition named for the query should beat one that mentions it.
			{ tokens: tokenize(`${p.name} ${p.name} ${p.statement}`), alias: undefined as string | undefined },
			...[...new Set(p.aliases)].filter((a) => a !== p.statement).map((a) => ({ tokens: tokenize(`${p.name} ${p.name} ${a}`), alias: a as string | undefined })),
		],
		title: opts.titles ? tokenize(opts.titles(p).join(" ")) : [],
	}));

	// Inflection folding is gated on the graph's own vocabulary, so "string" never becomes "str".
	const vocabulary = new Set<string>();
	for (const r of raw) for (const t of [...r.texts.flatMap((x) => x.tokens), ...r.title]) vocabulary.add(t);
	const canonical = new Map<string, string>();
	const canon = (w: string): string => {
		if (!opts.inflections) return w;
		let c = canonical.get(w);
		if (c === undefined) canonical.set(w, (c = inflectionBases(w).find((b) => vocabulary.has(b)) ?? w));
		return c;
	};
	const count = (tokens: string[]) => {
		const terms = new Map<string, number>();
		for (const t of tokens) terms.set(canon(t), (terms.get(canon(t)) ?? 0) + 1);
		return terms;
	};

	const indexed = raw.map((r) => ({
		p: r.p,
		texts: r.texts.map((x) => ({ terms: count(x.tokens), length: x.tokens.length, alias: x.alias })),
		title: new Set(r.title.map(canon)),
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
	const idf = (term: string) => {
		const df = frequency.get(term) ?? 0;
		return Math.log(1 + (indexed.length - df + 0.5) / (df + 0.5));
	};

	/** Query terms: topic words, with a compound written joined only when the graph knows the joined form. */
	const queryTerms = (query: string): string[] => {
		let ws = queryWords(query);
		if (opts.compounds) {
			for (const m of query.normalize("NFKC").toLowerCase().match(COMPOUND) ?? []) {
				const joined = fold(m.replace(/[-\u2010\u2011]/g, ""));
				if (!vocabulary.has(canon(joined))) continue;
				const parts = new Set(words(m.replace(/[-\u2010\u2011]/g, " ")));
				ws = [...ws.filter((w) => !parts.has(w)), joined];
			}
		}
		return [...new Set(ws.map(canon))];
	};

	const run = (query: string) => {
		const terms = queryTerms(query);
		if (terms.length === 0) return [];
		const hits: SearchHit[] = [];
		for (const { p, texts, title } of indexed) {
			let best = 0;
			let bestCoverage = 0;
			let matchedAlias: string | undefined;
			let bestMatched: string[] = [];
			for (const t of texts) {
				let score = 0;
				const matched: string[] = [];
				for (const term of terms) {
					const tf = t.terms.get(term) ?? 0;
					if (tf > 0) {
						matched.push(term);
						score += idf(term) * (tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * t.length / averageLength));
					}
				}
				// Title words widen coverage of a card that already matches on its own text.
				if (score > 0) for (const term of terms) if (!matched.includes(term) && title.has(term)) matched.push(term);
				if (score > best) {
					best = score;
					bestCoverage = matched.length / terms.length;
					bestMatched = matched;
					matchedAlias = t.alias && words(t.alias).some((w) => terms.includes(canon(w))) ? t.alias : undefined;
				}
			}
			if (best > 0 && (bestCoverage >= floor || bestMatched.length >= STRONG_WORDS)) hits.push({ proposition: p, score: best, coverage: bestCoverage, matchedAlias, matched: bestMatched });
		}
		return hits.sort((a, b) => b.score - a.score || (a.proposition.id < b.proposition.id ? -1 : a.proposition.id > b.proposition.id ? 1 : 0));
	};
	return Object.assign(run, { unknownWords: (query: string) => queryTerms(query).filter((t) => !vocabulary.has(t)) });
}

/** Titles of the sessions and notes each proposition came from, for SearchOptions.titles. */
export function sourceTitles(graph: KnowledgeGraph): (p: Proposition) => string[] {
	return (p) => [...new Set(p.provenance.map((pt) => pt.chatId))].flatMap((id) => graph.sources.get(id)?.title ?? []);
}

/** The search the server uses. */
export function createGraphSearch(graph: KnowledgeGraph, floor = 0): Search {
	return createSearch(graph.propositions, { floor, titles: sourceTitles(graph), inflections: true, compounds: true });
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
