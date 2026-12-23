import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = path.join(root, "dist");
try {
	if (fs.lstatSync(output).isSymbolicLink()) throw new Error("Refusing to build into a linked directory.");
	try { fs.lstatSync(path.join(output, "data")); throw new Error("Refusing to build over plugin data."); }
	catch (error) { if (error.code !== "ENOENT") throw error; }
} catch (error) { if (error.code !== "ENOENT") throw error; }
fs.rmSync(output, { recursive: true, force: true });
fs.mkdirSync(output, { recursive: true });

const common = { absWorkingDir: root, bundle: true, target: "es2022", minify: true, legalComments: "eof", metafile: true };
const results = [
	await build({ ...common, entryPoints: ["src/main.ts"], outfile: path.join(output, "main.js"), format: "esm", platform: "browser" }),
	await build({ ...common, entryPoints: ["src/backend.ts"], outfile: path.join(output, "backend.cjs"), format: "cjs", platform: "node" }),
	// Standalone: MCP clients run this with plain Node, outside the app.
	await build({
		...common, entryPoints: ["src/mcp-server.ts"], outfile: path.join(output, "mcp-server.mjs"), format: "esm", platform: "node", target: "node20",
		banner: { js: "import { createRequire as __lhCreateRequire } from 'node:module'; const require = __lhCreateRequire(import.meta.url);" },
	}),
];
for (const file of ["manifest.json", "README.md", "LICENSE", "NOTICE.md"]) fs.copyFileSync(path.join(root, file), path.join(output, file));
fs.copyFileSync(path.join(root, "src/styles.css"), path.join(output, "styles.css"));

// Full license text of every bundled runtime dependency.
const notices = new Map();
for (const result of results) for (const input of Object.keys(result.metafile.inputs)) {
	const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
	if (!match) continue;
	const folder = path.resolve(root, match[1]);
	if (notices.has(folder)) continue;
	const pkg = JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"));
	const licenseFiles = fs.readdirSync(folder).filter((file) => /^(licen[sc]e|copying)(\.|$)/i.test(file));
	notices.set(folder, `${pkg.name}@${pkg.version} (${pkg.license})\n${licenseFiles.map((file) => fs.readFileSync(path.join(folder, file), "utf8")).join("\n")}`);
}
fs.writeFileSync(path.join(output, "THIRD-PARTY-LICENSES.txt"), [...notices.values()].join("\n\n----------------------------------------\n\n") + "\n");
for (const entry of ["main.js", "backend.cjs", "mcp-server.mjs", "styles.css"]) console.log(`${entry}: ${fs.statSync(path.join(output, entry)).size} bytes`);
