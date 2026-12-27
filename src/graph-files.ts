/**
 * Read-only access to a LearnHarness learning-data folder.
 *
 * Nothing here writes, creates or renames anything. The ledger merge follows
 * LearnHarness `getGraph` (src/core/graph.ts) and the format check follows
 * `assertGraphFormat` (src/store/graph-format.ts); the data-folder resolution
 * follows `resolveMcpDataDir` from LearnHarness PR #1215. See NOTICE.md.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The newest graph format this plugin understands (LearnHarness CURRENT_GRAPH_FORMAT_VERSION). */
export const SUPPORTED_GRAPH_FORMAT = 1;

export interface ProvenancePoint {
	chatId: string;
	messageId: string;
}

export interface Proposition {
	id: string;
	name: string;
	statement: string;
	aliases: string[];
	createdAt: string;
	provenance: ProvenancePoint[];
}

export interface Chain {
	id: string;
	premises: string[];
	conclusion: string;
	createdAt: string;
	provenance: ProvenancePoint[];
}

/** Where a proposition came from: a tutoring session, an imported note, or a record that no longer exists. */
export interface SourceInfo {
	id: string;
	kind: "session" | "note" | "unknown";
	title: string;
	/** ISO time the session was created or the note was imported. */
	date?: string;
	/** Exact session kind for sessions: "teach", "practice" or a plugin kind "<pluginId>:<localId>". */
	sessionKind?: string;
	/** The session's shape: native kinds by their mapping, plugin kinds by their saved binding. */
	sessionShape?: SessionShape;
}

export type SessionShape = "teaching" | "practice" | "free";

export interface KnowledgeGraph {
	propositions: Proposition[];
	byId: Map<string, Proposition>;
	chains: Chain[];
	sources: Map<string, SourceInfo>;
	/** Latest modification time of the ledger files, ISO, or null when there is no graph yet. */
	lastChange: string | null;
}

export type GraphReadErrorCode = "data-missing" | "data-unsafe" | "format-newer";

/** Errors whose messages are safe to show the model: no paths, no file contents. */
export class GraphReadError extends Error {
	constructor(readonly code: GraphReadErrorCode, message: string) {
		super(message);
		this.name = "GraphReadError";
	}
}

// ─── Data folder ─────────────────────────────────────────────────────────────

/** The desktop app's default data folder (userData/data). */
export function desktopDefaultDataDir(platform = process.platform, env = process.env, home = os.homedir()): string {
	if (platform === "darwin") return path.join(home, "Library", "Application Support", "LearnHarness", "data");
	if (platform === "win32") return path.join(env.APPDATA || path.join(home, "AppData", "Roaming"), "LearnHarness", "data");
	return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "LearnHarness", "data");
}

/** `--data`, then LH_DATA_DIR, then the desktop default. A symlinked or non-directory folder is refused. */
export function resolveDataDir(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
	const chosen = path.resolve(explicit || env.LH_DATA_DIR || desktopDefaultDataDir(process.platform, env));
	const stat = fs.lstatSync(chosen, { throwIfNoEntry: false });
	if (!stat) throw new GraphReadError("data-missing", "The LearnHarness data folder was not found. Check the --data path in your MCP client config (the plugin's settings page shows it).");
	if (stat.isSymbolicLink() || !stat.isDirectory()) throw new GraphReadError("data-unsafe", "The LearnHarness data folder is not a plain directory, so it was not read.");
	return fs.realpathSync(chosen);
}

// ─── Ledger parsing and merge (pure) ─────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isString = (v: unknown): v is string => typeof v === "string";
const isPoint = (v: unknown): v is ProvenancePoint => isRecord(v) && isString(v.chatId) && isString(v.messageId);

export function isNodeLine(v: unknown): v is Proposition {
	return isRecord(v) && isString(v.id) && isString(v.name) && isString(v.statement) &&
		Array.isArray(v.aliases) && v.aliases.every(isString) && isString(v.createdAt) &&
		Array.isArray(v.provenance) && v.provenance.every(isPoint);
}

export function isChainLine(v: unknown): v is Chain {
	return isRecord(v) && isString(v.id) && Array.isArray(v.premises) && v.premises.length > 0 &&
		v.premises.every(isString) && isString(v.conclusion) && Array.isArray(v.provenance) &&
		v.provenance.every(isPoint) && isString(v.createdAt);
}

/** One JSON value per line; blank and malformed lines are skipped, as the host does. */
export function parseJsonl(text: string): unknown[] {
	const out: unknown[] = [];
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		try { out.push(JSON.parse(trimmed)); } catch { /* skipped like the host */ }
	}
	return out;
}

const samePoint = (a: ProvenancePoint, b: ProvenancePoint) => a.chatId === b.chatId && a.messageId === b.messageId;
const chainKey = (premises: readonly string[], conclusion: string) => `${[...premises].sort().join("+")}>${conclusion}`;

/** Merge append-only ledger lines like LearnHarness getGraph: the first node line
 * defines a proposition and later lines add phrasings and provenance; chains merge by
 * (premises, conclusion) with provenance unioned. Two small differences: a phrasing equal
 * to the statement is not repeated as an alias, and chains with a missing endpoint are dropped. */
export function mergeLedger(nodeLines: readonly unknown[], chainLines: readonly unknown[]): { propositions: Proposition[]; chains: Chain[] } {
	const byId = new Map<string, Proposition>();
	for (const line of nodeLines) {
		if (!isNodeLine(line)) continue;
		const existing = byId.get(line.id);
		if (!existing) {
			byId.set(line.id, { id: line.id, name: line.name, statement: line.statement, aliases: [...line.aliases], createdAt: line.createdAt, provenance: [...line.provenance] });
			continue;
		}
		for (const phrasing of [line.statement, ...line.aliases]) {
			if (phrasing.length > 0 && phrasing !== existing.statement && !existing.aliases.includes(phrasing)) existing.aliases.push(phrasing);
		}
		for (const pt of line.provenance) if (!existing.provenance.some((q) => samePoint(q, pt))) existing.provenance.push(pt);
	}
	const chains: Chain[] = [];
	const byKey = new Map<string, Chain>();
	for (const line of chainLines) {
		if (!isChainLine(line)) continue;
		const key = chainKey(line.premises, line.conclusion);
		const existing = byKey.get(key);
		if (existing) {
			for (const pt of line.provenance) if (!existing.provenance.some((q) => samePoint(q, pt))) existing.provenance.push(pt);
			continue;
		}
		const chain: Chain = { id: line.id, premises: [...line.premises], conclusion: line.conclusion, createdAt: line.createdAt, provenance: [...line.provenance] };
		byKey.set(key, chain);
		chains.push(chain);
	}
	// Chains whose endpoints were deleted cannot be explained; drop them.
	const live = chains.filter((c) => byId.has(c.conclusion) && c.premises.every((p) => byId.has(p)));
	return { propositions: [...byId.values()], chains: live };
}

/** Graph format sidecar: missing or corrupt reads as version 1, newer versions are refused. */
export function checkFormat(raw: string | null): void {
	if (raw === null) return;
	let version: unknown;
	try { version = (JSON.parse(raw) as { version?: unknown }).version; } catch { return; }
	if (typeof version === "number" && Number.isInteger(version) && version > SUPPORTED_GRAPH_FORMAT) {
		throw new GraphReadError("format-newer", `Your LearnHarness graph uses format version ${version}, but Knowledge MCP understands only version ${SUPPORTED_GRAPH_FORMAT}. Update the Knowledge MCP plugin.`);
	}
}

// ─── File reading with a change-aware cache ──────────────────────────────────

const SAFE_ID = /^[A-Za-z0-9_-]{1,200}$/;
const GRAPH_FILES = ["format.json", "nodes.jsonl", "chains.jsonl", "sources.json", "source-organization.json"] as const;

interface FileSignature { mtimeMs: number; size: number }

/** Read a regular file inside `dir`; symlinks and other file types are refused (treated as absent). */
function readPlainFile(dir: string, name: string): { text: string; sig: FileSignature } | null {
	const file = path.join(dir, name);
	const stat = fs.lstatSync(file, { throwIfNoEntry: false });
	if (!stat || !stat.isFile()) return null;
	return { text: fs.readFileSync(file, "utf8"), sig: { mtimeMs: stat.mtimeMs, size: stat.size } };
}

function statSignature(dir: string, name: string): string {
	const stat = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
	return stat && stat.isFile() ? `${stat.mtimeMs}:${stat.size}` : "-";
}

function parseObject(text: string | undefined): Record<string, unknown> {
	if (text === undefined) return {};
	try {
		const value = JSON.parse(text);
		return isRecord(value) ? value : {};
	} catch { return {}; }
}

interface ChatTitle { title: string; createdAt?: string; kind: string; shape: SessionShape; sig: string }

const PLUGIN_KIND_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BOUND_PLUGIN_CHAT_VERSION = 3;
const isShape = (v: unknown): v is SessionShape => v === "teaching" || v === "practice" || v === "free";
const isRecordKindRef = (v: unknown) => v === "graph" || (isString(v) && PLUGIN_KIND_ID.test(v));

/** Shape of a saved chat, following LearnHarness `savedSessionKindBinding` and `sessionShapeOf`
 * (src/core/session-kinds.ts): a plugin kind's shape comes from the binding saved in a version-3
 * record; anything else, including a plugin kind without a valid binding, reads by the native
 * mapping (practice is practice, everything else is teaching). */
export function sessionShapeOfRecord(record: Record<string, unknown>): SessionShape {
	const kind = record.kind;
	const binding = record.sessionKindBinding;
	if (record.version === BOUND_PLUGIN_CHAT_VERSION && isString(kind) && PLUGIN_KIND_ID.test(kind) && isRecord(binding) && isShape(binding.shape)) {
		const lifecycleOk = binding.lifecycle === undefined || (binding.lifecycle === "selected" && binding.shape !== "free");
		const recordOk = binding.recordKindId === undefined || isRecordKindRef(binding.recordKindId);
		if (lifecycleOk && recordOk) return binding.shape;
	}
	return kind === "practice" ? "practice" : "teaching";
}

/** Reads the graph lazily and re-reads only what changed since the last call. */
export function createGraphReader(dataDir: string) {
	const graphDir = path.join(dataDir, "graph");
	const chatsDir = path.join(dataDir, "chats");
	let cachedSignature = "";
	let cached: KnowledgeGraph | null = null;
	const chatTitles = new Map<string, ChatTitle>();

	function chatTitle(id: string): ChatTitle | null {
		if (!SAFE_ID.test(id)) return null;
		const sig = statSignature(chatsDir, `${id}.json`);
		if (sig === "-") { chatTitles.delete(id); return null; }
		const known = chatTitles.get(id);
		if (known && known.sig === sig) return known;
		const file = readPlainFile(chatsDir, `${id}.json`);
		if (!file) return null;
		const record = parseObject(file.text);
		if (!isString(record.title)) return null;
		const entry: ChatTitle = {
			title: record.title,
			createdAt: isString(record.createdAt) ? record.createdAt : undefined,
			kind: isString(record.kind) ? record.kind : "teach",
			shape: sessionShapeOfRecord(record),
			sig,
		};
		chatTitles.set(id, entry);
		return entry;
	}

	function read(): KnowledgeGraph {
		const dirStat = fs.lstatSync(dataDir, { throwIfNoEntry: false });
		if (!dirStat) throw new GraphReadError("data-missing", "The LearnHarness data folder is gone. Check the --data path in your MCP client config.");
		if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) throw new GraphReadError("data-unsafe", "The LearnHarness data folder is not a plain directory, so it was not read.");
		const graphStat = fs.lstatSync(graphDir, { throwIfNoEntry: false });
		if (graphStat && (graphStat.isSymbolicLink() || !graphStat.isDirectory())) throw new GraphReadError("data-unsafe", "The graph folder is not a plain directory, so it was not read.");

		const graphSig = graphStat ? GRAPH_FILES.map((f) => statSignature(graphDir, f)).join("|") : "none";
		const files = graphStat ? Object.fromEntries(GRAPH_FILES.map((f) => [f, readPlainFile(graphDir, f)])) as Record<(typeof GRAPH_FILES)[number], ReturnType<typeof readPlainFile>> : null;
		checkFormat(files?.["format.json"]?.text ?? null);

		const nodeLines = files?.["nodes.jsonl"] ? parseJsonl(files["nodes.jsonl"].text) : [];
		const chainLines = files?.["chains.jsonl"] ? parseJsonl(files["chains.jsonl"].text) : [];
		const sourceIds = new Set<string>();
		for (const line of [...nodeLines, ...chainLines]) {
			if (isRecord(line) && Array.isArray(line.provenance)) for (const pt of line.provenance) if (isPoint(pt)) sourceIds.add(pt.chatId);
		}
		const chatSig = [...sourceIds].sort().map((id) => `${id}=${SAFE_ID.test(id) ? statSignature(chatsDir, `${id}.json`) : "-"}`).join(",");
		const signature = `${graphSig}#${chatSig}`;
		if (cached && signature === cachedSignature) return cached;

		const { propositions, chains } = mergeLedger(nodeLines, chainLines);
		const notes = parseObject(files?.["sources.json"]?.text);
		const placements = parseObject(files?.["source-organization.json"]?.text).placements;
		const sources = new Map<string, SourceInfo>();
		for (const id of sourceIds) {
			const chat = chatTitle(id);
			if (chat) { sources.set(id, { id, kind: "session", title: chat.title, date: chat.createdAt, sessionKind: chat.kind, sessionShape: chat.shape }); continue; }
			const note = notes[id];
			if (isRecord(note) && isString(note.filePath)) {
				const placement = isRecord(placements) ? placements[id] : undefined;
				const name = isRecord(placement) && isString(placement.name) && placement.name.trim() ? placement.name : note.filePath;
				sources.set(id, { id, kind: "note", title: name, date: isString(note.importedAt) ? note.importedAt : undefined });
				continue;
			}
			sources.set(id, { id, kind: "unknown", title: "a deleted session or note" });
		}
		const mtimes = [files?.["nodes.jsonl"]?.sig.mtimeMs, files?.["chains.jsonl"]?.sig.mtimeMs].filter((m): m is number => m !== undefined);
		cached = {
			propositions,
			byId: new Map(propositions.map((p) => [p.id, p])),
			chains,
			sources,
			lastChange: mtimes.length ? new Date(Math.max(...mtimes)).toISOString() : null,
		};
		cachedSignature = signature;
		return cached;
	}

	return { read, dataDir };
}
