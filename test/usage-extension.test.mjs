/** Exercise the real extension, resolver, usage client, and footer with controlled Pi and fetch boundaries. */
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

// Only the two host packages are virtual; all extension code uses its actual exports.
const hosts = new Map([
	["@earendil-works/pi-coding-agent", 'export class FooterComponent { render() { return ["cwd", "$0.000 (sub)"]; } }'],
	["@earendil-works/pi-tui", "export const visibleWidth = s => s.length, truncateToWidth = (s, n) => s.slice(0, n);"],
]);
const hooks = registerHooks({
	/** Bind native footer rendering to an observable test component. */
	resolve(specifier, context, next) {
		if (!hosts.has(specifier)) return next(specifier, context);
		return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(hosts.get(specifier))}` };
	},
});
test.after(() => hooks.deregister());
const { FooterComponent } = await import("@earendil-works/pi-coding-agent");
const footer = new FooterComponent();
const nativeRender = FooterComponent.prototype.render;
let revision = 0;

/** Resolve a synthetic account only through the selected OAuth provider. */
function context(provider = "openai-codex") {
	const payload = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: provider } })).toString("base64url");
	return {
		mode: "tui",
		model: { provider },
		modelRegistry: {
			isUsingOAuth: model => model.provider === provider,
			getApiKeyAndHeaders: async () => ({ ok: true, apiKey: `a.${payload}.b` }),
		},
		ui: { setStatus() {} },
	};
}

/** Import a fresh factory and dispatch Pi's reload events, always restoring the original renderer. */
async function start(t, ctx) {
	const { default: register } = await import(`../extensions/chatgpt-limits.js?reload=${++revision}`);
	const handlers = new Map();
	register({ on: (name, handler) => handlers.set(name, handler) });
	t.after(() => {
		handlers.get("session_shutdown")({ reason: "reload" }, ctx);
		assert.equal(FooterComponent.prototype.render, nativeRender);
	});
	handlers.get("session_start")({ reason: "reload" }, ctx);
	await setImmediate();
	return handlers;
}

/** Match the consumed fields of the Codex response, including an optional secondary window. */
function usage(used, secondary = null) {
	return Response.json({
		plan_type: "pro",
		rate_limit: {
			allowed: true, limit_reached: false,
			primary_window: { used_percent: used, reset_at: 1_700_000_000, limit_window_seconds: 18_000, reset_after_seconds: 300 },
			secondary_window: secondary,
		},
	});
}

/** A valid single-window response must reach the native footer for both OAuth providers. */
test("reload renders usage for the selected login", async t => {
	// Use separate module instances and separate account claims for each login.
	for (const provider of ["openai-codex", "openai"]) {
		await t.test(provider, async t => {
			const request = t.mock.method(globalThis, "fetch", async () => usage(23));
			await start(t, context(provider));
			assert.equal(request.mock.callCount(), 1);
			const [url, options] = request.mock.calls[0].arguments;
			assert.equal(url, "https://chatgpt.com/backend-api/wham/usage");
			assert.equal(options.headers.get("ChatGPT-Account-Id"), provider);
			assert.match(footer.render(100)[1], /^77% \(.+\)$/);
		});
	}
});

/** Check the displayed reason, not just the error returned by a helper. */
test("each failed refresh reports its own boundary and never displays thrown text", async t => {
	const consumed = new Response("private");
	await consumed.text();
	// An unreadable stream, invalid JSON, and invalid window data are different failures.
	for (const [reason, fetchImpl] of [
		["invalid status", async () => Response.error()],
		["HTTP 429", async () => new Response("private", { status: 429 })],
		["HTTP 302", async () => new Response(null, { status: 302 })],
		["body", async () => consumed],
		["JSON", async () => new Response("private")],
		["rate_limit", async () => Response.json(null)],
		["no windows", async () => Response.json({ rate_limit: { primary_window: null } })],
		["primary_window.used_percent", async () => usage("private")],
		["DNS", async () => { throw new TypeError("private", { cause: { code: "ENOTFOUND" } }); }],
		["TLS", async () => { throw new TypeError("private", { cause: { code: "CERT_HAS_EXPIRED" } }); }],
		["connection", async () => { throw new TypeError("private", { cause: { code: "ECONNRESET" } }); }],
		["timeout", async () => { throw new TypeError("private", { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }); }],
		["fetch failed", async () => { throw { label: "HTTP 401", message: "private" }; }],
	]) {
		await t.test(reason, async t => {
			t.mock.method(globalThis, "fetch", fetchImpl);
			await start(t, context());
			assert.equal(footer.render(100)[1], `Usage: unavailable (${reason})`);
		});
	}
});

/** The registry can fail before the endpoint is contacted. */
test("login failure never fetches or leaks a provider error", async t => {
	const ctx = context();
	ctx.modelRegistry.getApiKeyAndHeaders = async () => { throw new Error("private"); };
	const request = t.mock.method(globalThis, "fetch", async () => usage(20));
	await start(t, ctx);
	assert.equal(request.mock.callCount(), 0);
	assert.equal(footer.render(100)[1], "Usage: unavailable (auth)");
});

/** A valid response can still encounter a local display error. */
test("formatter errors are isolated from transport and schema errors", async t => {
	t.mock.method(globalThis, "fetch", async () => usage(23));
	t.mock.method(Intl, "DateTimeFormat", function unavailable() { throw new Error("private"); });
	await start(t, context());
	assert.equal(footer.render(100)[1], "Usage: unavailable (format)");
});

/** A cancelled refresh cannot send a late login to the server after teardown. */
test("shutdown during credential resolution prevents a fetch", async t => {
	const ctx = context();
	const credentials = await ctx.modelRegistry.getApiKeyAndHeaders();
	const pending = Promise.withResolvers();
	ctx.modelRegistry.getApiKeyAndHeaders = () => pending.promise;
	const request = t.mock.method(globalThis, "fetch", async () => usage(20));
	const handlers = await start(t, ctx);
	handlers.get("session_shutdown")({ reason: "reload" }, ctx);
	pending.resolve(credentials);
	await setImmediate();
	assert.equal(request.mock.callCount(), 0);
	assert.equal(FooterComponent.prototype.render, nativeRender);
});

/** A late response cannot overwrite the next account. */
test("model selection cancels the previous poll and ignores its late success", async t => {
	const pending = Promise.withResolvers();
	const request = t.mock.method(globalThis, "fetch", async () => pending.promise);
	const handlers = await start(t, context());
	assert.equal(footer.render(100)[1], "Usage: loading…");
	const firstSignal = request.mock.calls[0].arguments[1].signal;
	request.mock.mockImplementation(async () => usage(25, { used_percent: 8, reset_at: 1_700_500_000 }));
	handlers.get("model_select")({}, context("openai"));
	await setImmediate();
	assert.equal(firstSignal.aborted, true);
	const next = footer.render(100)[1];
	assert.match(next, /^75% \(.+\) \/ 92% \(.+\)$/);
	pending.resolve(usage(90));
	await setImmediate();
	assert.equal(footer.render(100)[1], next);
});
