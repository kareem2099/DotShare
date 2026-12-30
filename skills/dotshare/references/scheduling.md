# Scheduling through DotSuite

Local publishing needs the user's machine to be on. To post later while it's off,
DotShare schedules through the user's DotSuite account (dotsuite.dev).

| | Post now (local) | Schedule (DotSuite) |
|---|---|---|
| Machine must be on | yes | no |
| Threads, LinkedIn first comment, video, X's AI label | yes | no |
| Platforms | all eight | X, LinkedIn, Bluesky, Mastodon, Telegram |
| Accounts | local account IDs | the platforms connected in the DotSuite dashboard |
| Limits | the platform's | plus the user's DotSuite plan |

Use this table when the user is choosing. If they want scheduling but have no cloud
connections, explain the option once; don't push it otherwise.

## Setup

The user runs `dotshare-agent cloud login` in their terminal once. Platforms reach
DotSuite in one of three ways, all done by the user:

| Platform | How |
|---|---|
| X, LinkedIn | Connect on dotsuite.dev |
| Bluesky, Mastodon, Telegram, LinkedIn | `dotshare-agent cloud sync <account>` in their terminal, or saving the account in the VS Code extension and opening scheduling |

DotSuite signs in with a synced credential before keeping it, and keeps the old one if
the new one is refused or belongs to another account. **Never run `cloud sync` or
`cloud remove` yourself**, and there is no tool for them: they send or delete the
user's secrets, so the user runs them.

## Check before scheduling

`list_cloud_connections` returns each connection's account, `source`, `verified_at`
and the result of its last scheduled post (`last_result`, `last_error`). Before
scheduling to a platform:
- Not listed: tell the user how to connect it (table above).
- `last_result: "failed"`: say so with the error, and that this post will likely fail
  too until they update the credential and sync it again.

## Schedule a draft

`schedule_draft { draftId, expectedRevision, previewId, requestId, scheduledAt }`,
only after the user approves the preview **and** the time:
- Makes one cloud post per platform with that platform's own variant, and uploads
  local images and GIFs to DotSuite.
- `scheduledAt` needs a timezone (`2026-12-01T10:00:00+02:00`) and at least a minute
  of lead time. Confirm the time back in the user's timezone ("Monday 10:00 Cairo
  time").
- Single posts only: no threads, no LinkedIn first comment, no video, one text per
  platform. If the draft has those, offer a comparison: shorten to one post, or post
  now instead.
- The draft becomes `Scheduled`. A retry needs the same `requestId` and time.

## Other scheduling tools

- `schedule_post { requestId, platforms, text, mediaUrls, scheduledAt }` sends one
  text to several platforms without a draft. `mediaUrls`: up to 4 HTTPS URLs.
- `list_scheduled_posts` returns the pending posts with the IDs for
  `cancel_scheduled_post { requestId, postId }` (cancel only on the user's request),
  and the most recent `failed` posts with `last_error` and `advice`. When the user
  asks what's scheduled or whether things went out, report failed posts first, with
  the advice in plain words.
