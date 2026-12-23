/**
 * Exercises usage parsing, native-footer replacement, and non-sensitive API failure behavior with no network access.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { resolveChatgptCredentials } from "../src/auth.js";
import { decodeUsage, requestUsage } from "../src/usage-client.ts";
import {
	USAGE_ENDPOINT,
	extractChatgptAccountId,
	fetchUsage,
	formatUsageSummary,
	parseUsageResponse,
} from "../src/usage.js";
import { delimitNativeStats, renderNativeFooterWithQuota, replaceNativeCostInLines } from "../src/footer.js";

/** Build a valid endpoint payload with intentionally non-integer usage for formatting coverage. */
function samplePayload() {
	return {
		rate_limit: {
			primary_window: {
				used_percent: 12.5,
				reset_at: 1_700_000_000,
				limit_window_seconds: 18_000,
			},
			secondary_window: {
				used_percent: 67,
				reset_at: "2024-01-01T12:30:00.000Z",
				limit_window_seconds: 604_800,
			},
		},
	};
}

/** Measure the plain-text fixtures used by native-footer replacement tests. */
function plainVisibleWidth(value) {
	return value.length;
}

/** Truncate the plain-text fixtures used by native-footer replacement tests. */
function plainTruncateToWidth(value, width) {
	return value.slice(0, width);
}

/** Verify that used percentages become remaining percentages and retain their reset metadata. */
test("parseUsageResponse parses both rate-limit windows", () => {
	const usage = parseUsageResponse(samplePayload());

	assert.deepEqual(usage, {
		primary: {
			remainingPercent: 87.5,
			resetAt: 1_700_000_000,
			limitWindowSeconds: 18_000,
		},
		secondary: {
			remainingPercent: 33,
			resetAt: "2024-01-01T12:30:00.000Z",
			limitWindowSeconds: 604_800,
		},
	});
});

/** Verify that footer text omits labels, uses a primary time and secondary date-time, and never shows a dollar cost. */
test("formatUsageSummary renders compact primary and secondary availability", () => {
	const text = formatUsageSummary(
		parseUsageResponse(samplePayload()),
		(resetAt) => `time:${resetAt}`,
		(resetAt) => `date-time:${resetAt}`,
	);

	assert.equal(
		text,
		"87.5% (time:1700000000) / 33% (date-time:2024-01-01T12:30:00.000Z)",
	);
	assert.equal(text.includes("$"), false);
	assert.equal(text.includes("Primary"), false);
	assert.equal(text.includes("Secondary"), false);
});

/** Verify that a native stats cost is replaced without touching Pi's cwd or dispatcher-status lines. */
test("replaceNativeCostInLines preserves native cwd and dispatcher context", () => {
	const nativeLines = [
		"/work/native-cwd",
		"↑1.2k · $0.123 · model",
		"dispatcher · extension status",
	];
	const quota = "87.5% (10:30 AM) / 33% (Jan 2, 10:30 AM)";
	const result = replaceNativeCostInLines(nativeLines, quota);

	assert.deepEqual(result, [
		"/work/native-cwd",
		`↑1.2k · ${quota} · model`,
		"dispatcher · extension status",
	]);
	assert.equal(result[0], nativeLines[0]);
	assert.equal(result[2], nativeLines[2]);
});

/** Verify that a wider quota rerenders only the native stats line at the compensating narrower width. */
test("renderNativeFooterWithQuota narrows only the stats render for a wider quota", () => {
	const widths = [];
	const quota = "87.5% (10:30)";
	const nativeWidth = 80;
	const cost = "$1.234";
	const expectedNarrowWidth = nativeWidth - (quota.length - cost.length);

	/** Return distinguishable native lines for each requested width. */
	const renderNative = (width) => {
		widths.push(width);
		return [
			`cwd rendered at ${width}`,
			`stats rendered at ${width} · ${cost} · model`,
			`dispatcher rendered at ${width}`,
		];
	};

	const result = renderNativeFooterWithQuota(renderNative, nativeWidth, quota, {
		visibleWidth: plainVisibleWidth,
		truncateToWidth: plainTruncateToWidth,
	});

	assert.deepEqual(widths, [nativeWidth, expectedNarrowWidth]);
	assert.deepEqual(result, [
		`cwd rendered at ${nativeWidth}`,
		`stats rendered at ${expectedNarrowWidth} · ${quota} · model`,
		`dispatcher rendered at ${nativeWidth}`,
	]);
});

/** Reclaim native alignment padding instead of clipping quota to the old six-character cost slot. */
test("padded native stats retain the full quota and right-aligned model", () => {
	const quota = "87% (03:09 PM) / 98% (Oct 20, 10:09 AM)";
	const renderNative = (width) => {
		const left = "↑58k $0.371 20.0%/272k (auto)";
		const right = "codex • high";
		return ["cwd", left + " ".repeat(Math.max(0, width - left.length - right.length)) + right, "dispatcher • working"];
	};
	const lines = renderNativeFooterWithQuota(renderNative, 120, quota, {
		visibleWidth: plainVisibleWidth,
		truncateToWidth: plainTruncateToWidth,
	});
	assert.ok(lines[1].includes(quota));
	assert.equal(lines[1].length, 120);
	assert.ok(lines[1].endsWith("codex • high"));
	assert.ok(lines[1].includes("20.0%/272k (auto)"));
	assert.equal(lines[2], "dispatcher • working");
});

/** Preserve native ANSI context styling and model delimiters while separating statistics. */
test("native statistics use bullets without touching model padding or ANSI styles", () => {
	const line = "↑529k ↓74k R3.2M CH99.7% $0.371 \x1b[31m26.9%/272k (auto)\x1b[0m  codex • high";
	const expected = "↑529k • ↓74k • R3.2M • CH99.7% • $0.371 • \x1b[31m26.9%/272k (auto)\x1b[0m  codex • high";
	assert.equal(delimitNativeStats(line), expected);
	assert.equal(delimitNativeStats(expected), expected);
});

/** Verify the real formatter omits labels and the primary reset date. */
test("real quota formatter uses time-only primary and dated secondary", () => {
	const text = formatUsageSummary(parseUsageResponse(samplePayload()));
	const [primary, secondary] = text.split(" / ");
	assert.match(primary, /^87\.5% \(/);
	assert.doesNotMatch(primary, /Primary|Secondary|Nov|2023/);
	assert.match(secondary, /^33% \(/);
	assert.doesNotMatch(text, /Primary|Secondary/);
});

/** Either window can be omitted or explicitly null in the Codex response. */
test("single windows retain their actual remaining percentage and dated reset", () => {
	const { primary_window, secondary_window } = samplePayload().rate_limit;
	// Exercise both positions and both representations of an absent window.
	for (const missing of [null, undefined]) {
		const primary = parseUsageResponse({ rate_limit: { primary_window, secondary_window: missing } });
		const secondary = parseUsageResponse({ rate_limit: { primary_window: missing, secondary_window } });
		assert.equal(formatUsageSummary(primary, () => "time", () => "date"), "87.5% (date)");
		assert.equal(formatUsageSummary(secondary, () => "time", () => "date"), "33% (date)");
	}
});

/** Distinguish an empty response from an invalid supplied window. */
test("absent or malformed usage data never invents an allowance", () => {
	assert.throws(() => parseUsageResponse({ rate_limit: {} }), { label: "no windows" });
	const payload = samplePayload();
	payload.rate_limit.secondary_window.used_percent = "private";
	assert.throws(() => parseUsageResponse(payload), { label: "secondary_window.used_percent" });
});

/** Verify that the request uses the official endpoint and the two required headers without logging either value. */
test("fetchUsage sends Codex OAuth credentials only as request headers", async () => {
	let request;
	const result = await fetchUsage({
		accessToken: "test-access-token",
		accountId: "test-account-id",
		fetchImpl: async (url, options) => {
			request = { url, options };
			return Response.json(samplePayload());
		},
	});

	assert.equal(request.url, USAGE_ENDPOINT);
	assert.equal(request.options.method, "GET");
	assert.equal(request.options.redirect, "manual");
	assert.deepEqual(Object.fromEntries(request.options.headers), {
		authorization: "Bearer test-access-token",
		"chatgpt-account-id": "test-account-id",
	});
	assert.equal(result.primary.remainingPercent, 87.5);
});

/** Verify that HTTP failures become a bounded status error rather than leaking an endpoint response body. */
test("fetchUsage reports a bounded HTTP failure", async () => {
	const response = Response.json({ secret: "never-read" }, { status: 401 });
	await assert.rejects(
		fetchUsage({
			accessToken: "test-access-token",
			accountId: "test-account-id",
			fetchImpl: async () => response,
		}),
		{ message: "Usage request failed (401)", label: "HTTP 401" },
	);
	assert.equal(response.bodyUsed, false);
});

/** Reject invalid data without using the response text as a footer label. */
test("invalid usage responses expose only a bounded category", async () => {
	await assert.rejects(fetchUsage({
		accessToken: "test",
		accountId: "test",
		fetchImpl: async () => Response.json({ secret: "private" }),
	}), { label: "rate_limit", message: "Usage response is missing rate_limit" });
	await assert.rejects(fetchUsage({
		accessToken: "test",
		accountId: "test",
		fetchImpl: async () => new Response("private, not JSON"),
	}), { label: "JSON", message: "Invalid usage JSON" });
});

/** Validate the account quota independently of plan metadata and feature-specific limits. */
test("wire schema distinguishes unavailable, zero, and malformed windows", () => {
	const payload = samplePayload();
	payload.plan_type = "pro";
	payload.additional_rate_limits = [{ metered_feature: "other", rate_limit: samplePayload().rate_limit }];
	payload.rate_limit.primary_window.used_percent = 100;
	payload.rate_limit.secondary_window.used_percent = 0;
	const result = decodeUsage(payload);
	assert.equal(result.ok, true);
	assert.equal(result.value.primary.remainingPercent, 0);
	assert.equal(result.value.secondary.remainingPercent, 100);
	assert.deepEqual(decodeUsage({ ...payload, rate_limit: null }), { ok: false, reason: "rate_limit" });

	// Each invalid field must stop normalization at that field, without exposing its value.
	for (const [field, value] of [
		["used_percent", null], ["used_percent", -1], ["used_percent", 101], ["used_percent", NaN],
		["reset_at", ""], ["reset_at", "private"], ["reset_at", Infinity],
		["limit_window_seconds", -1], ["limit_window_seconds", "unknown"],
	]) {
		const invalid = samplePayload();
		invalid.rate_limit.primary_window[field] = value;
		assert.deepEqual(decodeUsage(invalid), { ok: false, reason: `primary_window.${field}` });
	}
});

/** A local validation failure or cancellation must not start a transfer. */
test("request setup, missing fetch and cancellation are not network failures", async () => {
	let calls = 0;
	const options = { accessToken: "test", accountId: "test", fetchImpl: async () => { calls++; } };
	assert.deepEqual(await requestUsage({ ...options, signal: AbortSignal.abort() }), { ok: false, reason: "cancelled" });
	assert.deepEqual(await requestUsage({ ...options, fetchImpl: null }), { ok: false, reason: "fetch unavailable" });
	assert.deepEqual(await requestUsage({ ...options, accessToken: "" }), { ok: false, reason: "auth" });
	assert.deepEqual(await requestUsage({ ...options, accountId: "bad\nheader" }), { ok: false, reason: "request" });
	assert.equal(calls, 0);
});

/** Exercise login selection independently of the plan and model registry order. */
test("usage resolves the selected subscription and never silently switches on auth failure", async () => {
	const models = [{ provider: "openai" }, { provider: "openai-codex" }];
	const oauth = new Set(models);
	const modelRegistry = {
		getAll: () => models,
		isUsingOAuth: model => oauth.has(model),
		// Distinct claims make a wrong-account lookup observable.
		async getApiKeyAndHeaders(model) {
			const payload = Buffer.from(JSON.stringify({
				"https://api.openai.com/auth": { chatgpt_account_id: model.provider },
			})).toString("base64url");
			return { ok: true, apiKey: `a.${payload}.b` };
		},
	};
	// Both subscriptions exist: the selected provider must win.
	for (const model of models) {
		const credentials = await resolveChatgptCredentials({ model, modelRegistry });
		assert.equal(credentials.accountId, model.provider);
	}
	const ctx = { model: models[1], modelRegistry };
	oauth.delete(models[1]);
	assert.equal((await resolveChatgptCredentials(ctx)).accountId, "openai");
	oauth.clear();
	assert.equal(await resolveChatgptCredentials(ctx), undefined);
	oauth.add(models[0]);
	oauth.add(models[1]);
	modelRegistry.getApiKeyAndHeaders = async model => {
		assert.equal(model, ctx.model);
		return { ok: false };
	};
	assert.equal(await resolveChatgptCredentials(ctx), undefined);
});

/** Verify that account extraction follows Pi's Codex JWT claim without retaining a credential file. */
test("extractChatgptAccountId reads the Codex account claim", () => {
	const payload = Buffer.from(
		JSON.stringify({
			"https://api.openai.com/auth": { chatgpt_account_id: "acct-test" },
		}),
	).toString("base64url");
	const token = `header.${payload}.signature`;

	assert.equal(extractChatgptAccountId(token), "acct-test");
	assert.equal(extractChatgptAccountId("not-a-jwt"), undefined);
});

