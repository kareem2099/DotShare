# Platform limits

Preview enforces all of these, so you don't need to count perfectly, but writing
within them avoids a round of fixes. `list_accounts` returns each account's
capabilities, and a Mastodon account's limits come from its own instance.
A test keeps these tables in sync with DotShare's code.

## Text and threads

| Platform | Text limit | Threads | Media per post | Notes |
|---|---|---|---|---|
| X | 280 | yes | 4 | URLs count as 23 characters. |
| Bluesky | 300 | yes | 4 | Links, #hashtags and @handle.domain mentions become clickable; unknown handles stay plain text. |
| Mastodon | 500 | yes | 4 | 500 is the default; the instance's own limit applies. URLs count as 23. |
| LinkedIn | 3000 | no | 1 | `firstComment` up to 1250 characters, posted right after. |
| Telegram | 4096 | no | 10 | 1024 as a caption with media; 2–10 files go as one album. No Markdown. |
| Discord | 2000 | no | 10 | Renders Markdown. |
| Dev.to | 100000 | no | 50 | Markdown article; images must be public HTTPS URLs. Needs `article` metadata. |
| YouTube | 5000 | no | 1 | One video; the text is its description, without `<` or `>`. Needs `video` details. |

Dev.to `article`: `title` ≤128, `tags` ≤4 (lowercase letters and digits),
`description` ≤500, `series` ≤100, optional `canonicalUrl` and `coverImage`
(HTTPS), `published` (false saves a Dev.to draft).

YouTube `video`: `title` ≤100 without `<` or `>`, `tags` ≤500 characters in total,
`privacy` (`private` by default, `unlisted` or `public`), `madeForKids` (YouTube
requires an answer: ask the user), `notifySubscribers`. A public video is
visible to everyone as soon as YouTube has processed it: use `public` only when the user
said so, and name the privacy when you ask for approval. Pass on any receipt `warnings`. DotShare can't edit a video or read its stats.

- Short or regular video: YouTube decides, there is no setting. Vertical or square up to 3
  minutes is a Short; anything else is a regular video. The preview's warnings say which one
  this file will be. Tell the user, especially when it isn't what they asked for: then they
  need to export the video in the other shape or cut it.
- `thumbnail`: a local JPEG or PNG in the media folders, 16:9 and at least 1280×720 (9:16,
  1080×1920, for a Short).
  DotShare has no tool that makes images: use the user's file, or make one with your own
  image tool if you have one and they ask. Show it before they approve. A few large words
  at most; it must read at phone size. YouTube takes custom thumbnails only from channels
  with a verified phone number. An AI-made thumbnail alone doesn't need YouTube's AI label.
- `playlistId` (from `list_youtube_playlists`) or `newPlaylist` (a title, only when the
  user asks for a new one), not both. If playlists aren't allowed yet, the error has the
  command for the user to run.
- Both happen after the upload. If the receipt has `warnings`, the video is published but
  that part isn't done: say so, point to YouTube Studio, and never upload it again.

## AI disclosure

| Platform | `assisted` | `media` | `generated` |
|---|---|---|---|
| X | line | X's label | X's label with media, otherwise line |
| YouTube | line | YouTube's label | YouTube's label |
| Dev.to | Dev.to's label (some AI) | Dev.to's label (some AI) | Dev.to's label (fully AI) |
| Others | line | line | line |

The line goes at the end of the last part and counts toward the limit: "Written with AI
assistance.", "Includes AI-generated media." or "Made with AI." `media` on a post
without media adds nothing. X's and YouTube's labels are about realistic AI-made or
AI-edited media, not text. The preview's `aiDisclosure.as` says which one each account
gets (`label` or `text`). A post that needs X's label can't be scheduled yet.

## Media sizes

Local files only (inside the media folders allowed at setup), checked by their
content, not their extension. Sizes in MB are MiB (1 MB = 1,048,576 bytes).

| Platform | Images (PNG, JPEG) | WebP | GIF | Video (MP4, MOV) | WebM |
|---|---|---|---|---|---|
| X | 5 MB | no | 15 MB | 512 MB | no |
| Bluesky | 2,000,000 bytes | yes | no | 95 MB | no |
| Mastodon | 8 MB | yes | 16 MB | 99 MB | yes |
| LinkedIn | 8 MB | no | no | 200 MB | no |
| Telegram | 8 MB | no | 50 MB | 50 MB | no |
| Discord | 8 MB | yes | 10 MB | 10 MB | yes |
| YouTube | no | no | no | 2 GB | yes |

On X, Bluesky and Mastodon a video or GIF must be the post's only media; on
Telegram a GIF can't join an album. Images and GIFs on X through DotSuite are at most
5 MB. A Mastodon server can set lower limits; preview checks them. Bluesky
needs a confirmed email address for videos and limits how many an account posts a
day; when it refuses one, nothing is posted and the error says why. Changing a file after
preview needs a new preview.

## X through DotSuite: what it costs

X charges for every post made through DotShare's X app, so an X account connected
through DotSuite has a monthly X budget on the user's plan. It works like a card
payment:

1. **Held:** preview shows the most the posts can cost, for example "up to $0.215 …
   will be held for 2 post(s), 1 with a link", and how much of the month's budget
   will be left at least. A post the budget can't cover is refused before anything
   is sent.
2. **Charged:** after posting, the user pays what X actually deducted, and the rest
   of the hold goes back to the budget. Replies often cost less than the hold.

What to tell the user, before they approve: the "up to" amount in one short line.
Only go into how the hold works if they ask.

Saving budget, if they ask: a link makes a post cost much more to hold (about 13
times a plain post), so offer, as a comparison, to keep the link out of the first
post or leave it out. Don't change where the link goes without asking.

X through DotSuite supports images and GIFs, not videos, and post stats aren't
available for those accounts. Only one X account per request can post through
DotSuite.
