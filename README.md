# pi-web-usage

A [PI WEB](https://pi-web.dev) plugin that adds a **Usage** application panel — visible without selecting a workspace — showing provider usage, quota, reset times, and API balances.

Data comes from the same source as the terminal [pi-usage](https://www.npmjs.com/package/@narumitw/pi-usage) extension: this plugin bundles `@narumitw/pi-usage`'s provider adapters and query path and runs them **server-side** in the session daemon. Credentials never reach the browser.

## What it shows

- **Subscription-style providers** (e.g. Z.AI GLM Coding Plan): window buckets as progress bars — 5-hour percent window, weekly used/limit with reset time — plus the plan line (name · renews date) and the provider's semantics label, mirroring the terminal extension's readout.
- **API-key providers** (e.g. DeepSeek): balance/allowance metrics.
- Per-provider state badges and redacted errors: `fresh`, `stale`, `auth failed`, `unreachable`, `not configured`.

## How it works

- **Server entry** (session daemon): queries configured providers (15 s timeout each, concurrency 2), caches the last snapshot in the plugin's persistent `dataDirectory`, re-refreshes every 15 minutes, and serves snapshots to the panel on request.
- **Browser entry** (application panel): paints the cached snapshot instantly, with a **Refresh** button and slow auto-refresh while visible.
- **States per provider**: fresh · stale · auth failed · unreachable · not configured · error, each with a relative "updated X ago" stamp.
- **Credentials**: read at query time from Pi's stored credentials (`auth.json` in the agent dir) with environment-variable fallback (e.g. `DEEPSEEK_API_KEY`). Keys never enter responses, cache files, or the browser-public root — errors are redacted before leaving the server.

## Install (podman + Quadlet setup)

**Using the pi-sandbox wrapper** — one command from this folder; it builds
the plugin inside the pi-sandbox image, installs it into the pi-web-data
plugins dir, and restarts the session daemon (interrupts active sessions):

```sh
pi web plugin build
```

If the `pi-sandbox` image is missing, it exits with a hint to run `pi build`
(or `./pi_setup.sh`) from the pi-sandbox repo first.

**Without the wrapper** (plain podman) — what the command does under the
hood:

```sh
podman run --rm -v "$PWD:$PWD" -w "$PWD" pi-sandbox -- \
  sh -c 'npm install --no-fund --no-audit && npm run build'
podman run --rm -v pi-web-data:/root/.pi-web -v "$PWD":/src:ro pi-sandbox \
  sh -c 'rm -rf /root/.pi-web/plugins/pi-web-usage && cp -a /src /root/.pi-web/plugins/pi-web-usage'
systemctl --user restart pi-web-sessiond     # when no active sessions
```

Browser-only changes (`src/panel.js`) need only a browser tab reload. On
first install, enable **Settings → PI WEB plugins → Usage**, then reload the
tab.

Optional: to also list the package under **Settings → Pi packages**, run
`pi install /root/.pi-web/plugins/pi-web-usage` from a one-off container with
both `pi-agent-home` and `pi-web-data` mounted.

### What needs a restart vs a reload

| Change | Action |
| --- | --- |
| Install, backend (`src/server.js`) change | `systemctl --user restart pi-web-sessiond`, then reload the browser tab |
| Browser-only (`src/panel.js`) change, local install | Reload the browser tab (backend keeps running; PI WEB pairs new UI with the running backend for local dirs) |
| Enable/disable | Settings → PI WEB plugins; server-backed changes need the daemon restart |

Restarting the session daemon interrupts active sessions — restart when idle.

## Testing

1. Panel appears with no workspace selected; paints instantly from cache.
2. Cache file exists: `/root/.pi-web` plugin data dir on the `pi-web-data` volume → `usage-cache.json`.
3. Configured providers (e.g. `zai`, `deepseek`) show live metrics; deliberate failure modes: remove a credential → *auth failed* after refresh; block network → *unreachable*; age the cache → *stale* on next paint.
4. Refresh button round-trips; timer refreshes appear in `journalctl --user -u pi-web-sessiond`.
5. `grep -ri "api" browser/` finds no key material (nothing secret ships in the browser root).

## Cleanup

Disable in **Settings → PI WEB plugins**, restart the session daemon, then remove `/root/.pi-web/plugins/pi-web-usage` (and `pi remove pi-web-usage` if installed as a Pi package). The cache lives in the plugin's own data directory and goes with it.

## Limitations (pending implementation)

- **Env-key providers need `EnvironmentFile`**: the session-daemon container currently receives no `.env`, so providers authenticated only via environment variables (e.g. `OPENROUTER_API_KEY`) show *not configured*. To enable them, add an `EnvironmentFile` (env file with the keys) to the `pi-web-sessiond` quadlet and restart the daemon. **Pending implementation** in the pi-sandbox Quadlet units.
- **OAuth-heavy providers** (Codex/ChatGPT, GitHub Copilot, Anthropic OAuth) are not queried; their auth resolution needs Pi's extension context, which plugins do not have.
- **Target-selection providers** (Fireworks accounts, Command Code resets) are out of scope; the panel is read-only by design.
- No plugin settings UI in v1; cadences are compiled in (15 min server refresh, 5 min freshness labeling).

## Development

```sh
npm install        # pinned dev deps: esbuild, lit, @narumitw/pi-usage
npm run build      # esbuild: src/panel.js -> browser/panel.js, src/server.js -> dist/server.js
```

The server bundle keeps `@earendil-works/pi-coding-agent` external (host-provided by the daemon, imported lazily) and bundles `@narumitw/pi-usage` in, so the installed folder is self-contained. Contracts: `@jmfederico/pi-web` `plugin-api` / `server-plugin-api` type declarations (API v5) and <https://pi-web.dev/plugins.md>. See `PLAN.md` and `AGENTS.md` for design decisions and agent-facing context.

### Local end-to-end test

`npm install` auto-installs `@earendil-works/pi-coding-agent` (peer of
`@narumitw/pi-usage`), so the bundled server resolves the real credential
reader. A local run therefore uses the credentials in `~/.pi/agent/auth.json`
(or env keys) and makes **real provider API calls** — don't be surprised by
real balances in the output, and don't run it with credentials you don't want
touched:

```sh
npm run build
node --input-type=module -e '
import plugin from "./dist/server.js";
const ctx = { dataDirectory: "/tmp/usage-test", logger: { info(){}, warn(){} }, lifetimeSignal: new AbortController().signal };
const p = plugin.activate(ctx);
await p.start();
setTimeout(() => { console.log(JSON.stringify(p.peer.request({ operation: "usage" }), null, 1)); p.dispose(); process.exit(0); }, 12000);
'
```

Expect per-provider rows with `fresh` metrics, or honest `auth-failed` /
`unreachable` errors. No key material appears in the snapshot or the cache.
