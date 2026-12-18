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
2. Copy built folder → `/root/.web/plugins`… precisely: `pi-web-data` volume → `/root/.pi-web/plugins/pi-web-usage`.
3. Optional Pi-package registration: `pi install /root/.pi-web/plugins/pi-web-usage` (one-shot container with both volumes).
4. Enable in Settings → PI WEB plugins → restart sessiond → reload browser.

## Testing

Panel without workspace; instant paint; cache file written; live rows for configured providers; failure modes (auth-failed / unreachable / stale); refresh round-trip; journalctl evidence; no secrets in `browser/`.

## Cleanup

Disable → daemon restart → remove plugins-dir copy / `pi remove` → cache gone with plugin dataDirectory.

## Wrapper patch — `pi web build` (PENDING, apply in the pi-sandbox repo)

The pi-sandbox repo is not mounted in the plugin session; apply this patch in
a session from that directory (or host-side). Generic for any local pi-web
plugin — nothing plugin-specific in the wrapper.

**1. `pi.sh` — add a `build` verb inside `web_pi`'s case (after `add`'s
block, before `remove`):**

```sh
        build)
            if [ $# -eq 0 ]; then
                set -- "$PWD"
            fi
            for _dir in "$@"; do
                _abs=$(readlink -f "$_dir" 2>/dev/null) || { echo "pi: not a directory: $_dir" >&2; continue; }
                [ -d "$_abs" ] || { echo "pi: not a directory: $_dir" >&2; continue; }
                if ! grep -q '"build"' "$_abs/package.json" 2>/dev/null; then
                    echo "pi: no build script in $_abs/package.json — nothing to build" >&2
                    continue
                fi
                echo "pi: building $(basename "$_abs") inside the image..."
                if podman run --rm -v "$_abs:$_abs" -w "$_abs" "$IMAGE" -- \
                    sh -c 'npm install --no-fund --no-audit && npm run build'; then
                    if grep -q '"piWeb"' "$_abs/package.json" 2>/dev/null; then
                        base=$(basename "$_abs")
                        podman run --rm -v pi-web-data:/root/.pi-web -v "$_abs:/src:ro" "$IMAGE" \
                            sh -c "rm -rf '/root/.pi-web/plugins/$base' && cp -a /src '/root/.pi-web/plugins/$base'"
                        echo "pi: installed to pi-web-data:/root/.pi-web/plugins/$base"
                        echo "pi: backend changed -> systemctl --user restart pi-web-sessiond (when idle)"
                        echo "pi: browser-only change -> reload the browser tab"
                    else
                        echo "pi: no piWeb.plugins in package.json — built only, nothing installed"
                    fi
                else
                    echo "pi: build failed" >&2
                fi
            done
            ;;
```

**2. `pi.sh` usage/help text** — extend the verbs line:
`pi web <verb>     add | build | remove | start | restart | stop | logs | doctor`
and add example `pi web build           # build + install a local plugin (default: $PWD)`.

**3. `tests/smoke.sh`** — wiring check (suite grows by one):

```sh
check "pi web build verb wired" "PI_WEB_BUILD_OK" \
    sh -c "grep -q '^        build)' '$ROOT/pi.sh' \
        && grep -q 'pi-web-data' '$ROOT/pi.sh' \
        && grep -q 'no build script in' '$ROOT/pi.sh' \
        && echo PI_WEB_BUILD_OK"
```

**4. pi-sandbox README** — "When to run what" row: `build + install a local
pi-web plugin` → `pi web build`; mention in the pi-web Run section that
`pi web build` replaces the manual podman build/install two-step.

Notes: `rm -rf` before `cp -a` makes re-installs replace cleanly (without it,
the second install nests `src/` inside the target); plain verb (no flag) is
deliberately scoped under `web` so it can never shadow a future upstream
`pi plugin …` command; dir arguments with whitespace are unsupported (same
as project mounts).

## Scope guards (pending implementation)

- [ ] `EnvironmentFile` in the `pi-web-sessiond` Quadlet for env-key providers (currently *not configured* shows for them).
- [ ] OAuth-heavy providers (Codex/ChatGPT, GitHub Copilot, Anthropic OAuth) — need extension-context auth; not queried in v1.
- [ ] Target-selection providers (Fireworks, Command Code resets) — out of scope; panel is read-only.
- [ ] Plugin settings UI — none in v1.
