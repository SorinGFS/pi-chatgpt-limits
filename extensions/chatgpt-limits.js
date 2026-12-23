/**
 * Decorates Pi's native footer cost field with non-persistent ChatGPT Codex rate-limit availability.
 */

import { FooterComponent } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { resolveChatgptCredentials } from "../src/auth.js";
// Import the typed pipeline directly so Pi's loader refreshes it with this entry point.
import { readUsageSummary, usageFailureLabel } from "../src/usage-client.ts";
import { renderNativeFooterWithQuota } from "../src/footer.js";

const REFRESH_INTERVAL_MS = 60_000;
const STATUS_KEY = "pi-chatgpt-status";
const LOADING_TEXT = "Usage: loading…";
const UNAVAILABLE_TEXT = "Usage: unavailable";

/**
 * Register lifecycle handlers that replace only Pi's native footer cost token.
 * @param {import("@earendil-works/pi-coding-agent").ExtensionAPI} pi
 */
export default function chatgptStatus(pi) {
	let footerText = LOADING_TEXT;
	let refreshTimer;
	let refreshAbort;
	let originalFooterRender;
	let footerRenderWrapper;

	/** Update the in-memory label, even if the TUI has already detached during a reload. */
	function setFooterText(ctx, nextText) {
		footerText = nextText;
		try {
			ctx.ui.setStatus(STATUS_KEY, undefined);
		} catch {
			// The next native render will pick up the label without a redraw request.
		}
	}

	/** Stop the current polling lifecycle before a session replacement or extension teardown. */
	function stopRefreshing() {
		if (refreshTimer !== undefined) {
			clearInterval(refreshTimer);
			refreshTimer = undefined;
		}
		refreshAbort?.abort();
		refreshAbort = undefined;
	}

	/** Publish only the latest result, even if an earlier login or response ignores cancellation. */
	async function refreshUsage(ctx) {
		refreshAbort?.abort();
		const controller = new AbortController();
		refreshAbort = controller;

		let text;
		try {
			const result = await readUsageSummary(() => resolveChatgptCredentials(ctx), controller.signal);
			text = result.ok ? result.value : `${UNAVAILABLE_TEXT} (${usageFailureLabel(result)})`;
		} catch {
			// Unexpected implementation failures are not evidence of a network outage.
			text = `${UNAVAILABLE_TEXT} (internal)`;
		}
		if (refreshAbort !== controller) return;
		refreshAbort = undefined;
		setFooterText(ctx, text);
	}

	/** Start one immediate refresh and then keep the displayed quota current at a modest cadence. */
	function startRefreshing(ctx) {
		stopRefreshing();
		setFooterText(ctx, LOADING_TEXT);
		void refreshUsage(ctx);

		// Abort-and-replace prevents overlapping slow requests from applying stale results.
		refreshTimer = setInterval(refreshUsage, REFRESH_INTERVAL_MS, ctx);
	}

	/** Decorate the native footer once, retaining every native line and all native session state. */
	function installNativeFooter() {
		if (footerRenderWrapper) {
			return;
		}

		const nativeRender = FooterComponent.prototype.render;
		originalFooterRender = nativeRender;
		footerRenderWrapper = function renderNativeFooterWithUsage(width) {
			return renderNativeFooterWithQuota(
				(nativeWidth) => nativeRender.call(this, nativeWidth),
				width,
				footerText,
				{ visibleWidth, truncateToWidth },
			);
		};
		FooterComponent.prototype.render = footerRenderWrapper;
	}

	/** Restore the original renderer only when no later decorator has replaced this extension's wrapper. */
	function restoreNativeFooter() {
		if (footerRenderWrapper && FooterComponent.prototype.render === footerRenderWrapper) {
			FooterComponent.prototype.render = originalFooterRender;
		}
		originalFooterRender = undefined;
		footerRenderWrapper = undefined;
	}

	/** Install the native-footer decorator and begin polling only for Pi's terminal UI. */
	function handleSessionStart(_event, ctx) {
		if (ctx.mode !== "tui") {
			return;
		}

		installNativeFooter();
		startRefreshing(ctx);
	}

	/** Refresh credentials and usage after a model change while retaining the native-footer decorator. */
	function handleModelSelect(_event, ctx) {
		if (ctx.mode === "tui") {
			startRefreshing(ctx);
		}
	}

	/** Dispose polling and restore the native footer when Pi ends the active terminal session. */
	function handleSessionShutdown() {
		stopRefreshing();
		restoreNativeFooter();
	}

	pi.on("session_start", handleSessionStart);
	pi.on("model_select", handleModelSelect);
	pi.on("session_shutdown", handleSessionShutdown);
}
