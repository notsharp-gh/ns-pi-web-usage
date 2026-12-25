// Build: bundles the browser entry (Lit inlined) into browser/ and the server
// entry into dist/server.js. Host-provided modules stay external in the server
// bundle — the session daemon resolves them at runtime.
import { build } from "esbuild";

const common = {
	bundle: true,
	format: "esm",
	sourcemap: false,
	minify: false,
	logLevel: "info",
};

// Browser: application panel; Lit is bundled in. Everything under browser/ is
// served browser-public — keep that directory free of anything else.
await build({
	...common,
	entryPoints: ["src/panel.js"],
	platform: "browser",
	target: "es2022",
	outfile: "browser/panel.js",
});

// Server: runs in the session daemon. The coding-agent package (and the other
// host packages) are provided by the daemon at runtime; @narumitw/pi-usage is
// bundled in so the installed plugin folder is self-contained.
await build({
	...common,
	entryPoints: ["src/server.js"],
	platform: "node",
	target: "node22",
	outfile: "dist/server.js",
	external: [
		"@earendil-works/pi-coding-agent",
		"@earendil-works/pi-ai",
		"@earendil-works/pi-tui",
		"@jmfederico/pi-web",
	],
});
