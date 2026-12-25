// PI WEB browser entry — renders the Usage application panel.
//
// The panel is visible without a workspace (application panel). It talks to
// this package's paired server entry through the machine-scoped backend:
//   backend.forScope({ kind: "machine" }).request("usage" | "refresh")
// No credentials or provider keys ever reach this module — the server returns
// usage metrics and redacted error categories only.

import { LitElement, html, nothing } from "lit";

const stylesheetIntegration = {
	pluginId: "pi-web",
	id: "stylesheet-integration",
	version: 1,
	parse(value) {
		if (
			typeof value !== "object" ||
			value === null ||
			!("registerRoot" in value) ||
			typeof value.registerRoot !== "function" ||
			!("createController" in value) ||
			typeof value.createController !== "function" ||
			!("subscribe" in value) ||
			typeof value.subscribe !== "function"
		) {
			throw new Error("Stylesheet integration v1 unavailable");
		}
		return value;
	},
};

const STATE_LABELS = {
	fresh: "",
	stale: "stale",
	"auth-failed": "auth failed",
	unreachable: "unreachable",
	"not-configured": "not configured",
	error: "error",
};

function ago(iso, now = Date.now()) {
	const then = Date.parse(iso);
	if (!Number.isFinite(then)) return "";
	const minutes = Math.max(0, Math.round((now - then) / 60000));
	if (minutes <= 0) return "just now";
	if (minutes === 1) return "1 min ago";
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours === 1) return "1 h ago";
	return `${hours} h ago`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Bucket resetsAt is epoch SECONDS; render as "HH:mm on D MMM".
function resetsSuffix(resetsAt) {
	if (!Number.isFinite(resetsAt) || resetsAt <= 0) return nothing;
	const date = new Date(resetsAt * 1000);
	if (Number.isNaN(date.getTime())) return nothing;
	const hh = String(date.getHours()).padStart(2, "0");
	const mm = String(date.getMinutes()).padStart(2, "0");
	return html`<span style="opacity: 0.65">(resets ${hh}:${mm} on ${date.getDate()} ${MONTHS[date.getMonth()]})</span>`;
}

function _renderBucket(bucket) {
	const percentBucket = bucket.unit === "percent" || bucket.limit === 100;
	const fill = percentBucket
		? Math.max(0, Math.min(100, bucket.used ?? 0))
		: bucket.limit
			? Math.max(0, Math.min(100, ((bucket.used ?? 0) / bucket.limit) * 100))
			: 0;
	const text = percentBucket
		? `${Math.round(bucket.remaining ?? 0)}% left`
		: `${bucket.used ?? 0} of ${bucket.limit ?? 0} used · ${bucket.remaining ?? 0} left`;
	return html`
		<div style="margin: 6px 0 0">
			<div style="display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 8px; row-gap: 2px">
				<span style="flex: 1 1 auto; white-space: nowrap">${bucket.label ?? bucket.id}</span>
				<span style="opacity: 0.75; font-variant-numeric: tabular-nums">${text}</span>
				${resetsSuffix(bucket.resetsAt)}
			</div>
			<div
				style="
					height: 6px; border-radius: 3px; overflow: hidden; margin-top: 3px;
					background: var(--pi-border, var(--pi-muted, rgba(128, 128, 128, 0.35)));
				"
			>
				<div
					style="height: 100%; width: ${fill}%; background: var(--pi-accent); border-radius: inherit"
				></div>
			</div>
		</div>
	`;
}

function definePanel(styles) {
	if (customElements.get("pi-web-usage-panel")) return;

	class PiWebUsagePanel extends LitElement {
		static properties = {
			backend: { state: true },
			snapshot: { state: true },
			loadError: { state: true },
			refreshing: { state: true },
		};

		constructor() {
			super();
			this.backend = undefined;
			this.snapshot = undefined;
			this.loadError = undefined;
			this.refreshing = false;
			this._pollTimer = undefined;
			this._ticker = undefined;
			styles.createController(this, { sharedUi: true });
		}

		connectedCallback() {
			super.connectedCallback();
			void this._load();
			// Keep "updated X ago" labels honest and pick up server-side timer
			// refreshes while the tab is visible.
			this._pollTimer = setInterval(() => void this._load(), 60_000);
			this._ticker = setInterval(() => void this.requestUpdate(), 30_000);
		}

		disconnectedCallback() {
			super.disconnectedCallback();
			clearInterval(this._pollTimer);
			clearInterval(this._ticker);
		}

		async _requestPeer(operation) {
			if (!this.backend) {
				throw new Error(
					"Paired backend unavailable — update PI WEB and restart its session daemon.",
				);
			}
			const peer = this.backend.forScope({ kind: "machine" });
			if (!peer || typeof peer.request !== "function") {
				throw new Error(
					"Paired backend does not support requests — update PI WEB and restart its session daemon.",
				);
			}
			return peer.request(operation, null);
		}

		async _load() {
			try {
				const snapshot = await this._requestPeer("usage");
				this.snapshot = snapshot;
				this.loadError = undefined;
				this.refreshing = snapshot?.refreshing === true;
				if (this.refreshing) this._awaitRefresh();
			} catch (error) {
				this.loadError = String(error?.message ?? error);
			}
		}

		async _awaitRefresh() {
			// Refreshes run server-side and may outlive the request; poll a few
			// times, then fall back to the slow interval.
			for (let i = 0; i < 8 && this.refreshing; i++) {
				await new Promise((resolve) => setTimeout(resolve, 2_000));
				if (!this.isConnected) return;
				try {
					const snapshot = await this._requestPeer("usage");
					this.snapshot = snapshot;
					this.refreshing = snapshot?.refreshing === true;
				} catch {
					return;
				}
			}
		}

		async _refresh() {
			if (this.refreshing) return;
			try {
				await this._requestPeer("refresh");
				this.refreshing = true;
				this.requestUpdate();
				await this._awaitRefresh();
				await this._load();
			} catch (error) {
				this.loadError = String(error?.message ?? error);
				this.refreshing = false;
			}
		}

		render() {
			const providers = this.snapshot?.providers ?? [];
			const generatedAt = this.snapshot?.generatedAt;
			return html`
				<div class="ui-toolbar" style="display:flex; flex-wrap:wrap; align-items:center; column-gap:12px; row-gap:4px">
					<div class="ui-toolbar-title" style="white-space:nowrap">Provider usage</div>
					${generatedAt
						? html`<span style="opacity:0.7; font-size:0.9em; white-space:nowrap">
								updated ${ago(generatedAt)}
							</span>`
						: nothing}
					<button
						type="button"
						class="ui-button"
						style="margin-left:auto"
						?disabled=${this.refreshing}
						@click=${() => void this._refresh()}
					>
						${this.refreshing ? "Refreshing…" : "Refresh"}
					</button>
				</div>
				${this.loadError
					? html`<p style="color:var(--pi-danger, var(--pi-error, #b00)); margin:8px 0">
							${this.loadError}
						</p>`
					: nothing}
				${providers.length === 0
					? html`<p style="opacity:0.75; margin:12px 0">
							${this.refreshing
								? "Loading usage…"
								: "No configured providers found. Add provider credentials to Pi (auth.json) or the session daemon's environment, then refresh."}
						</p>`
					: providers.map((provider) => this._renderProvider(provider))}
			`;
		}

		_renderProvider(provider) {
			const badge = STATE_LABELS[provider.state] ?? provider.state;
			const stale = provider.state === "stale" || provider.state === "error";
			const failing =
				provider.state === "auth-failed" || provider.state === "unreachable";
			const buckets = provider.buckets ?? [];
			const metrics = provider.metrics ?? [];
			const notes = provider.notes ?? [];
			const hasData = buckets.length > 0 || metrics.length > 0;
			return html`
				<section
					style="border:1px solid var(--pi-border, transparent); border-radius:8px; padding:12px 16px; margin:8px 0"
				>
					<div style="display:flex; flex-wrap:wrap; align-items:baseline; column-gap:8px; row-gap:2px">
						<strong style="min-width:0; overflow-wrap:anywhere">${provider.displayName ?? provider.id}</strong>
						${provider.accountLabel
							? html`<span style="opacity:0.65">(${provider.accountLabel})</span>`
							: nothing}
						${provider.semantics?.label
							? html`<span style="opacity:0.65; font-size:0.9em; min-width:0">
									${provider.semantics.label}
								</span>`
							: nothing}
						${badge
							? html`<span
									style="
										font-size:0.85em; padding:1px 8px; border-radius:999px;
										border:1px solid currentColor;
										color:${failing
											? "var(--pi-danger, var(--pi-error, #b00))"
											: stale
												? "var(--pi-warning, #b80)"
												: "inherit"}
									"
								>
									${badge}
								</span>`
							: nothing}
						<span style="margin-left:auto; opacity:0.65; font-size:0.85em">
							${provider.fetchedAt ? ago(provider.fetchedAt) : ""}
						</span>
					</div>
					${notes.map(
						(note) => html`<div style="opacity:0.75; margin-top:6px; overflow-wrap:anywhere">${note}</div>`,
					)}
					${provider.error
						? html`<p style="opacity:0.8; margin:6px 0 0; overflow-wrap:anywhere">
								${provider.error}
							</p>`
						: nothing}
					${buckets.map((bucket) => _renderBucket(bucket))}
					${!hasData && !provider.error && notes.length === 0 && provider.state === "fresh"
						? html`<p style="opacity:0.7; margin:6px 0 0">No usage data reported.</p>`
						: nothing}
					${metrics.length > 0
						? html`<dl
								style="
									display:grid; grid-template-columns:auto 1fr; gap:2px 16px;
									margin:8px 0 0; font-variant-numeric:tabular-nums;
								"
							>
								${metrics.map(
									(metric) => html`
										<dt style="opacity:0.75">${metric.label ?? metric.id}</dt>
										<dd style="margin:0">
											${metric.value}${metric.unit === "currency"
												? ` ${metric.currency ?? ""}`
												: nothing}
										</dd>
									`,
								)}
							</dl>`
						: nothing}
				</section>
			`;
		}
	}

	customElements.define("pi-web-usage-panel", PiWebUsagePanel);
}

export default {
	apiVersion: 5,
	name: "Usage",
	requires: [stylesheetIntegration],
	activate() {
		let styles;
		return {
			start({ capabilities }) {
				styles = capabilities.resolve(stylesheetIntegration);
			},
			contributions: {
				applicationPanels: [
					{
						id: "usage",
						title: "Usage",
						render(context) {
							definePanel(styles);
							return html`<pi-web-usage-panel
								.backend=${context.backend}
							></pi-web-usage-panel>`;
						},
					},
				],
			},
		};
	},
};
