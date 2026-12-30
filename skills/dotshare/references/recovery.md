# Timeouts, failures and duplicates

Every publish, schedule and cancel is recorded on disk by its `requestId`. That
record is how you find out what happened without posting twice.

| What happened | Do | Never |
|---|---|---|
| `Failed` (accounts `not_sent`): nothing was sent, or only the first parts of a thread. The error says why: no network, DNS, the platform refused (sign-in, rate limit), an upload failed | tell the user the reason in plain words; once they say go, publish again with the **same** `requestId`. It retries only what wasn't sent and continues a thread from where it stopped. If nothing was posted anywhere, the draft can also be edited, previewed again and published with a new `requestId` | use a new `requestId` without editing, or retry on your own without the user |
| The sign-in expired or was refused | the user reconnects in their own terminal: `dotshare-agent accounts connect <id> --platform <platform>` for LinkedIn, X and YouTube, `accounts add` for the others. `dotshare-agent doctor --check-accounts` shows which one. A saved draft then needs a new preview, a new approval and a new `requestId` | ask for the token or password in chat |
| Timeout or disconnect | `get_operation { requestId }`, or retry with the **same** `requestId` and content: it returns the existing result without posting again | retry with a new ID |
| `needs_review` / `NeedsReview` / a `running` that stays: it **may** have been posted | show the user which parts went out (their links) and ask them to check those accounts | retry, or start a new ID on your own |
| Error before publishing (preview errors, missing credentials, budget) | fix the cause, preview again, ask again | publish without a new preview |
| Some accounts posted, one failed | report each account. If the operation is `failed`, publishing again with the same `requestId` sends only the failed account. If it's `needs_review`, offer a new draft for just that account, after the user checks it | re-post to the accounts that succeeded |
| Reusing an ID with different content | it fails by design; use a new ID only for a new approved action | change the ID to force it through |

A YouTube upload can take long and has its own cases: [youtube.md](youtube.md).

After a restart, `list_history` and `list_drafts` show what happened.

Posting the same content again on purpose needs a new `requestId` **and** the user's
explicit request.

When you explain a failure, say what was posted, what wasn't, and the one next step.
Give technical detail (operation status, request ID) only if the user wants it.
