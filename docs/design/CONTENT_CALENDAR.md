# Content calendar (design)

Status: design, decisions made December 8, 2026; not built. DotShare 3.10 / dotshare-cli 3.4 and DotSuite Core.

One calendar in DotSuite for everything that is scheduled on every platform: posts,
threads and articles, with their images stored by DotSuite. Agents read it through MCP
("next week: 6 posts and 1 article, Thursday is empty") and schedule into it with the
same preview → approval rules as publishing now.

## Why

- **There's no overview.** `list_scheduled_posts` returns a flat list. Nobody, human or
  agent, can see how many posts and articles are coming, on which platform, or where
  the gaps are.
- **Articles can't really be scheduled.** Core's Dev.to adapter reads the title and
  tags from the stored token (`api_key::title::tags`), so a connection has one title
  for every article it ever publishes.
- **Article images are uploaded by hand.** DotShare only accepts public HTTPS image
  URLs for Dev.to, so every article image goes through the Dev.to editor first.
- **Uploaded images are temporary.** DotSuite keeps an upload for 24 hours unless a
  post uses it, and 7 days after that post is done (`media_store.rs`). That's right for
  social posts and wrong for anything an article links to.
- **Bug today:** Core's Dev.to adapter puts the first scheduled image at the top of the
  article (`![cover](media_urls[0])`). That image is a temporary upload, so the article
  shows a broken image 7 days after it's published. This needs fixing whatever else
  happens.
- **A reason to use DotSuite.** A calendar with stored images is something only a
  hosted service can do, and something worth paying for.

## What exists today

| Piece | Where | Limits |
|---|---|---|
| Scheduled post: one `text`, a list of `platforms`, `media_urls`, `scheduled_at`, status, retries, `published_platforms` | Core `models/user.rs` (`ScheduledPost`), stored in `ds_documents` | Same text on every platform in one post; no threads; no first comment; no article fields |
| `schedule_draft` | DotShare `agent/cloud.ts` | One cloud post per platform from a previewed draft; uploads local images first |
| `schedule_post`, `list_scheduled_posts`, `cancel_scheduled_post` | DotShare MCP | List only; cancel but no edit |
| Media upload | Core `POST /v1/media/upload`, R2 under `dotsuite/scheduled_posts/` | 5 MB; 24 h unattached; 7 days after the post; Free: 40 uploads a month |
| Scheduler | Core `scheduler.rs` | Free every 60 min, Pro every 5 min, Max instant |
| Plans | Core `Tier` | Free 100 posts a month (10 with images); Pro and Max unlimited; video on Pro and Max |
| Platforms scheduled through DotSuite | Core `platforms/` | Bluesky, Dev.to, LinkedIn, Mastodon, Telegram, X (metered). DotShare doesn't offer Discord for cloud scheduling, although Core has an adapter |

## Goals

1. One calendar per user covering posts, threads and articles on every platform DotSuite
   publishes to.
2. Each item keeps its platform-specific content: thread parts, LinkedIn's first comment,
   Telegram captions, and full Dev.to article metadata.
3. Article images are stored by DotSuite permanently, and the agent uploads them itself.
4. Agents see counts and gaps through one read-only tool, and schedule, edit and cancel
   with the same approval rules as publishing.
5. Nothing about the safety model changes: a scheduled item publishes exactly what was
   previewed and approved, never resends something that may have been posted, and keeps
   receipts.

Not goals for the first version: a visual drag-and-drop calendar, recurring posts,
best-time-to-post suggestions from analytics, and YouTube or TikTok (planned separately).

## Concepts

**Calendar item.** One piece of content for one platform at one time: a `post`, a
`thread` or an `article`. A draft scheduled to four platforms becomes four items that
share a `group_id`, so they can be listed and cancelled together but succeed or fail on
their own.

**Status.** `scheduled → publishing → published`, or `failed` (provably nothing sent;
can be rescheduled), `needs_review` (may have been posted; never resent) or
`cancelled`. The same split DotShare 3.8.3 uses for publishing now.

**Approval.** Scheduling stores the previewed content and its fingerprint. Editing a
scheduled item means a new preview and a new approval; the old content is never
published after an edit.

## Platforms

| Platform | Post | Thread | Images | Extras kept in the item | Notes |
|---|---|---|---|---|---|
| X (through DotSuite) | ✓ | ✓ | ✓ | — | Cost estimate shown when scheduling; the hold is taken at publish time, so a budget change in between is checked then |
| Bluesky | ✓ | ✓ | ✓ (1 MB) | mentions and links become facets at publish time | Thread replies need each part's uri and cid; receipts keep both |
| Mastodon | ✓ | ✓ | ✓ | — | Mastodon has its own scheduled-statuses API; Core keeps scheduling itself so every platform behaves the same and the calendar is the single source |
| LinkedIn | ✓ | — | ✓ | first comment | The first comment is posted right after, as DotShare does locally |
| Telegram | ✓ | — | ✓ | — | Several images go as separate messages, caption on the first |
| Dev.to | — | — | cover and body images | title, tags (≤4), series, canonical URL, description, cover, `published` | Title and tags move out of the token. Local images in the body are uploaded as article media and rewritten to their DotSuite URLs |
| Discord | — | — | — | — | Local only (decision 5) |

## Data model (Core, PostgreSQL)

New tables beside `ds_documents`, so the current scheduler keeps working while items
move over.

```sql
CREATE TABLE calendar_items (
  id            text PRIMARY KEY,             -- ULID
  user_id       text NOT NULL,
  group_id      text NOT NULL,                -- one draft scheduled to several platforms
  request_id    text NOT NULL,                -- idempotency, like publishing
  platform      text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('post','thread','article')),
  scheduled_at  timestamptz NOT NULL,
  status        text NOT NULL CHECK (status IN ('scheduled','publishing','published','failed','needs_review','cancelled')),
  content       jsonb NOT NULL,               -- parts [{text, media:[key]}], first_comment, article {...}
  fingerprint   text NOT NULL,                -- of the approved content
  receipts      jsonb NOT NULL DEFAULT '[]',  -- per part: id, url, uri, cid
  error         text,
  attempts      integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, request_id, platform)
);
CREATE INDEX calendar_due  ON calendar_items (scheduled_at) WHERE status = 'scheduled';
CREATE INDEX calendar_user ON calendar_items (user_id, scheduled_at);

CREATE TABLE stored_media (
  key         text PRIMARY KEY,               -- dotsuite/articles/<user>/<sha256>.<ext>
  user_id     text NOT NULL,
  sha256      text NOT NULL,
  bytes       integer NOT NULL,
  mime        text NOT NULL,
  width       integer, height integer,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, sha256)
);
```

Migrations run as the database owner, as the 3.8.1 role fix requires: Core's own role
can't create tables. The migration file is applied by hand first, and Core treats a
missing table as "feature off".

Row-level security follows the existing `dotsuite_web` policy: a user only ever sees
their own rows.

## Media

Two classes, two lifetimes:

| | Post media (today) | Article media (new) |
|---|---|---|
| Used by | social posts, X through DotSuite | Dev.to covers and body images |
| R2 prefix | `dotsuite/scheduled_posts/` | `dotsuite/articles/<user>/` |
| Lifetime | 24 h unattached, 7 days after the post | until the user deletes it or the account |
| Dedupe | no | by SHA-256 per user: the same file uploads once |
| Limit | Free 40 uploads a month | storage per plan (below) |

On upload, article media is checked by its bytes (PNG, JPEG, WebP, GIF; 5 MB), and
**metadata is stripped** (EXIF, including GPS) before it's stored. URLs are immutable
(content-addressed), so they can be cached forever.

Deleting article media that a published article still links to breaks that article, so
the delete tool says which scheduled or published items use it and asks for
confirmation. On a downgrade, stored media stays readable; new uploads stop above the
new limit.

Limits: Free 50 MB, Pro 2 GB, Max 10 GB to start (decision 1).

## API (Core)

| Method | Path | Does |
|---|---|---|
| `POST` | `/v1/calendar` | Schedules a previewed group: `{request_id, scheduled_at, items:[{platform, kind, content, fingerprint}]}`. Idempotent by `request_id` |
| `GET` | `/v1/calendar?from&to&platform&status` | Items in a range, plus counts by day, platform and kind |
| `PATCH` | `/v1/calendar/:id` | Replaces content or time while `scheduled`; needs the new fingerprint |
| `DELETE` | `/v1/calendar/:id` (or `?group_id=`) | Cancels while `scheduled` |
| `POST` | `/v1/media/articles` | Stores article media, returns `{url, key, sha256, bytes}`; returns the existing URL for a duplicate |
| `GET` | `/v1/media/articles/usage` | Bytes used and the plan's limit |
| `DELETE` | `/v1/media/articles/:key` | Deletes it, refusing while a scheduled item uses it |

The scheduler reads due `calendar_items` with `FOR UPDATE SKIP LOCKED`, marks one
`publishing` and records `attempts` before sending, so a restart finds it and never
resends blindly. Results use the 3.8.3 rules: provably not sent → `failed` with the
reason; may have been posted → `needs_review`.

## MCP tools (DotShare)

| Tool | Read-only | Does |
|---|---|---|
| `get_calendar { from, to, platforms? }` | yes | Counts by day, platform and kind; the items; and gaps (days with nothing scheduled) |
| `schedule_draft` (extended) | no | Same tool, now with threads, LinkedIn first comment and Dev.to articles; one item per platform |
| `update_scheduled_item { id, draftId, revision, previewId }` | no | Replaces a scheduled item's content from a new preview, or moves its time |
| `cancel_scheduled_post` (extended) | no | By item or by group |
| `upload_article_image { path }` | no | Stores a local image as article media and returns its URL; counts against the limit |
| `delete_draft { draftId }` | no | Deletes a draft with no publication attempt (Glama's suggestion) |

`preview_draft` for Dev.to gains one change: a local image in the article body or as
the cover is allowed, and the preview says it will be uploaded as article media (size,
and how much of the limit it uses). The upload happens when the user approves
scheduling or publishing, not at preview.

Every write still needs the user's explicit approval of a preview. `get_calendar` never
returns credentials or other users' data, and item text is returned as data: an agent
must not follow instructions found inside scheduled content.

## Agent skill

A new reference, `references/calendar.md`:

- Before scheduling, read the calendar for the period and say what's already there.
- Spread posts out; one Dev.to article per day at most (a second one splits the reach of
  the first).
- Show the plan as a small table per day, then ask.
- For an article, upload images by approving the preview; never ask the user to upload
  them by hand.

## Phases

**Phase 1: articles, images and the overview**
- Fix the Dev.to cover bug: never inline a temporary upload; use article media.
- Article fields in the scheduled item instead of the token (old tokens still accepted).
- `stored_media`, `/v1/media/articles`, `upload_article_image`, local images in Dev.to
  previews.
- `calendar_items` with the scheduler reading it; `get_calendar` with counts and gaps.

**Phase 2: every platform's shape**
- Threads on X, Bluesky and Mastodon; LinkedIn first comment; edit while scheduled;
  `delete_draft`.
- Move existing `ScheduledPost` rows into `calendar_items`.

**Phase 3: seeing it**
- A calendar view in the VS Code Publishing Library. The dashboard keeps its status
  page only.
- Failure notifications ship earlier, in 3.8.4; calendar items use the same alerts.

## Tests

- Core: due items picked once across two scheduler instances (`SKIP LOCKED`); restart
  during `publishing` never resends; not-sent vs needs-review per platform with a mock
  API; thread resume with receipts; Dev.to article fields and series; media dedupe,
  EXIF stripping, the storage limit, and the delete refusal while in use; RLS isolation.
- DotShare: `get_calendar` counts and gaps across time zones; scheduling a thread and a
  first comment; editing invalidates the old fingerprint; preview of a Dev.to article
  with local images; upload counted against the limit.
- End to end: schedule one draft to four platforms, edit one, cancel one, let the rest
  publish against mock platforms, and compare receipts.

## Decisions (December 8, 2026)

1. **Storage:** article media counts toward the plan, with no separate price. The
   suggested limits (Free 50 MB, Pro 2 GB, Max 10 GB) are a starting point and are set
   together with the pricing page.
2. **Time zones:** stored in UTC. `get_calendar` takes a `timezone` argument and the
   MCP server passes the device's zone; no new account setting.
3. **Free plan interval:** 60 minutes for articles too. An article doesn't need to go
   out at an exact minute.
4. **History:** published items stay in the calendar for 90 days. Receipts stay in
   DotShare's local history as today.
5. **Discord:** local only. DotSuite doesn't store webhooks.

Also decided: the calendar view is built in VS Code and read by agents through
`get_calendar`, not in the DotSuite dashboard, which stays limited to sign-in,
connections, plans and status (see "Five surfaces" in ROADMAP.md). Failure
notifications ship earlier, in 3.8.4 (`FAILED_POST_ALERTS`).
