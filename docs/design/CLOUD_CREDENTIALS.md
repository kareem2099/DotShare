# Cloud credentials (design)

Status: built on December 8, 2026; failed-post emails built on December 10 (not released). DotShare 3.8.4 / dotshare-cli 3.2.4
and DotSuite Core.

How a platform credential reaches DotSuite for cloud scheduling, from the VS Code
extension or the CLI, and how DotSuite checks and protects it.

## Why

On December 7 a scheduled Bluesky post failed with a 401: the app password stored in
DotSuite no longer worked, and nothing showed it. Today:

- The extension uploads every saved credential each time the scheduling view opens,
  whether or not it changed, without checking that it works.
- Core stores whatever arrives and replaces the previous credential. The only check is
  that a Mastodon instance resolves to a public address.
- A failed upload is only written to the extension's log.
- The CLI never uploads, so someone who uses only the MCP server can give DotSuite a
  key only through the dashboard's Connect buttons, which cover LinkedIn and X.

## Rules

1. **Only on an explicit action.** The extension syncs from the scheduling view after
   the existing consent; the CLI syncs with `dotshare-agent cloud sync <account>`.
   There is **no MCP tool** that uploads credentials, so an agent can't be talked into
   sending them by a comment, page or file it reads.
2. **Checked before it's kept.** Core signs in with the new credential before storing
   it and keeps the platform account it belongs to. A credential that fails, or that
   belongs to a different account than the one connected, is refused with the reason,
   and the stored one stays in place. Switching to another account needs
   `--replace-account` (CLI) or a confirmation (extension).
3. **Sent only when it changed.** The extension keeps a SHA-256 of what it last synced
   per platform in VS Code's secret storage and skips unchanged credentials (unless
   DotSuite no longer lists the platform). `cloud sync` is a manual command, so it
   always sends; Core doesn't check the same credential again within 24 hours.
4. **Every result is shown.** Success names the account ("Bluesky: synced as
   @freerave…"); a refusal says why and what to do. Nothing is only logged.
5. **Removable.** `dotshare-agent cloud remove <platform>` and a button on the account
   card delete it from DotSuite.

## Checks per platform (Core)

| Platform | Check | Account kept |
|---|---|---|
| Bluesky | `com.atproto.server.createSession` | DID |
| Mastodon | `GET /api/v1/accounts/verify_credentials` (instance must resolve to a public address, as today) | instance + account ID |
| Telegram | `getMe`, then `getChat` for the chat | bot ID + chat ID |
| Dev.to | `GET /api/users/me` | user ID |
| LinkedIn | `GET /v2/userinfo` | `sub` |
| X | Not synced: X reaches DotSuite through Connect, and Core refuses X here | — |

None of these publish anything. A platform that can't be reached gives "not checked,
not stored", never a silent store.

## Storage (Core)

Per user and platform: the encrypted credential, the account it belongs to, where it
came from (`extension`, `cli`, `dashboard`), `verified_at`, `updated_at`, and the
result of the last scheduled post (`last_result`, `last_error`). `CLOUD_CHECK` and the
dashboard status page read these; nothing else is added.

Encryption stays AES-256-GCM with a random 12-byte nonce per value, plus:

- **Bound to its row:** the user ID and platform are passed as associated data, so a
  ciphertext copied to another row doesn't decrypt.
- **Versioned key:** values are prefixed with a key version (`v2:`) and a migration
  re-encrypts existing rows with the associated data; `v1` rows stay readable until it
  finishes. The current key stays (see Key).

## API (Core)

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/v1/credentials` | Check and store; `422` with the reason when refused, previous value kept |
| `DELETE` | `/v1/credentials/:platform` | Remove |
| `GET` | `/v1/oauth/connections` | Adds account, source, `verified_at`, last result per platform |

HTTPS only, the user's session token, at most 10 checks per user per 5 minutes,
request bodies never logged.

## Surfaces

| Extension | MCP / CLI | Skill | Core | Website |
|---|---|---|---|---|
| Sync only changed credentials; show results; remove button | `cloud sync`, `cloud remove`, `cloud status`; `doctor` warns about a stale or failing one; no upload tool | Tells the user to run `cloud sync` in their own terminal; never offers to do it | Checks, row-bound encryption, key version, new fields, rate limit | Status page shows account, source, last check and last result |

## Tests

- Core: a failing credential is refused and the old one kept; a different account is
  refused without the replace flag; a ciphertext moved to another row fails to decrypt;
  `v1` rows still read during migration; rate limit; the body never appears in logs.
- DotShare: unchanged credentials aren't sent; a refusal is shown with its reason;
  `cloud sync` asks before sending and isn't reachable from MCP; `cloud remove`.

## Key

The current Core encryption key was generated randomly (confirmed December 8, 2026), so it is
not rotated now. The key version is added so a later rotation needs no new format.

## Failed-post email

When the scheduler stops retrying a post, Core emails its owner through Resend.

- **When:** only once the post is final `failed`, never on a retry. A post the server stopped
  mid-send gets a "check whether it reached" email instead, since it may have been posted.
- **Once per post:** the post gets `alert_sent_at` when it's claimed, and Resend gets an
  idempotency key from the post ID.
- **Limit:** 5 emails per user in 24 hours. The sixth failure sends one notice that the rest are
  on the dashboard; later ones send nothing.
- **Content:** the first 80 characters of the post with links left out, each platform's reason
  (cut to 200 characters), what to do, where it did publish, and a link to the dashboard. No
  media, links or credentials.
- **To:** the account's verified email only. From `EMAIL_FROM` (default
  `DotShare <alerts@dotsuite.dev>`), replies to `support@dotsuite.dev`.
- **Off:** without `RESEND_API_KEY`, nothing is sent and Core logs that.
