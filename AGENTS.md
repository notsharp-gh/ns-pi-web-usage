# AGENTS.md — pi-web-usage plugin

Context for agent sessions working in this repository.

## What this is

`pi-web-usage` is a [PI WEB](https://pi-web.dev) plugin (API v5): a **Usage** application panel (visible without a workspace) showing provider usage/quota/balance. It runs a server entry in `pi-web-sessiond` (the session daemon) and a browser panel. It **reuses** `@narumitw/pi-usage` (terminal extension) as a bundled library instead of reimplementing provider logic.

## Hard rules

- **Credentials stay server-side.** Provider keys come from Pi stored credentials (`auth.json` in the agent dir, read via `readStoredCredential`) or the daemon's environment. Never put keys, tokens, or raw credential material in the browser entry, the `browser/` root, plugin settings, or server responses. Errors are redacted (`redactUsageError`) before leaving the server.
- **Reuse, don't reinvent.** Provider queries go through `@narumitw/pi-usage/src/query.ts` (`adapterForProvider`, `queryProviderUsage`) and `src/core.ts` (`redactUsageError`). Do not hand-roll provider HTTP calls.
- **Panel is read-only.** No mutations, no settings writes, no destructive operations.
- **Browser root is public.** Everything under `browser/` is served to the browser; only the built panel bundle belongs there.

## Contracts (API v5)

- Browser: `@jmfederico/pi-web` `dist/plugin-api.d.ts`; server: `dist/server-plugin-api.d.ts` (on the installed package, e.g. `/root/.pi/agent/npm/node_modules/@jmfederico/pi-web/`). Reference docs: <https://pi-web.dev/plugins.md>.
- Browser → server: `context.backend.forScope({ kind: "machine" }).request("usage" | "refresh", null, { signal })`.
- Server peer operations: `"usage"` (cached snapshot) and `"refresh"` (deduplicated kick-off).

## Build & install

- Build + install: `pi web plugin build` from this folder (pi-sandbox wrapper: builds inside the image, installs into `pi-web-data:/root/.pi-web/plugins/`, restarts the session daemon). Manual equivalent: `npm install && npm run build`, copy this folder to `/root/.pi-web/plugins/pi-web-usage`, restart the daemon, reload the tab. Server bundle externals: `@earendil-works/*`, `@jmfederico/pi-web`; `@narumitw/pi-usage` bundled in.
- Server change → daemon restart + tab reload. Browser-only change → tab reload (local installs pair new UI with the running backend).

## Repo conventions

- Branches: `master` = stable/default, `development` = working branch. GitHub remote added later (create it empty; `git push -u origin development`).
- Commit style: plain `git commit -m "…"` from this directory (lets the co-authored-by trailer land); commit source, lockfile, docs — not `dist/`/`browser/`/`node_modules/`.
- Version policy: exact pins (see `package.json` devDependencies).

## Known limitations / pending work

See README "Limitations (pending implementation)" and PLAN "Scope guards": env-key providers need an `EnvironmentFile` in the session-daemon Quadlet; OAuth providers and target-selection providers are not queried; no settings UI in v1.
