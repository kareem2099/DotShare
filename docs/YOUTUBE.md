# YouTube

DotShare uploads a video from your computer straight to your channel, with its title,
description, tags, thumbnail and privacy, and can add it to a playlist. You sign in with
Google directly: nothing goes through DotSuite. DotShare asks only for permission to
upload videos; playlists need a second permission, which you turn on only if you want them.

## Who can watch

Videos are **private** unless you choose Unlisted or Public. A public video is visible to
everyone as soon as YouTube has processed it. If your channel's own settings make YouTube
use another privacy, DotShare tells you after the upload.

(Until November 2026, YouTube locked videos from unreviewed Google Cloud projects as private.
It [no longer does](https://developers.google.com/youtube/v3/revision_history).)

## Connect

- **VS Code:** open the DotShare sidebar, find the YouTube card and click **Connect with
  Google**.
- **Terminal:** `dotshare-agent accounts connect my-channel --platform youtube`

If you manage several channels, Google asks which one to use. To use another channel
later, disconnect and connect again (or add a second account in the terminal).

DotShare has no Google client of its own yet, because Google must verify it first. Create
your own once with the steps below. It's free.

By connecting, you agree to [YouTube's Terms of Service](https://www.youtube.com/t/terms).
[DotShare's privacy policy](https://dotsuite.dev/en/dotshare/privacy) and
[Google's](https://policies.google.com/privacy) apply.

## Create your own Google client

1. Open [Google Cloud](https://console.cloud.google.com/), create a project, and enable
   **YouTube Data API v3** under **APIs & Services → Library**.
2. Under **Google Auth Platform**, set an app name and your email. Choose **External**
   as the audience, and add your own Google account under **Test users**.
3. Under **Data access**, add the scope
   `https://www.googleapis.com/auth/youtube.upload`, and for playlists also
   `https://www.googleapis.com/auth/youtube`.
4. Under **Clients**, create a client of type **Desktop app** and download its JSON
   file.
5. Use the file:
   - **VS Code:** YouTube card → **Use your own Google client** → **Choose client file**.
   - **Terminal:** `dotshare-agent accounts connect my-channel --platform youtube --google-client client.json`

Google shows a warning that it hasn't verified the app. That is your own project, so
you can continue. While the project's status is **Testing**, Google ends the sign-in
after 7 days, and you connect again. To avoid that, open **Audience** in Google Cloud, click
**Publish app**, and connect once more. The warning stays until Google has verified the
app, and up to 100 people can use an unverified one.

A Google Cloud project can upload 100 videos a day.

## Post a video

- **VS Code:** YouTube card → **Create Post**. Choose one video, write a title, answer
  "Is it made for kids?" (YouTube requires it) and click Share. The text is the
  description.
- **AI agent:** "Upload demo.mp4 to my YouTube channel as unlisted." The agent previews
  it first, and uploads only after you approve.
- **Terminal:** `dotshare-agent publish --input video.json`

```json
{
  "requestId": "demo-video-1",
  "accountIds": ["my-channel"],
  "text": "What the video shows.",
  "media": ["/absolute/path/demo.mp4"],
  "video": { "title": "DotShare in 60 seconds", "tags": ["vscode"], "privacy": "private", "madeForKids": false,
             "thumbnail": "/absolute/path/cover.png", "newPlaylist": "Product demos" }
}
```

| | Limit |
|---|---|
| File | One MP4, MOV or WebM, up to 2 GB |
| Title | 100 characters, no `<` or `>` |
| Description | 5,000 bytes, no `<` or `>`. An Arabic letter is 2 bytes, so about 2,500 Arabic letters |
| Tags | 500 characters in total |
| Thumbnail | JPEG or PNG, up to 50 MB; 16:9 and at least 1280×720 looks best |
| Playlist | One per upload; a new one takes a title of up to 150 characters |

A large upload continues where it stopped when the connection drops. In VS Code you see its
progress and can cancel it. DotShare can't
schedule videos, edit a video or read its stats.

## Short or regular video

YouTube has no setting for this. It [decides from the file](https://support.google.com/youtube/answer/15424877):

| | Shape | Length | Best thumbnail |
|---|---|---|---|
| Short | Vertical or square, such as 1080×1920 | Up to 3 minutes | 1080×1920 |
| Regular video | Horizontal, such as 1920×1080, or anything over 3 minutes | Any | 1280×720 or larger |

As soon as you choose a video, DotShare reads its size and length, tells you which one it
will be, and says what to change if you want the other. AI thumbnails are made in the matching
shape. In the terminal and with an AI agent, the preview says it. DotShare can't read the size
of a WebM file. YouTube blocks Shorts over 1 minute that contain copyrighted music.

## Thumbnail

Under **Thumbnail**, click **Choose image**, or **Make with AI**: describe the picture, add
text if you want some, and choose a model. DotShare uses your own Gemini, OpenAI or OpenRouter
key from AI settings, sends it the video's title and description, and crops the result to 16:9,
or 9:16 for a Short. With OpenRouter, one key opens image models from many companies, such as
Google, OpenAI, Black Forest Labs (Flux) and ByteDance (Seedream), and DotShare shows what each
image cost. OpenRouter passes your request on to the company that runs the model you choose.

Your provider charges your key for each image. Gemini's free tier doesn't include images, and
OpenRouter needs credit unless you choose a model marked `:free`, when it has one. You see
the thumbnail before you share. In the terminal and with an AI agent, give an image file.

YouTube accepts custom thumbnails only from channels with a
[verified phone number](https://www.youtube.com/verify). For Shorts, YouTube takes a
thumbnail only after the video is processed, so DotShare waits up to 3 minutes for that.
Without the playlist permission it can't see when YouTube is done; it then waits a minute
and asks you to check the thumbnail in YouTube Studio.

## Playlists

Playlists need Google's "Manage your YouTube account" permission, because Google has no
narrower one for them. DotShare uses it only to list your playlists, create one when you
ask, and add the video you upload.

- **VS Code:** in the YouTube composer, click **Allow playlists**, then choose one or
  **New playlist…**
- **Terminal:** `dotshare-agent accounts connect my-channel --platform youtube --playlists`,
  then `dotshare-agent accounts playlists my-channel` shows the IDs for `playlistId`. To
  give the permission back, disconnect and connect again without it.

The thumbnail and the playlist are set after the upload. If one fails, the video is still on
YouTube and DotShare tells you what is missing. Finish it in YouTube Studio; don't upload the
video again.

## Videos made with AI

Choose what AI did under **Was AI used in this post?** For AI-made images, video or
voice, DotShare turns on YouTube's own altered-content label. If AI only helped you write
the text, it adds "Written with AI assistance." to the description. YouTube
[doesn't ask for its label](https://support.google.com/youtube/answer/14328491) when AI only
helped with things like the script, title or thumbnail.

## Staying within YouTube's rules

- When you share, you confirm that the video follows
  [YouTube's Terms of Service](https://www.youtube.com/t/terms) and Community Guidelines, and
  that you have the rights to everything in it.
- DotShare uploads one video each time you share. An AI agent must show you the preview and
  get your approval for each upload.
- Google allows 100 uploads a day for each Google Cloud project, and YouTube has its own daily
  limit for each channel. When one is used up, DotShare says so and stops.
- Create one Google Cloud project, for your own channel. YouTube forbids
  [creating more to get a higher limit](https://developers.google.com/youtube/terms/developer-policies-guide),
  and can suspend the project or the Google account. Keep the client file to yourself.

## If something goes wrong

| What you see | What to do |
|---|---|
| Google says access is blocked, or the sign-in was "not allowed" | Add your own Google account under **Audience → Test users**, then connect again |
| The sign-in expired | Connect again. In "Testing" this happens every 7 days; **Audience → Publish app** stops it |
| "YouTube Data API isn't enabled" | Enable **YouTube Data API v3** in the same Google project and wait a few minutes |
| "This Google account has no YouTube channel yet" | Create a channel on youtube.com with that account |
| A daily upload limit is used up | Nothing was uploaded. Try again tomorrow |
| The thumbnail was refused | [Verify your phone number](https://www.youtube.com/verify), then add it in YouTube Studio |
| The video is up, but its thumbnail or playlist is missing | Finish it in YouTube Studio. Don't upload the video again |
| DotShare isn't sure whether the video was uploaded | Look in YouTube Studio → **Content** before you try again |

## Disconnect

Click **Disconnect** on the card, or run `dotshare-agent accounts remove my-channel`.
DotShare deletes the sign-in and tells Google to end it. You can also remove DotShare at
[myaccount.google.com/connections](https://myaccount.google.com/connections).
