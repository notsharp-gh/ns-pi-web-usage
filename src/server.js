// PI WEB server entry — runs inside pi-web-sessiond.
//
// Fetches provider usage/quota/balance through @narumitw/pi-usage (the same
// adapters and query path as the terminal extension), caches the last result
// in the plugin's persistent dataDirectory, and serves snapshots to the
// browser entry. Credentials come from Pi's stored credentials (auth.json in
// the agent dir) or environment variables — never from the browser, plugin
// settings, or anything under the browser-public root.
//
// Requests:
//   "usage"   -> cached snapshot immediately (kicks a first refresh if empty)
//   "refresh" -> starts a refresh (deduplicated), returns at once
// The browser polls "usage" after a refresh; refreshes can outlive one
// request, so requests never block on the full provider sweep.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
	adapterForProvider,
	queryProviderUsage,
} from "@narumitw/pi-usage/src/query.ts";
import { redactUsageError } from "@narumitw/pi-usage/src/core.ts";

const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
const QUERY_TIMEOUT_MS = 15_000;
const QUERY_CONCURRENCY = 2;
const CACHE_VERSION = 1;

// Provider candidates for v1: API-key style providers with a bearer header.
// OAuth-heavy flows (Codex/ChatGPT, GitHub Copilot, Anthropic OAuth) and
// target-selection providers (Fireworks, Command Code) are out of scope; they
// need Pi's extension-context auth resolution this plugin does not have.
const CANDIDATES = [
	// modelBaseUrl: some adapters derive their usage endpoints from
	// auth.model.baseUrl (queryZaiUsage -> zaiOrigin); provide the provider's
	// official origin where the bundled query path needs it.
	{ id: "zai", env: ["ZAI_API_KEY"], modelBaseUrl: "https://api.z.ai" },
	{ id: "deepseek", env: ["DEEPSEEK_API_KEY"] },
	{ id: "openrouter", env: ["OPENROUTER_API_KEY"] },
	{ id: "xai", env: ["XAI_API_KEY"] },
	{ id: "mistral", env: ["MISTRAL_API_KEY"] },
	{ id: "moonshotai", env: ["MOONSHOT_API_KEY", "MOONSHOTAI_API_KEY"] },
	{ id: "kimi-coding", env: ["KIMI_API_KEY"] },
	{ id: "baseten", env: ["BASETEN_API_KEY"] },
	{ id: "vercel-ai-gateway", env: ["VERCEL_AI_GATEWAY_API_KEY"] },
	{ id: "opencode-zen", env: ["OPENCODE_ZEN_API_KEY"] },
	{ id: "minimax", env: ["MINIMAX_API_KEY"] },
];

// Stored credentials are read from the agent dir at query time. The coding
// agent package is host-provided in the daemon; a dynamic import keeps this
// module loadable (and testable) where that package is absent.
async function readStoredKey(providerId) {
	try {
		const { readStoredCredential } = await import(
			"@earendil-works/pi-coding-agent"
		);
		const credential = readStoredCredential(providerId);
		if (
			credential &&
			typeof credential.key === "string" &&
			credential.key !== ""
		) {
			return { key: credential.key, source: "stored" };
		}
	} catch {
		// Host package unavailable (e.g. unit tests) — fall through to env.
	}
	return undefined;
}

function readEnvKey(envNames) {
	for (const name of envNames) {
		const value = process.env[name];
		if (typeof value === "string" && value !== "") {
			return { key: value, source: "env" };
		}
	}
	return undefined;
}

function classifyError(error) {
	const raw = String(error?.message ?? error ?? "");
	let redacted;
	try {
		redacted = redactUsageError(raw);
	} catch {
		redacted = "request failed";
	}
	if (error?.name === "AbortError" || /timed? ?out|abort/i.test(raw)) {
		return { state: "unreachable", message: redacted };
	}
	if (/\b401\b|\b403\b|unauthorized|invalid.{0,20}key|authentication/i.test(raw)) {
		return { state: "auth-failed", message: redacted };
	}
	return { state: "unreachable", message: redacted };
}

function fingerprintKey(key) {
	return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

async function queryProvider(provider, signal) {
	const { id, key, modelBaseUrl } = provider;
	const adapter = adapterForProvider(id);
	if (!adapter) {
		return {
			id,
			displayName: id,
			state: "error",
			fetchedAt: new Date().toISOString(),
			error: "No usage adapter found for this provider.",
		};
	}
	const auth = {
		headers: { Authorization: `Bearer ${key}` },
		apiKey: key,
		fingerprint: `pi-web-usage:${id}:${fingerprintKey(key)}`,
		secrets: [key],
		auth: { apiKey: key },
		// Some adapters read auth.model.baseUrl to derive usage endpoints.
		model: modelBaseUrl === undefined ? undefined : { baseUrl: modelBaseUrl },
	};
	// Static credentials: no auth staleness to guard between requests.
	const guard = async () => {};
	try {
		const report = await queryProviderUsage(
			adapter,
			auth,
			signal,
			QUERY_TIMEOUT_MS,
			guard,
		);
		return {
			id,
			displayName: adapter.displayName ?? id,
			state: "fresh",
			fetchedAt: new Date().toISOString(),
			capturedAt: report.capturedAt,
			metrics: report.metrics ?? [],
			// Full display shape: window buckets + plan notes + semantics are
			// where subscription providers (Z.AI) carry their data.
			buckets: report.buckets ?? [],
			notes: report.notes ?? [],
			semantics: report.semantics ?? null,
			...(report.accountLabel === undefined ? {} : { accountLabel: report.accountLabel }),
		};
	} catch (error) {
		if (signal.aborted) throw error;
		const { state, message } = classifyError(error);
		return {
			id,
			displayName: adapter.displayName ?? id,
			state,
			fetchedAt: new Date().toISOString(),
			error: message,
		};
	}
}

async function mapWithConcurrency(items, limit, worker) {
	const results = new Array(items.length);
	let next = 0;
	const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (next < items.length) {
			const index = next++;
			results[index] = await worker(items[index], index);
		}
	});
	await Promise.all(runners);
	return results;
}

export default {
	apiVersion: 5,
	name: "Usage",
	activate(context) {
		const { dataDirectory, logger, lifetimeSignal } = context;
		const cachePath = `${dataDirectory}/usage-cache.json`;

		let snapshot = {
			version: CACHE_VERSION,
			generatedAt: new Date(0).toISOString(),
			refreshing: false,
			providers: [],
		};
		let refreshPromise = undefined;
		let timer = undefined;
		let disposed = false;

		async function loadCache() {
			try {
				const raw = await readFile(cachePath, "utf8");
				const parsed = JSON.parse(raw);
				if (parsed && parsed.version === CACHE_VERSION && Array.isArray(parsed.providers)) {
					snapshot = {
						version: CACHE_VERSION,
						generatedAt: parsed.generatedAt ?? new Date(0).toISOString(),
						refreshing: false,
						providers: parsed.providers,
					};
					logger?.info?.(
						{ providers: snapshot.providers.length },
						"usage cache loaded",
					);
				}
			} catch {
				// No cache yet (fresh dataDirectory) — first refresh populates it.
			}
		}

		async function persistCache() {
			await mkdir(dirname(cachePath), { recursive: true });
			const { refreshing: _refreshing, ...persistable } = snapshot;
			await writeFile(cachePath, `${JSON.stringify(persistable, null, 2)}\n`);
		}

		async function refreshAll() {
			if (refreshPromise) return refreshPromise;
			refreshPromise = (async () => {
				snapshot.refreshing = true;
				try {
					const configured = [];
					for (const candidate of CANDIDATES) {
						const keyInfo =
							(await readStoredKey(candidate.id)) ??
							readEnvKey(candidate.env);
						if (keyInfo) configured.push({ ...candidate, key: keyInfo.key });
					}
					const results = await mapWithConcurrency(
						configured,
						QUERY_CONCURRENCY,
						(provider) => queryProvider(provider, lifetimeSignal),
					);
					if (disposed) return;
					snapshot = {
						version: CACHE_VERSION,
						generatedAt: new Date().toISOString(),
						refreshing: false,
						providers: results,
					};
					await persistCache();
					logger?.info?.(
						{ providers: results.length },
						"usage refresh complete",
					);
				} catch (error) {
					snapshot.refreshing = false;
					logger?.warn?.({ error: String(error) }, "usage refresh failed");
				} finally {
					refreshPromise = undefined;
				}
			})();
			return refreshPromise;
		}

		function scheduleRefreshes() {
			timer = setInterval(() => {
				void refreshAll();
			}, REFRESH_INTERVAL_MS);
		}

		return {
			start: async () => {
				await loadCache();
				scheduleRefreshes();
				// Populate an empty cache without blocking activation.
				if (snapshot.providers.length === 0) void refreshAll();
			},
			dispose: () => {
				disposed = true;
				if (timer) clearInterval(timer);
			},
			health: async () => ({ status: "healthy" }),
			peer: {
				request({ operation }) {
					if (operation === "usage") {
						if (
							snapshot.providers.length === 0 &&
							!snapshot.refreshing &&
							!refreshPromise
						) {
							void refreshAll();
						}
						return snapshot;
					}
					if (operation === "refresh") {
						void refreshAll();
						return { started: true };
					}
					throw new Error(`Unknown operation: ${operation}`);
				},
			},
		};
	},
};
