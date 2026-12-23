/** Resolve the same ChatGPT subscription for usage and confirmed resets. */

export const CODEX_PROVIDER_ID = "openai-codex";
const CHATGPT_AUTH_CLAIM = "https://api.openai.com/auth";

/** Accept only ordinary record-like values when decoding the account claim. */
function asRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}

/** Decode the account ID carried by a Codex OAuth access token without retaining the token. */
export function extractChatgptAccountId(accessToken) {
	if (typeof accessToken !== "string") {
		return undefined;
	}

	const encodedPayload = accessToken.split(".")[1];
	if (!encodedPayload) {
		return undefined;
	}

	try {
		const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
		const auth = asRecord(payload)?.[CHATGPT_AUTH_CLAIM];
		const accountId = asRecord(auth)?.chatgpt_account_id;
		return typeof accountId === "string" && accountId.trim() ? accountId : undefined;
	} catch {
		return undefined;
	}
}

/** Prefer the selected OAuth account; never substitute another account on refresh failure. */
export async function resolveChatgptCredentials(ctx) {
	const registry = ctx.modelRegistry;
	const providers = [CODEX_PROVIDER_ID, "openai"];
	if (ctx.model?.provider === "openai") providers.reverse();

	// Outside a ChatGPT session, retain the original Codex preference.
	for (const provider of providers) {
		const model = ctx.model?.provider === provider
			? ctx.model
			: registry.getAll().find((item) => item.provider === provider);
		if (!model) continue;
		const oauth = registry.isUsingOAuth?.(model);
		if (oauth === false) continue;

		const auth = await registry.getApiKeyAndHeaders(model);
		if (!auth.ok || !auth.apiKey) {
			if (oauth) return undefined;
			continue;
		}
		const accountId = extractChatgptAccountId(auth.apiKey);
		if (accountId) return { accessToken: auth.apiKey, accountId };
		if (oauth) return undefined;
	}
}
