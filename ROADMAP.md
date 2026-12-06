# 🗺️ DotShare Roadmap

> **Current release:** VS Code extension `v3.8.3` · `dotshare-cli` `v3.2.3` (MCP server and CLI)\
> **Next milestone:** `v3.9.0` — Calendar & Articles\
> **Principle:** Everything that runs on the user's machine with their own accounts stays free and open source. Paid DotSuite plans cover what runs on DotSuite servers.\
> **Companion:** [AI Release Copilot roadmap](docs/AI_RELEASE_COPILOT_ROADMAP.md)

---

## 🧭 Overview

```
v3.0 – v3.5  ████████████████████  WebView shell, cloud scheduling, CodeSnap, AI release copilot ✅ Done
v3.6.x       ████████████████████  Local MCP server & shared Publishing Library                ✅ Done
v3.7.0       ████████████████████  Connect: sign-in on dotsuite.dev, agent sign-in, video, stats ✅ Done
v3.8.x       ████████████████████  X through DotSuite, agent skill, safe retries, footers      ✅ Done
──────────────────────────────────────────────────────────────────────────────────────────────────────
v3.9.0       ░░░░░░░░░░░░░░░░░░░░  Calendar & Articles: one calendar, stored article images      ⏳ Next
v3.10.0      ░░░░░░░░░░░░░░░░░░░░  Conversations & Video: replies, YouTube, TikTok               🔵 Planned
Later        ░░░░░░░░░░░░░░░░░░░░  Multi-account cloud, remote MCP, teams                        🔵 Planned
```

---

## ⏳ v3.9.0 — Calendar & Articles

> **Why:** Nobody, human or agent, can see what is scheduled across platforms, articles can't really be scheduled, and article images are uploaded by hand. Design: [Content calendar](docs/design/CONTENT_CALENDAR.md).

- [ ] **`DEVTO_COVER_FIX`** — Scheduled Dev.to articles stop inlining a temporary upload as their cover; it disappeared after 7 days.
- [ ] **`SCHEDULED_ARTICLES`** — Dev.to articles scheduled with their own title, tags, series, cover and canonical URL instead of fields stored in the token.
- [ ] **`ARTICLE_MEDIA`** — Article images stored by DotSuite permanently, de-duplicated and stripped of EXIF/GPS, with a storage allowance per plan; `upload_article_image` for agents.
- [ ] **`CALENDAR`** — One calendar of scheduled posts, threads and articles per user, and a read-only `get_calendar` tool with counts and empty days.
- [ ] **`EDIT_SCHEDULED`** — Edit a scheduled post from a new preview instead of only cancelling it.
- [ ] **`DELETE_DRAFT`** — Delete a draft that has no publication attempt.
- [ ] **`LOCAL_READ_BACK`** — When a Mastodon or Bluesky part was sent but its receipt never saved, look for it on the account before marking it for review, as DotSuite already does for X.
- [ ] **`PART_PHASES`** — Record whether each thread part was uploading or posting, so a crash during an upload can resume safely.
- [ ] **`MASTODON_STATS`** — Read Mastodon engagement from the public API when the token has no read scope.

---

## 🔵 v3.10.0 — Conversations & Video

> **Why:** Readers' comments led to three fixes in 3.8.3, and video is what Reels, Shorts and TikTok reward. YouTube and TikTok depend on platform app reviews, which start now.

- [ ] **`COMMENT_REPLIES`** — Read replies to your posts and answer them from a preview, starting with Bluesky and Mastodon; X through DotSuite, metered like posts.
- [ ] **`YOUTUBE`** — Upload videos and Shorts once Google verifies the app (unverified apps can only upload private videos).
- [ ] **`TIKTOK`** — Post through the Content Posting API once TikTok's audit passes (unaudited apps post privately).
- [ ] **`X_VIDEO_CLOUD`** — Video for X posts that go through DotSuite.

---

## 🔵 Later — Cloud, Teams & Verified Publishing

- [ ] **`CLOUD_MULTI_ACCOUNT`** — Several accounts per platform on DotSuite. Free 1, Pro 3, Max unlimited.
- [ ] **`REMOTE_MCP`** — A hosted MCP endpoint with OAuth sign-in, so ChatGPT and Claude.ai can draft and schedule without installing anything.
- [ ] **`RELEASE_CAMPAIGNS`** — Schedule one release across several platforms and accounts as a single campaign.
- [ ] **`SYNCED_DRAFTS`** — Drafts and the approval queue synced across devices (Pro and Max).
- [ ] **`TEAM_APPROVALS`** — Shared libraries with reviewer roles and approvals bound to a revision (Max).
- [ ] **`PROVENANCE_VIEW`** — Compare draft revisions and show the sources next to the AI-written claims they support.
- [ ] **`POST_PUBLISH_CHECK`** — Read each post back and record in the receipt whether images, links and the first comment are present.
- [ ] **`LINK_CARDS`** — Rich link previews on Bluesky and LinkedIn.
- [ ] **`FAILED_POST_ALERTS`** — Notify the user when a scheduled post fails.
- [ ] **`TOKEN_EXPIRY`** — Expiry warnings in previews and for tokens pasted with `accounts add`.
- [ ] **`RELEASE_SCRIPT`** — `npm run release <version>`: one source of truth for every version string, both artifacts built and verified, and the exact publish commands printed.

---

## 🧱 Maintenance (ongoing)

- [ ] **`WORKSPACES_LAYOUT`** — Split the repository into npm workspaces (`packages/core`, `packages/extension`, `packages/cli`) so the CLI no longer publishes by copying `package.cli.json` over `package.json`.
- [ ] **`DEPENDENCY_HYGIENE`** — Keep Dependabot alerts at zero; record dismissals with a reason (like the dev-only `deepmerge` alert, which has no fixed version).
- [ ] **`TOOLING`** — Keep `@vscode/vsce` current (4.x).
- [x] **`CI_PIPELINE`** — GitHub Actions on every push and pull request: lint, type-check, all Jest suites and the production build. The `verify-*` scripts need a real OS keyring and run locally before each release.

---

## ✅ Completed

### v3.8.3 — Safe Retries (December 2026)
- [x] A publish that provably sent nothing is `Failed` and can be retried with the same request ID; threads on Mastodon, Bluesky and X continue from the part that stopped. Anything that may have been posted is still never resent.
- [x] Timeouts on every request (60 s per post, 5 min per upload); a retry is refused if the posts it would send changed.
- [x] A saved footer per account; `npx -y dotshare-cli` starts the MCP server; listed in the official MCP Registry, published automatically after each release.
- [x] DotSuite: X posts with no answer are looked up before they're charged; crashed holds settled hourly; a bounded wait for the publishing lock.

### v3.8.0 – v3.8.2 — Fair X & Skilled Agents (November 2026)
- [x] X posts through DotSuite with a monthly X budget, held and settled at what X actually deducts.
- [x] A rewritten agent skill that `setup` installs for Claude Code, Codex, Cursor and Antigravity, or any agent with `--skills-dir`.

### v3.7.0 — Connect (November 2026)
- [x] Auth server security fixes: editor scheme allowlist, required LinkedIn state, no client-supplied `userId` (deployed to the Vercel server November 11).
- [x] LinkedIn/X sign-in moved to `dotsuite.dev/api/connect`, server-side with signed state and PKCE; dashboard Connect buttons save accounts for cloud scheduling with the signed-in session user.
- [x] One `DOTSUITE_CONNECT_URL` in the extension and CLI; saved Vercel URLs migrate automatically.
- [x] `dotshare-agent accounts connect` (browser sign-in, tokens encrypted to the CLI) and automatic X token refresh.
- [x] `schedule_draft`, `get_post_stats`, agent video/GIF, Bluesky mentions, setup for Claude Code and Cursor, and the DotShare agent skill.

### v3.6.1 — Field Fixes (November 2026)
- [x] Clickable Bluesky links and hashtags (rich-text facets with UTF-8 byte offsets).
- [x] LinkedIn `firstComment`, posted right after the post; a failed comment never republishes the post.
- [x] Locks recover after crashes and wait for other writers; several MCP clients can share one library.
- [x] Damaged records no longer hide the rest of the history or drafts; locale-independent fingerprints; relative image paths inside `DOTSHARE_MEDIA_ROOTS`; Mastodon `profile` scope documented; activation no longer blocked by `NODE_TLS_REJECT_UNAUTHORIZED=0`.

### v3.6.0 — MCP & Publishing Library (November 2026)
- [x] Local MCP server (`dotshare-cli` 3.0.0) with 23 tools: accounts, drafts, templates, previews, publishing, history and cloud scheduling.
- [x] Shared Publishing Library in VS Code, saved previews bound to a revision, and per-account receipts.
- [x] Encrypted local records (AES-256-GCM, master key in the OS keyring), `setup` and `doctor`.

### v3.5.x — AI Release Copilot & Mastodon
- [x] **3.5.3:** Mastodon publishing to any instance; Mastodon cloud scheduling; thread images fixed; plan alignment.
- [x] **3.5.2:** Dev.to article generator, frontmatter builder, live Markdown preview, release-evidence engine.
- [x] **3.5.1:** Smart CTA hub, live model discovery for Gemini, OpenAI, Claude, DeepSeek and Grok.
- [x] **3.5.0:** Project context engine, five writing tones, English and Arabic generation.

### v3.0 – v3.4 — Foundation
- [x] WebView shell, router and theming; toasts and shortcuts.
- [x] Cloud scheduling with Cloudflare R2 media; OAuth through the auth server.
- [x] DotSuite accounts and billing, GitHub Gists, and removal of the local scheduler.
- [x] CodeSnap, and removal of Facebook, Reddit and Medium.

---

## 🧩 Where things live

| Piece | Location |
|---|---|
| VS Code extension | `src/` (`extension.ts`, `handlers/`, `ui/`, `media/`) |
| Platform adapters (shared by extension, CLI and MCP) | `src/platforms/` |
| MCP server, CLI agent commands, drafts, templates | `src/agent/`, `bin/dotshare-mcp.js`, `bin/dotshare-agent.js` |
| Publishing Library bridge | `src/library/` |
| Encryption, locks, redaction, HTTP hardening | `src/security/` |
| Scheduler, billing, media API | `dotsuite-core`, private repository (`core.dotsuite.dev`) |
| Website, dashboard, pricing | `dotsuite` (`dotsuite.dev`) |
| OAuth for LinkedIn and X | `dotsuite.dev/api/connect` (since v3.7.0) |

---

*Last updated: December 2026*
