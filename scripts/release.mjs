/** Build the catalog ZIP and preflight it in a throwaway LearnHarness profile.
 *
 *   node scripts/release.mjs [--graph-from <data folder>] [--screenshot <file.png>]
 *
 * 1. Zips the contents of dist/ to release/knowledge-mcp-<version>.zip and checks it
 *    against the catalog rules in LearnHarness docs/plugin-authoring.md.
 * 2. Extracts the ZIP (not dist/) into a scratch data folder under the OS temp dir, enables
 *    Community plugins and the plugin there, and starts the LearnHarness standalone server
 *    from the checkout at LH_CHECKOUT (default ../learnharness, needs a production build).
 * 3. Checks the plugin is active, calls its backend, restarts the server and checks again,
 *    then optionally screenshots its settings page with Playwright.
 *
 * --graph-from copies graph/ and chats/ from a data folder into the scratch profile, so the
 * page shows real counts. Nothing is ever written outside the scratch folder and release/. */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : undefined; };
const checkout = path.resolve(root, process.env.LH_CHECKOUT ?? "../learnharness");
const fail = (message) => { console.error(`[release] FAIL: ${message}`); process.exit(1); };
const ok = (message) => console.log(`[release] ok: ${message}`);

// ─── 1. ZIP ─────────────────────────────────────────────────────────────────
const dist = path.join(root, "dist");
const manifest = JSON.parse(fs.readFileSync(path.join(dist, "manifest.json"), "utf8"));
const source = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
if (JSON.stringify(manifest) !== JSON.stringify(source)) fail("dist/manifest.json differs from manifest.json; run npm run build");
const version = manifest.version;
if (!/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/.test(version)) fail(`version ${version} is not plain x.y.z`);
const zipName = `${manifest.id}-${version}.zip`;
const releaseDir = path.join(root, "release");
fs.mkdirSync(releaseDir, { recursive: true });
const zip = path.join(releaseDir, zipName);
fs.rmSync(zip, { force: true });
const files = fs.readdirSync(dist).sort();
for (const f of files) {
	const st = fs.lstatSync(path.join(dist, f));
	if (!st.isFile()) fail(`dist/${f} is not a regular file`);
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f)) fail(`dist/${f} has a non-portable name`);
	if (st.size > 16 * 1024 * 1024) fail(`dist/${f} is over 16 MiB`);
}
// -X drops extra attributes; -D omits directory entries; deflate is zip's default.
execFileSync("zip", ["-X", "-D", "-q", zip, ...files], { cwd: dist });
execFileSync("unzip", ["-tq", zip]);
const listing = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n");
if (JSON.stringify(listing.sort()) !== JSON.stringify(files)) fail(`ZIP lists ${listing} but dist has ${files}`);
const size = fs.statSync(zip).size;
if (size > 16 * 1024 * 1024) fail("ZIP is over 16 MiB");
for (const entry of [manifest.main, manifest.backend, manifest.styles].filter(Boolean)) if (!listing.includes(entry)) fail(`declared entry ${entry} missing`);
ok(`${zipName}: ${listing.length} files, ${(size / 1024).toFixed(0)} KiB (${listing.join(", ")})`);

// ─── 2. Throwaway profile ───────────────────────────────────────────────────
const standalone = path.join(checkout, ".next/standalone");
if (!fs.existsSync(path.join(standalone, "server.js"))) fail(`${standalone}/server.js missing; build LearnHarness first`);
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-mcp-preflight-")));
const data = path.join(home, "data");
const pluginDist = path.join(data, "plugins", manifest.id, "dist");
fs.mkdirSync(pluginDist, { recursive: true });
execFileSync("unzip", ["-q", zip, "-d", pluginDist]);
const archived = JSON.parse(fs.readFileSync(path.join(pluginDist, "manifest.json"), "utf8"));
if (archived.id !== manifest.id || archived.version !== version || archived.apiVersion !== 1) fail("archived manifest identity mismatch");
const graphFrom = arg("--graph-from");
if (graphFrom) for (const dir of ["graph", "chats"]) if (fs.existsSync(path.join(graphFrom, dir))) fs.cpSync(path.join(graphFrom, dir), path.join(data, dir), { recursive: true });
fs.writeFileSync(path.join(data, "plugins-state.json"), JSON.stringify({ version: 1, communityEnabled: true, enabled: { [manifest.id]: true } }));
fs.writeFileSync(path.join(home, "auth.json"), "{}\n");
ok(`scratch profile ${home}${graphFrom ? " (graph copied in)" : " (empty graph)"}`);

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
let log = "";
function start() {
	const child = spawn(process.execPath, [path.join(standalone, "server.js")], {
		cwd: standalone,
		env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, NODE_ENV: "production", PORT: String(port), HOSTNAME: "127.0.0.1", LH_DATA_DIR: data, LH_AUTH_FILE: path.join(home, "auth.json"), LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	child.stdout.on("data", (b) => (log += b));
	child.stderr.on("data", (b) => (log += b));
	return child;
}
const stop = (child) => new Promise((resolve) => { child.once("exit", resolve); child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 5000).unref(); });
async function waitUp() {
	for (let i = 0; i < 120; i++) { try { const r = await fetch(`${base}/api/plugins`); if (r.ok) return; } catch {} await new Promise((r) => setTimeout(r, 500)); }
	fail(`server did not start:\n${log.slice(-2000)}`);
}
async function checkActive(label) {
	let info;
	for (let i = 0; i < 40; i++) {
		const list = await (await fetch(`${base}/api/plugins`)).json();
		const plugins = list.plugins ?? list;
		info = (Array.isArray(plugins) ? plugins : Object.values(plugins)).find((p) => p.id === manifest.id);
		if (info?.status === "active" || info?.status === "running" || info?.status === "ready") break;
		await new Promise((r) => setTimeout(r, 250));
	}
	if (!info) fail(`${label}: plugin not listed`);
	if (!["active", "running", "ready"].includes(info.status)) fail(`${label}: status ${info.status} ${JSON.stringify(info.diagnostics ?? info.error ?? "")}`);
	const r = await fetch(`${base}/api/plugins/${manifest.id}/call`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ operation: "info", input: {} }) });
	const body = await r.json();
	const result = body.result ?? body;
	if (!r.ok || !result.serverPath) fail(`${label}: backend info call failed: ${r.status} ${JSON.stringify(body).slice(0, 400)}`);
	if (!result.serverPath.startsWith(pluginDist)) fail(`${label}: serverPath ${result.serverPath} is not inside the installed package`);
	ok(`${label}: plugin ${info.status}, backend reports ${result.ok ? `${result.propositions} propositions, ${result.chains} chains` : `error: ${result.error}`}`);
	return result;
}

let server = start();
try {
	await waitUp();
	const first = await checkActive("first start");
	// The registered command must launch the installed server and answer over MCP.
	const probe = execFileSync(process.execPath, ["-e", `
		const { spawn } = require("node:child_process");
		const c = spawn(process.execPath, [${JSON.stringify(first.serverPath)}, "--data", ${JSON.stringify(data)}]);
		c.stdout.once("data", (d) => { console.log(String(d).includes('"serverInfo"') ? "MCP_OK" : "MCP_BAD"); c.kill(); });
		c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "preflight", version: "0" } } }) + "\\n");
	`], { encoding: "utf8", timeout: 15000 });
	if (!probe.includes("MCP_OK")) fail("installed mcp-server.mjs did not answer initialize");
	ok("installed mcp-server.mjs answers MCP initialize");
	await stop(server);
	server = start();
	await waitUp();
	await checkActive("after restart");

	const shot = arg("--screenshot");
	if (shot) {
		// Playwright is not a dependency; point PLAYWRIGHT_DIR at any installed copy.
		const candidates = [process.env.PLAYWRIGHT_DIR, path.join(checkout, "node_modules/playwright")].filter(Boolean);
		const dir = candidates.find((d) => fs.existsSync(path.join(d, "index.mjs")));
		if (!dir) fail("no Playwright found for --screenshot; set PLAYWRIGHT_DIR");
		const { chromium } = await import(path.join(dir, "index.mjs"));
		const browser = await chromium.launch();
		const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
		await page.goto(base, { waitUntil: "networkidle" });
		// The settings dialog listens for this event to open on a plugin's page.
		await page.evaluate((id) => window.dispatchEvent(new CustomEvent("lh:open-plugin-settings", { detail: id })), manifest.id);
		try {
			await page.getByText("Claude Code", { exact: true }).first().waitFor({ timeout: 15000 });
		} catch (error) {
			await page.screenshot({ path: path.resolve(shot).replace(/\.png$/, ".failed.png") });
			throw error;
		}
		await page.waitForTimeout(500);
		await page.screenshot({ path: path.resolve(shot) });
		await browser.close();
		ok(`settings page screenshot: ${path.resolve(shot)}`);
	}
} finally {
	await stop(server);
	fs.rmSync(home, { recursive: true, force: true });
}
ok(`preflight passed; removed scratch profile. Upload ${path.relative(root, zip)} as the release's only asset.`);
