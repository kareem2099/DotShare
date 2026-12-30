# Uploading a video to YouTube

One upload is one video on one channel, straight from the user's computer to Google. It
can't be scheduled, edited or deleted from DotShare, so get it right before uploading.

## Contents
- What to ask, and what to decide yourself
- Writing the title, description and tags
- Thumbnail and playlist
- Connecting a channel the first time
- The upload, step by step
- When something goes wrong
- Rules that protect the user's channel

## What to ask, and what to decide yourself

Ask only what the user hasn't told you, together in one short message:

| Ask | Why you can't decide it |
|---|---|
| Which file | It must be one MP4, MOV or WebM, up to 2 GB, in an allowed media folder |
| Is it made for kids? (`madeForKids`) | It's a legal statement and YouTube requires it. Never guess it from the content |
| Who can watch? (`privacy`) | Suggest `private`: they can check the video in YouTube Studio, then make it public there |
| Was AI used in the video? (`aiDisclosure`) | It's their statement. See the AI table in [platforms.md](platforms.md) |

Decide yourself, and say it in one line they can change: the title, description and tags
(if they didn't write them), and which account when only one YouTube account exists.
`public` only when the user said so. Subscribers are told about public videos unless
`notifySubscribers` is false.

**Short or regular video** isn't a setting. YouTube decides from the file: vertical or
square up to 3 minutes is a Short; anything else is a regular video. The preview says which
one it will be. If that isn't what they asked for, stop and say so: they need to export the
video in the other shape, or cut it. For a WebM, DotShare can't tell; ask them.

## Writing the title, description and tags

- `title`: up to 100 characters, no `<` or `>`. Say what the viewer gets, with the
  important words first, because phones cut long titles.
- Description (the post's `text`): up to 5000 **bytes**, no `<` or `>`. An Arabic letter is
  2 bytes and an emoji 4 or more, so Arabic gets about 2,500 letters. The first two lines
  show before "more": put the point and the main link there. Chapters are lines such as
  `0:00 Intro`: only with times the user gave you.
- `tags`: up to 500 characters in total. A few real ones; they matter little.
- You can't watch the video. Write from what the user tells you, and never invent what it
  shows.
- The account's saved footer is added to the description. Use `addFooter: false` if it
  doesn't suit a video.

## Thumbnail and playlist

- `thumbnail`: a local JPEG or PNG in the media folders, 16:9 and at least 1280×720 (9:16,
  1080×1920, for a Short). DotShare has no tool that makes images: use the user's file, or
  make one with your own image tool if you have one and they ask. In VS Code, **Make with
  AI** makes one with the user's own key. Show it before they approve. A few large words at
  most; it must read at phone size. An AI-made thumbnail alone doesn't need YouTube's AI
  label.
- `playlistId` (from `list_youtube_playlists`) or `newPlaylist` (a title, only when the user
  asks for a new one), not both.
- Both are applied after the upload. If one fails, the video is still there and the receipt
  has `warnings`.

## Connecting a channel the first time

DotShare has no Google client of its own yet, so the user creates a free one once. Guide them
one step at a time, waiting for each, and never ask to see the file or its contents:

1. In [Google Cloud](https://console.cloud.google.com/), create one project and enable
   **YouTube Data API v3**.
2. In **Google Auth Platform**, set the app name and email, choose **External**, and add
   their own Google account under **Test users**.
3. In **Data access**, add the scope `https://www.googleapis.com/auth/youtube.upload` (for
   playlists also `https://www.googleapis.com/auth/youtube`).
4. In **Clients**, create a **Desktop app** client and download its JSON file.
5. In their own terminal:
   `dotshare-agent accounts connect my-channel --platform youtube --google-client client.json`
   (add `--playlists` if they want playlists). In VS Code: YouTube card → **Use your own
   Google client**.

Tell them before step 5: Google warns that the app isn't verified. It's their own project, so
they can continue. The full guide:
https://github.com/kareem2099/DotShare/blob/master/docs/YOUTUBE.md

## The upload, step by step

1. Preview. Then show, in plain words: the channel, the title, the exact description, who can
   watch, made for kids or not, Short or regular, thumbnail, playlist, and the AI label.
2. Show the preview's line about YouTube's Terms and Community Guidelines. By approving, the
   user confirms it.
3. For a big file, say that it takes a while and the computer must stay on. While a saved
   draft uploads, a copy of the video is kept in the temporary folder, so that much free
   space is needed. If your client stops slow tools, suggest VS Code, which shows progress
   and has Cancel.
4. After a clear yes, publish once. Report the link, who can watch, and every warning. If the
   video is private, say how to make it public: YouTube Studio → Content → Visibility.

## When something goes wrong

| What you see | What to do |
|---|---|
| "This build of DotShare has no Google client yet" | Guide them through connecting, above |
| "sign-in was cancelled or not allowed" | If they didn't cancel: their Google account is missing under **Test users**. They add it and connect again |
| "sign-in expired or was removed" | They run the same `accounts connect` command again. While the Google project is in "Testing" this happens every 7 days; **Audience → Publish app** stops it. After reconnecting, a saved draft needs a new preview and a new approval |
| "YouTube Data API isn't enabled" | They enable **YouTube Data API v3** in the same Google project, wait a few minutes, then retry |
| "has no YouTube channel yet" | They create a channel on youtube.com with that Google account |
| "daily YouTube upload limit of this Google Cloud project" or "channel reached YouTube's daily upload limit" | Stop. Nothing was uploaded. Offer to retry tomorrow with the same `requestId`. Never suggest another Google project or account to get around it |
| "Playlists aren't allowed for this account yet" | Give them the command from the error, or upload without a playlist |
| "Custom thumbnails need a channel with a verified phone number" | The video is up. They verify at https://www.youtube.com/verify and add the thumbnail in YouTube Studio |
| "YouTube made the video private, not public" (or similar) | The channel's settings did it. They change it in YouTube Studio |
| Any other receipt `warnings` | The video is up. Say what is missing and that they finish it in YouTube Studio. Never upload again to fix it |
| Your tool call timed out during the upload | It may still be running. Check `get_operation` with the same `requestId` after a few minutes; `publishing` means wait. Never start a second upload |
| `Failed` | No video was created. Say why; on their go-ahead publish again with the same `requestId`. The upload starts from the beginning |
| `NeedsReview` | The video may exist. They look in YouTube Studio → Content first |
| The video was removed, or the channel got a strike | DotShare can't help with that: they read YouTube's email and appeal in YouTube Studio. Don't upload it again |

## Rules that protect the user's channel

- One approval covers one upload. Never upload in bulk, in a loop, or on your own idea.
  Several videos: preview and approve each one.
- Never upload the same video again to fix a detail; they edit it in YouTube Studio.
- Don't help get around YouTube's limits with extra Google projects or accounts: YouTube can
  suspend the project, the Google account or the channel.
- If the user says that the video or its music belongs to someone else and they have no
  permission, say that it can bring a copyright strike, and don't upload it.
- Don't write misleading titles, or tags that have nothing to do with the video. YouTube
  treats them as spam.
