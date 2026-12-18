# PLAN — pi-web-usage

Decision-complete plan as approved. Status markers: [x] done, [ ] pending.

## Goal

A PI WEB **Usage** application panel (visible without a workspace) showing provider usage/quota/balance by reusing `@narumitw/pi-usage` logic server-side. Credentials never reach the browser. Cached results, manual + timed refresh, explicit states.

## Grounded facts the design relies on

- Plugin API **v5**: browser `contributions.applicationPanels` renders without a workspace; browser calls the paired server via `context.backend.forScope({ kind: "machine" }).request(op, input, { signal })`.
- Server v5 `activate(context)` receives `{ pluginId, packageRoot, dataDirectory, logger, settings, signal, lifetimeSignal }`; returns `{ peer: { request }, start?, dispose?, health? }`.
- `@narumitw/pi-usage` is library-shaped: `adapterForProvider`, `queryProviderUsage(adapter, auth, signal, timeoutMs, guard)`, `redactUsageError` are importable; `query.ts`/`core.ts` closure has **no TUI-kit dependency**, so bundling is clean. Import subpath: `@narumitw/pi-usage/src/query.ts` (+ `src/core.ts`); esbuild resolves the TS sources.
- Credentials resolve via `readStoredCredential` (host-provided `@earendil-works/pi-coding-agent`, imported **lazily** so the bundle loads where it is absent) plus daemon env fallback. `ResolvedUsageAuth` is built directly: bearer header + `apiKey` + `fingerprint` + `secrets` + no-op guard (static credentials).
- auth.json (pi-agent-home volume) currently holds **zai** and **deepseek** keys. The session-daemon container does not receive `.env` — env-key-only providers show *not configured* until the Quadlet gains `EnvironmentFile`.
- Restart matrix (from plugins.md): server-backed install/backend change → `systemctl --user restart pi-web-sessiond` + browser reload; browser-only → tab reload; enablement via Settings → PI WEB plugins.

## Repository

- This folder is its own git repo: `master` = stable/default, `development` = working branch. GitHub remote added later; create the remote **empty** (no README) so the first `git push -u origin development` is clean.
- pi-sandbox parent (if nested) must ignore this path to avoid an embedded-repo gitlink.
- Source committed; build output (`dist/`, `browser/`) gitignored; `package-lock.json` committed.

## Package layout

- `package.json` — `piWeb.plugins[{ id: "usage", browserRoot: "browser", module: "panel.js", serverModule: "dist/server.js" }]`; pinned dev deps: esbuild 0.28.2, lit 3.3.3, @narumitw/pi-usage 0.71.3; peer: @jmfederico/pi-web.
- `src/server.js` — server entry (see below).
- `src/panel.js` — Lit application panel.
- `build.mjs` — esbuild: browser bundle (lit inlined) → `browser/panel.js`; server bundle → `dist/server.js` with externals `@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, `@earendil-works/pi-tui`, `@jmfederico/pi-web`. `@narumitw/pi-usage` bundled in → installed folder self-contained.

## Server design

- Timer refresh every **15 min**; `request("refresh")` deduplicated, returns immediately; `request("usage")` serves the cached snapshot and kicks a first refresh when empty.
- Per provider: stored credential (auth.json) → env fallback → `queryProviderUsage` with 15 s timeout, concurrency 2, no-op guard (static credentials).
- States: `fresh` / `stale` / `auth-failed` / `unreachable` / `not-configured` / `error`; errors redacted via `redactUsageError`; **only metrics + redacted categories leave the server** (no keys in responses or cache).
- Cache: `<dataDirectory>/usage-cache.json` (versioned), loaded at start, written after refreshes.
- Read-only; no settings UI; v1 provider list is API-key/bearer style (zai, deepseek, openrouter, xai, mistral, moonshotai, kimi-coding, baseten, vercel-ai-gateway, opencode-zen, minimax).

## Browser design

- `applicationPanels: [{ id: "usage", title: "Usage" }]`; renders `<pi-web-usage-panel>` (Lit).
- Paints cache instantly; Refresh button → `request("refresh")` + poll; 60 s reload while connected; 30 s ticker keeps "updated X ago" labels honest.
- Styling: `stylesheet-integration@1`, `createController(this, { sharedUi: true })`, `ui-toolbar`/`ui-button`, `--pi-*` tokens.

## Install / activation (podman + Quadlet)

1. Build in pi-sandbox image (real-path mount): `npm install && npm run build`.
2. Copy built folder → `pi-web-data` volume → `/root/.pi-web/plugins/pi-web-usage` (replace: `rm -rf` the target first).
3. Optional Pi-package registration: `pi install /root/.pi-web/plugins/pi-web-usage` (one-shot container with both volumes).
4. Enable in Settings → PI WEB plugins → restart sessiond → reload browser.

## Testing

Panel without workspace; instant paint; cache file written; live rows for configured providers; failure modes (auth-failed / unreachable / stale); refresh round-trip; journalctl evidence; no secrets in `browser/`.

## Cleanup

Disable → daemon restart → remove plugins-dir copy / `pi remove` → cache gone with plugin dataDirectory.

## Wrapper integration

`pi web plugin build` (build a local pi-web plugin inside the image,
install it into the pi-web-data plugins dir, restart the session daemon)
is implemented in the pi-sandbox wrapper (pi.sh), not in this repo; this
repo documents usage only.

## Scope guards (pending implementation)

- [ ] `EnvironmentFile` in the `pi-web-sessiond` Quadlet for env-key providers (currently *not configured* shows for them).
- [ ] OAuth-heavy providers (Codex/ChatGPT, GitHub Copilot, Anthropic OAuth) — need extension-context auth; not queried in v1.
- [ ] Target-selection providers (Fireworks, Command Code resets) — out of scope; panel is read-only.
- [ ] Plugin settings UI — none in v1.
