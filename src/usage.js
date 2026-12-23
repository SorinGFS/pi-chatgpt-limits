/** Preserve the throwing JavaScript API for callers outside the footer's result-based pipeline. */

import { decodeUsage, requestUsage, usageFailureLabel } from "./usage-client.ts";
export { CODEX_PROVIDER_ID, extractChatgptAccountId } from "./auth.js";
export { USAGE_ENDPOINT, formatPercent, formatResetAt, formatResetTime, formatUsageSummary } from "./usage-client.ts";

/** Expose the bounded failure label without retaining credentials, response bodies, or raw exceptions. */
export class UsageError extends Error {
	/** Keep the existing message and label properties for direct callers. */
	constructor(message, label) {
		super(message);
		this.label = label;
	}
}

/** Translate a validated failure only at the legacy API boundary. */
function unwrap(result) {
	if (result.ok) return result.value;
	const { reason } = result;
	if (reason === "HTTP") throw new UsageError(`Usage request failed (${result.status})`, usageFailureLabel(result));
	if (reason === "JSON") throw new UsageError("Invalid usage JSON", reason);
	if (reason === "rate_limit") throw new UsageError("Usage response is missing rate_limit", reason);
	if (reason === "no windows") throw new UsageError("Usage response has no windows", reason);
	throw new UsageError(`Usage unavailable (${reason})`, reason);
}

/** Validate an already decoded response. */
export function parseUsageResponse(payload) {
	return unwrap(decodeUsage(payload));
}

/** Resolve to a snapshot or reject with UsageError. */
export async function fetchUsage(options) {
	return unwrap(await requestUsage(options));
}
