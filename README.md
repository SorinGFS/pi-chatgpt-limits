# pi-chatgpt-limits

Pi’s terminal footer shows how much of your ChatGPT allowance remains and when it resets. If your account has reset credits, `/codex-reset` lets you review and redeem one. **Viewing usage never spends a credit.**

## Get started

1. Install the package from your terminal:

   ```sh
   pi install npm:pi-chatgpt-limits
   ```

   **Local checkout:** From the project where you want to use the extension, run `pi install --local ./pi-chatgpt-limits` instead. Adjust the path to point to your checkout. Pi registers the directory in the project’s `.pi/settings.json` and loads it after you grant project trust.

2. Start Pi in interactive mode. Run `/login openai-codex` and sign in with the ChatGPT account you want to monitor. An OpenAI API key alone does not provide subscription limits.
3. Select an `openai-codex` model with `/model`. Look for `Usage: loading…` in place of the dollar cost, followed by your remaining allowance.

## Read the footer

Each percentage shows the allowance **remaining**, not the amount used. Reset times use your local time zone and date format.

| Plan | Account-wide limits | Example footer |
| --- | --- | --- |
| Plus | Five-hour / weekly | `87% (10:30 AM) / 33% (Jan 8, 2:00 PM)` |
| Pro | Weekly only | `77% (Jan 8, 2:00 PM)` |

A single percentage is normal on Pro. The footer displays the windows ChatGPT returns rather than inferring them from your plan. It does not substitute model-specific limits for [account-wide usage](https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits).

Usage refreshes when a session starts, when you select a model, and every 60 seconds. Only the latest refresh can update the display. Usage appears only when Pi’s native footer includes a dollar-cost field.

## Redeem a reset credit

1. Run `/codex-reset` in Pi’s interactive terminal. The command fetches a fresh list of credits independently of the footer. If none are eligible, it stops.
2. Review the selected credit’s ID, type, expiration, and how many eligible credits would remain. The command selects the credit that expires soonest, puts non-expiring credits last, and breaks ties by ID.
3. Confirm to spend that credit, or cancel to leave it untouched. Before sending the request, the command rechecks the account, session, model, and expiration. A change of account, session, or model cancels the reset.

The command sends one redemption request with a unique request ID. It does not retry automatically. **If the outcome is uncertain, check ChatGPT’s Settings → Usage before trying again.** The footer updates on its own refresh schedule.

## Account selection and privacy

The footer and `/codex-reset` use the same selection rules. They check `openai` first when you select an `openai` model. Otherwise, they check `openai-codex` first. They skip providers without a registered model or ChatGPT OAuth login. If Pi identifies an OAuth login but cannot supply a usable token and account ID, the extension stops rather than silently switching accounts.

**Use `openai-codex` for this extension.** The extension also recognizes `openai` OAuth, but a working chat login does not guarantee access to usage or reset credits. [OpenAI documents the `openai` sign-in flow](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) for the public Responses API, not the ChatGPT backend endpoints used here.

Pi manages the login. The extension requests credentials from Pi’s model registry, extracts the account ID in memory, and sends the token and account ID in request headers. It does not read `auth.json` directly, log credentials, or store them on disk.

Network access to `https://chatgpt.com/backend-api/wham/` is required. The footer reads `GET usage` with a 30-second timeout. The reset command reads `GET rate-limit-reset-credits` and sends `POST rate-limit-reset-credits/consume` only after confirmation. Neither feature follows redirects.

## Troubleshooting

`Usage: unavailable (…)` identifies where the refresh stopped. The footer does not display raw errors, credentials, or response bodies.

| Reason | What to check |
| --- | --- |
| `auth` | Check the selected provider and sign in with `/login openai-codex`. |
| `request`, `fetch unavailable` | Pi’s runtime could not prepare or send the request. |
| `DNS`, `TLS`, `connection`, `timeout`, `fetch failed` | Check connectivity to `chatgpt.com`. `fetch failed` means the request failed without a recognized cause. |
| `HTTP <status>` | ChatGPT returned a non-success status. For `401` or `403`, check the login and account access. |
| `invalid status`, `body`, `JSON` | The response lacked a valid HTTP status, could not be read, or was not valid JSON. |
| `rate_limit`, `no windows`, or a field name such as `primary_window.used_percent` | ChatGPT did not return usable account-wide limits. Compare with Settings → Usage in ChatGPT. |
| `format`, `internal` | The extension could not format the result or encountered an unexpected local error. |

## Tests

Run `npm test` from the package directory. The tests use simulated Pi sessions and mocked requests. They do not contact ChatGPT or consume reset credits.
