/** Validate the ChatGPT usage contract and report only locally defined failure reasons to Pi. */

export const USAGE_ENDPOINT = "https://chatgpt.com/backend-api/wham/usage";
const REQUEST_TIMEOUT_MS = 30_000;

// A valid snapshot has at least one window. An absent window never implies a full allowance.
type WindowName = "primary_window" | "secondary_window";
type WindowField = "used_percent" | "reset_at" | "limit_window_seconds";
type ResetAt = number | string;
type UsageWindow = { remainingPercent: number; resetAt: ResetAt; limitWindowSeconds: number | undefined };
export type Usage =
	| { primary: UsageWindow; secondary: UsageWindow | undefined }
	| { primary: undefined; secondary: UsageWindow };

type Credentials = { accessToken: string; accountId: string };
type UsageRequest = Credentials & { signal?: AbortSignal; fetchImpl?: typeof fetch };

// Only the failing operation can create its diagnostic. No external error text crosses this boundary.
type Reason =
	| "auth" | "fetch unavailable" | "request" | "cancelled" | "timeout" | "fetch failed"
	| "DNS" | "TLS" | "connection" | "invalid status" | "body" | "JSON"
	| "rate_limit" | "no windows" | WindowName | `${WindowName}.${WindowField}` | "format";
type Failure = { ok: false; reason: Reason } | { ok: false; reason: "HTTP"; status: number };
export type UsageResult<T> = { ok: true; value: T } | Failure;

/** Format only validated failures; HTTP status stays numeric until presentation. */
export function usageFailureLabel(failure: Failure): string {
	return failure.reason === "HTTP" ? `HTTP ${failure.status}` : failure.reason;
}

/** Narrow unknown JSON objects without treating arrays as records. */
function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Accept Unix seconds, milliseconds, or a date string, but never render an invalid date. */
function parseResetAt(value: ResetAt): Date | undefined {
	if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
	const timestamp = Number(value);
	const date = Number.isFinite(timestamp)
		? new Date(Math.abs(timestamp) < 1_000_000_000_000 ? timestamp * 1_000 : timestamp)
		: new Date(value);
	return Number.isFinite(date.getTime()) ? date : undefined;
}

/** Validate the fields consumed from a Codex RateLimitWindowSnapshot before computing remaining usage. */
function parseWindow(value: unknown, name: WindowName): UsageResult<UsageWindow | undefined> {
	if (value == null) return { ok: true, value: undefined };
	if (!isRecord(value)) return { ok: false, reason: name };
	const { used_percent: used, reset_at: resetAt, limit_window_seconds: duration } = value;
	if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) {
		return { ok: false, reason: `${name}.used_percent` };
	}
	if ((typeof resetAt !== "string" && typeof resetAt !== "number") || !parseResetAt(resetAt)) {
		return { ok: false, reason: `${name}.reset_at` };
	}
	if (duration !== undefined && (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0)) {
		return { ok: false, reason: `${name}.limit_window_seconds` };
	}
	return { ok: true, value: { remainingPercent: 100 - used, resetAt, limitWindowSeconds: duration } };
}

/** Read only account-wide limits, not additional per-feature quotas or subscription metadata. */
export function decodeUsage(payload: unknown): UsageResult<Usage> {
	if (!isRecord(payload) || !isRecord(payload.rate_limit)) return { ok: false, reason: "rate_limit" };
	const primary = parseWindow(payload.rate_limit.primary_window, "primary_window");
	if (!primary.ok) return primary;
	const secondary = parseWindow(payload.rate_limit.secondary_window, "secondary_window");
	if (!secondary.ok) return secondary;
	if (primary.value) return { ok: true, value: { primary: primary.value, secondary: secondary.value } };
	if (secondary.value) return { ok: true, value: { primary: undefined, secondary: secondary.value } };
	return { ok: false, reason: "no windows" };
}

/** Classify only transport codes we recognize, never a message, host, or provider-supplied label. */
function transferFailure(error: unknown, signal: AbortSignal, fallback: "fetch failed" | "body"): Failure {
	if (signal.aborted) return { ok: false, reason: signal.reason?.name === "TimeoutError" ? "timeout" : "cancelled" };
	const cause = isRecord(error) && isRecord(error.cause) ? error.cause : error;
	const code = isRecord(cause) ? cause.code : undefined;
	switch (code) {
		case "EAI_AGAIN": case "ENOTFOUND":
			return { ok: false, reason: "DNS" };
		case "ETIMEDOUT": case "UND_ERR_CONNECT_TIMEOUT": case "UND_ERR_HEADERS_TIMEOUT": case "UND_ERR_BODY_TIMEOUT":
			return { ok: false, reason: "timeout" };
		case "ECONNRESET": case "ECONNREFUSED": case "ENETUNREACH": case "EHOSTUNREACH": case "UND_ERR_SOCKET":
			return { ok: false, reason: "connection" };
		case "CERT_HAS_EXPIRED": case "ERR_TLS_CERT_ALTNAME_INVALID": case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
		case "UNABLE_TO_GET_ISSUER_CERT_LOCALLY": case "SELF_SIGNED_CERT_IN_CHAIN":
			return { ok: false, reason: "TLS" };
		default:
			return { ok: false, reason: fallback };
	}
}

/** Run one read-only request. A failed stage terminates before any later stage runs. */
export async function requestUsage(options: UsageRequest): Promise<UsageResult<Usage>> {
	const { accessToken, accountId, signal, fetchImpl = globalThis.fetch } = options;
	if (signal?.aborted) return { ok: false, reason: "cancelled" };
	if (typeof accessToken !== "string" || !accessToken.trim() || typeof accountId !== "string" || !accountId.trim()) {
		return { ok: false, reason: "auth" };
	}
	if (typeof fetchImpl !== "function") return { ok: false, reason: "fetch unavailable" };

	// Construct headers separately so an invalid local request cannot look like a connection failure.
	let headers: Headers;
	try {
		headers = new Headers({ Authorization: `Bearer ${accessToken}`, "ChatGPT-Account-Id": accountId });
	} catch {
		return { ok: false, reason: "request" };
	}
	const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	const transfer = signal ? AbortSignal.any([signal, timeout]) : timeout;

	// Never forward the account header to a redirect target. Preserve HTTP status for diagnostics.
	let response: Response;
	try {
		response = await fetchImpl(USAGE_ENDPOINT, { method: "GET", headers, signal: transfer, redirect: "manual" });
	} catch (error) {
		return transferFailure(error, transfer, "fetch failed");
	}
	const status = response?.status;
	if (!Number.isInteger(status) || status < 100 || status > 599) return { ok: false, reason: "invalid status" };
	if (status < 200 || status >= 300) return { ok: false, reason: "HTTP", status };

	// A failed body stream is not a JSON syntax error or a schema violation.
	let body: string;
	try {
		body = await response.text();
	} catch (error) {
		return transferFailure(error, transfer, "body");
	}
	let payload: unknown;
	try {
		payload = JSON.parse(body);
	} catch {
		return { ok: false, reason: "JSON" };
	}
	return decodeUsage(payload);
}

/** Format a reset using the user's local clock, including the date for longer or lone windows. */
function formatReset(value: ResetAt, dated: boolean): string {
	const date = parseResetAt(value);
	if (!date) return "?";
	return new Intl.DateTimeFormat(undefined, {
		...(dated ? { month: "short", day: "numeric" } : {}),
		hour: "2-digit", minute: "2-digit",
	}).format(date);
}

/** Show the day for the secondary window or a single allowance. */
export function formatResetAt(value: ResetAt): string {
	return formatReset(value, true);
}

/** Keep the primary reset compact when a second allowance is present. */
export function formatResetTime(value: ResetAt): string {
	return formatReset(value, false);
}

/** Round only the displayed percentage, not the underlying remaining allowance. */
export function formatPercent(value: number): string {
	return `${Math.round(value * 10) / 10}%`;
}

/** Render the validated snapshot without inventing a missing window. */
export function formatUsageSummary(
	usage: Usage,
	formatPrimaryReset = formatResetTime,
	formatSecondaryReset = formatResetAt,
): string {
	const { primary, secondary } = usage;
	const parts: string[] = [];
	if (primary) {
		const reset = secondary ? formatPrimaryReset : formatSecondaryReset;
		parts.push(`${formatPercent(primary.remainingPercent)} (${reset(primary.resetAt)})`);
	}
	if (secondary) parts.push(`${formatPercent(secondary.remainingPercent)} (${formatSecondaryReset(secondary.resetAt)})`);
	return parts.join(" / ");
}

/** Resolve one login per refresh and return one display result, including expected failure cases. */
export async function readUsageSummary(
	resolve: () => Promise<Credentials | undefined>,
	signal: AbortSignal,
): Promise<UsageResult<string>> {
	let credentials: Credentials | undefined;
	try {
		credentials = await resolve();
	} catch {
		return { ok: false, reason: "auth" };
	}
	if (!credentials) return { ok: false, reason: "auth" };

	// Only credentials from the registry are forwarded, never arbitrary request options.
	const { accessToken, accountId } = credentials;
	const result = await requestUsage({ accessToken, accountId, signal });
	if (!result.ok) return result;
	try {
		return { ok: true, value: formatUsageSummary(result.value) };
	} catch {
		return { ok: false, reason: "format" };
	}
}
