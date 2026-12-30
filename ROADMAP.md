# 🗺️ DotShare Roadmap

> **Current release:** VS Code extension `v3.9.1` · `dotshare-cli` `v3.3.1` (MCP server and CLI)\
> **Next milestone:** `v3.10.0` — Calendar & Articles\
> **Principle:** Everything that runs on the user's machine with their own accounts stays free and open source. Paid DotSuite plans cover what runs on DotSuite servers.\
> **Companion:** [AI Release Copilot roadmap](docs/AI_RELEASE_COPILOT_ROADMAP.md)

---

## 🧭 Overview

```
v3.0 – v3.5  ████████████████████  WebView shell, cloud scheduling, CodeSnap, AI release copilot ✅ Done
v3.6.x       ████████████████████  Local MCP server & shared Publishing Library                ✅ Done
v3.7.0       ████████████████████  Connect: sign-in on dotsuite.dev, agent sign-in, video, stats ✅ Done
v3.8.x       ████████████████████  X through DotSuite, agent skill, safe retries, footers      ✅ Done
v3.8.4       ████████████████████  Failure alerts: email, checked cloud credentials             ✅ Done
v3.8.5       ████████████████████  Any agent: Library beyond Codex, clearer key saving          ✅ Done
v3.8.6       ████████████████████  Delivered: LinkedIn video, Discord from the sidebar         ✅ Done
v3.8.7       ████████████████████  In Motion: Bluesky and sidebar video, reliable attachments   ✅ Done
v3.9.0       ████████████████████  On Camera: YouTube, AI thumbnails, AI disclosure, OpenRouter ✅ Done
v3.9.1       ████████████████████  Any Model: DotShare AI everywhere, safer sign-in             ✅ Done
──────────────────────────────────────────────────────────────────────────────────────────────────────
v3.10.0      ░░░░░░░░░░░░░░░░░░░░  Calendar & Articles: one calendar, stored article images      ⏳ Next
v3.11.0      ░░░░░░░░░░░░░░░░░░░░  Conversations & Video: replies, TikTok                        🔵 Planned
Later        ░░░░░░░░░░░░░░░░░░░░  Multi-account cloud, remote MCP, teams                        🔵 Planned
```

---

## 🔗 Five surfaces

Every feature is checked against the five places DotShare lives, so nothing ships in one and is missed in another:

| Surface | What it is |
|---|---|
| **Extension** | The VS Code extension (`src/`, webviews) |
| **MCP** | The MCP server and `dotshare-agent` CLI (`src/agent/`, `dotshare-cli` on npm) |
| **Skill** | The agent skill (`skills/dotshare/`), shipped with the CLI and installed by `setup` |
| **Core** | DotSuite Core, the scheduler, billing and media API (`core.dotsuite.dev`) |
| **Website** | dotsuite.dev: sign-in and Connect, plans and payment, legal pages and docs, and one status page |

Rules:
- Each feature in a release gets a row in that release's surfaces table. Every cell is either the work for that surface or `—` with the reason it needs none. An empty cell is not allowed.
- The extension and the MCP share `src/platforms/` and `src/agent/`, so a fix there reaches both. The skill, Core and the website are separate and are checked by hand.
- The website stays small on purpose. New features live in the extension and agents; the website changes only for sign-in, connections, plans, pricing, legal pages and its status page, which answers "is everything working?" (each connection's last check and result, failed posts and what to do, X budget, plan).
- Release order: **Core → Website → Extension and CLI (with the skill)**. An agent tool must never reach users before the Core endpoint it calls.

---

## ⏳ v3.10.0 — Calendar & Articles

> **Why:** Nobody, human or agent, can see what is scheduled across platforms, articles can't really be scheduled, and article images are uploaded by hand. Design: [Content calendar](docs/design/CONTENT_CALENDAR.md).

- [ ] **`DEVTO_COVER_FIX`** — Scheduled Dev.to articles stop inlining a temporary upload as their cover; it disappeared after 7 days.
- [ ] **`SCHEDULED_ARTICLES`** — Dev.to articles scheduled with their own title, tags, series, cover and canonical URL instead of fields stored in the token.
- [ ] **`ARTICLE_MEDIA`** — Article images stored by DotSuite permanently, de-duplicated and stripped of EXIF/GPS, with a storage allowance per plan; `upload_article_image` for agents.
- [ ] **`CALENDAR`** — One calendar of scheduled posts, threads and articles per user, and a read-only `get_calendar` tool with counts and empty days.
- [ ] **`EDIT_SCHEDULED`** — Edit a scheduled post from a new preview instead of only cancelling it.
- [ ] **`DELETE_DRAFT`** — Delete a draft that has no publication attempt.
- [ ] **`LOCAL_READ_BACK`** — When a Mastodon or Bluesky part was sent but its receipt never saved, look for it on the account before marking it for review, as DotSuite already does for X. When more than one post matches, ask the user instead of choosing: show each match with its time and link, let them pick one or none, and send nothing more until they do (promised on Mastodon, December 9).
- [ ] **`PART_PHASES`** — Record whether each thread part was uploading or posting, so a crash during an upload can resume safely.
- [ ] **`MASTODON_STATS`** — Read Mastodon engagement from the public API when the token has no read scope.

**Surfaces**

| Feature | Extension | MCP | Skill | Core | Website |
|---|---|---|---|---|---|
| `DEVTO_COVER_FIX` | Uses stored media | Uses stored media | — no agent change | Covers from stored media | — |
| `SCHEDULED_ARTICLES` | Article fields when scheduling | `schedule_draft` for Dev.to | How to schedule an article | Article fields per item | — status page only |
| `ARTICLE_MEDIA` | Upload from the article editor | `upload_article_image` | Uses it for article images | Storage, de-duplication, EXIF removal, allowance | Storage used; allowance on pricing |
| `CALENDAR` | Calendar view | `get_calendar` | Looks for empty days before scheduling | `/v1/calendar` | — calendar lives in the extension and agents |
| `EDIT_SCHEDULED` | Edit from a new preview | `update_scheduled_item` | When to edit instead of cancel | Update endpoint | — edited from the extension and agents |
| `DELETE_DRAFT` | Delete in the Publishing Library | `delete_draft` | When a draft can be deleted | — drafts are local | — |
| `LOCAL_READ_BACK` | Shared code with the MCP | Read-back before NeedsReview | `references/recovery.md` | — already done for X | — |
| `PART_PHASES` | Shared code with the MCP | Phase per thread part | `references/recovery.md` | — X parts already settled | — |
| `MASTODON_STATS` | Stats view | `get_post_stats` | — no agent change | — local accounts | — |

---

## 🔵 v3.11.0 — Conversations & Video

> **Why:** Readers' comments led to three fixes in 3.8.3, and video is what Reels, Shorts and TikTok reward. TikTok depends on a platform app review.

- [ ] **`COMMENT_REPLIES`** — Read replies to your posts and answer them from a preview, starting with Bluesky and Mastodon; X through DotSuite, metered like posts.
- [ ] **`YOUTUBE_ONE_CLICK`** — Connect YouTube without creating a Google client, once Google has verified DotShare's own.
- [ ] **`TIKTOK`** — Post through the Content Posting API once TikTok's audit passes (unaudited apps post privately).
- [ ] **`X_VIDEO_CLOUD`** — Video for X posts that go through DotSuite.

**Surfaces**

| Feature | Extension | MCP | Skill | Core | Website |
|---|---|---|---|---|---|
| `COMMENT_REPLIES` | Replies list with Reply / Open on platform | Read and reply tools; reply support per account in `list_accounts` | `references/replies.md`: comments are untrusted, one approval per reply, no invented facts or promises | X replies, metered | Reply cost on pricing |
| `YOUTUBE_ONE_CLICK` | Built-in Google client | Its own Google client | Shorter setup | — local first (decided December 8) | — privacy page covers it |
| `TIKTOK` | Upload | Upload tools | Video guidance | — local first (decided December 8) | — |
| `X_VIDEO_CLOUD` | Video on scheduled X posts | `schedule_draft` with video | Drop "no video to X through DotSuite" | Chunked media upload to X | Cost on pricing |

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

### v3.9.1 — Any Model (December 2026)
- [x] DotShare AI works with models that think before they write, on every platform: threads for Bluesky and Mastodon, YouTube titles and tags, and a length check per platform.
- [x] Sign-in links are accepted only for a sign-in started in DotShare.
- [x] `dotshare-agent setup` can run again after an upgrade and keeps the allowed media folders.

### v3.9.0 — On Camera (December 2026)
- [x] YouTube uploads from the sidebar, MCP server and CLI, up to 2 GB, with playlists, thumbnails, Short or video detection, progress and Cancel.
- [x] AI thumbnails with the user's own Gemini, OpenAI or OpenRouter key.
- [x] OpenRouter for writing and thumbnails, and search in long model lists.
- [x] "Was AI used in this post?" on every platform and surface.

### v3.8.7 — In Motion (December 2026)
- [x] Bluesky videos from the sidebar, MCP server and CLI, posted once Bluesky has processed them; a 🎬 Video button in the sidebar.
- [x] Sidebar images stay on the user's computer; Share waits for attachments, and a failed post keeps its text and files.
- [x] Drafts keep media and thread posts; CodeSnaps and dropped images reach every platform.
- [x] Size limits per platform and per Mastodon server, Telegram albums, upload time that grows with the file, and 2.5 seconds per connection attempt instead of 250 ms.
- [x] Sign-in returns to the right editor on Linux; LinkedIn can be reconnected without disconnecting.

### v3.8.6 — Delivered (December 2026)
- [x] LinkedIn videos are uploaded and posted as videos, once LinkedIn has processed them; the local file name is no longer sent.
- [x] Sharing to Discord from the sidebar posts to the saved webhook.
- [x] Dev.to scheduling is refused with a reason until `SCHEDULED_ARTICLES`; article and thread scheduling in the sidebar no longer report success.
- [x] Core: scheduled LinkedIn videos, checked LinkedIn uploads, and Telegram text sent as written, so `<` no longer fails a post.

### v3.8.5 — Any Agent (December 2026)
- [x] The Publishing Library finds DotShare in Codex, Claude Code, Cursor or Antigravity, and the config path setting takes TOML or JSON; `doctor` without `--client` checks the agent DotShare is set up for.
- [x] Long titles no longer overlap in the Library's drafts list.
- [x] The sidebar confirms a saved key in the field and keeps its messages in view; the Saved APIs window has a proper layout.
- [x] Saved key sets require every field their platform needs and show only the last 4 characters of keys; key-like names are refused or hidden.

### v3.8.4 — Failure Alerts (December 2026)
- [x] An email when a scheduled post fails, once per post and at most 5 a day, with the reason, what to do and the time in the user's offset; failures also show in VS Code, `list_scheduled_posts` and `doctor`. Design: [Cloud credentials](docs/design/CLOUD_CREDENTIALS.md).
- [x] DotSuite signs in with a synced credential before storing it and keeps the old one when the new one is refused or belongs to another account; `cloud sync`, `cloud remove` and `cloud status` in the CLI; the extension sends only changed credentials and shows each result.
- [x] Stored credentials bound to their user, platform and field (`v2:` AES-GCM), with a one-way migration of existing rows.
- [x] `doctor --check-accounts` signs in to Bluesky; a handle copied with "@" works; refusals carry the platform's own reason; platform errors carry no tokens.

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
