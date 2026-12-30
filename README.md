<div align="center">

<img src="https://raw.githubusercontent.com/kareem2099/DotShare/master/assets/icons/logo.png" alt="DotShare logo" width="96" height="96">

# DotShare

**Let AI agents draft and publish posts to X, LinkedIn, Bluesky, Mastodon, Telegram, Discord, Dev.to and YouTube, only after you approve the exact preview.**

MCP server · CLI · VS Code extension · free and open source

[![CI](https://github.com/kareem2099/DotShare/actions/workflows/ci.yml/badge.svg)](https://github.com/kareem2099/DotShare/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dotshare-cli?label=dotshare-cli&logo=npm&color=cb3837)](https://www.npmjs.com/package/dotshare-cli)
[![VS Marketplace](https://img.shields.io/badge/VS%20Marketplace-Install-007ACC)](https://marketplace.visualstudio.com/items?itemName=freerave.dotshare)
[![Open VSX](https://img.shields.io/open-vsx/v/freerave/dotshare?label=Open%20VSX&color=a60ee5)](https://open-vsx.org/extension/freerave/dotshare)
[![MCP Registry](https://img.shields.io/badge/MCP%20Registry-io.github.kareem2099%2Fdotshare-6ea8ff)](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.kareem2099/dotshare)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://github.com/kareem2099/DotShare/blob/master/LICENSE)
[![DotShare MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/kareem2099/DotShare/badges/score.svg)](https://glama.ai/mcp/servers/kareem2099/DotShare)

[Get started](#get-started) · [How it works](#how-it-works) · [Agent guide](docs/AGENT_INTEGRATION.md) · [Changelog](CHANGELOG.md) · [Website](https://dotsuite.dev/en/product/dotshare)

</div>

---

## Why DotShare

- **Your agent writes, you decide.** An agent saves a draft and asks for a preview: the exact text per account, thread parts, character counts, images and any X cost. Publishing needs that preview's ID, and any edit invalidates it.
- **Safe to retry.** Every publish has a request ID and a journal on disk. A failure that provably sent nothing can be retried and a thread continues where it stopped; anything that may have reached the platform is never resent.
- **Your keys stay yours.** Credentials live in your OS keyring and never pass through tool arguments.
- **Native on every platform.** Threads on X, Bluesky and Mastodon, LinkedIn's link in the first comment, Dev.to articles, per-account variants and a saved footer per account.
- **One engine, three ways in.** The same drafts, previews and receipts from an AI agent over MCP, from the terminal, or from VS Code.

> Part of **[DotSuite](https://dotsuite.dev)**, a family of developer tools. DotSuite also schedules posts and publishes X posts with a monthly X budget.

## How it works

```
 agent / CLI / VS Code
        │  create_draft
        ▼
   Draft ──preview_draft──▶ Preview ──you approve──▶ publish_draft ──▶ X · LinkedIn · Bluesky · Mastodon
                              │                            │              Telegram · Discord · Dev.to · YouTube
                              │ exact text, limits,        │
                              │ images, X cost             ▼
                              └── any edit = new preview   receipts + journal (retry-safe)
```

**Latest release:** 3.9.1, *Any Model*: DotShare AI works with models that think before they write, writes threads for Bluesky and Mastodon, and sign-in is safer. 3.9.0 brought YouTube uploads, AI thumbnails and OpenRouter. [What's new](WHATS_NEW.md) · [Release](https://github.com/kareem2099/DotShare/releases/latest)

---

## Get started

### Quick start for AI agents

Works with Claude Code, Codex, Cursor, Antigravity and any MCP client. Use Node.js 22.12+ and an unlocked OS credential store.

```sh
npm install -g dotshare-cli
dotshare-agent setup --client claude     # or codex, cursor, antigravity, generic. Also installs the agent skill
dotshare-agent accounts connect work-linkedin --platform linkedin   # LinkedIn and X: sign in in the browser
dotshare-agent accounts add personal-mastodon --platform mastodon   # other platforms: hidden prompts
dotshare-agent doctor --check-accounts
```

Setup connects the MCP server and installs the DotShare [agent skill](docs/AGENT_SKILL.md), which teaches your agent native posts for each platform and the draft → preview → approval workflow. `--skills-dir <dir>` puts the skill wherever another agent reads skills. Restart your MCP client, then try:

> Use DotShare to save a draft titled "My first DotShare post" for `personal-mastodon` with the text "Hello from DotShare!" and prepare a preview for me to review.

Prefer not to install globally? `npx -y dotshare-cli` starts the MCP server directly. DotShare is in the [official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.kareem2099/dotshare) as `io.github.kareem2099/dotshare`.

### 📦 In VS Code

Open Extensions (`Ctrl+Shift+X` / `Cmd+Shift+X`), search **DotShare** and click **Install**, or run `code --install-extension freerave.dotshare`. Also on [Open VSX](https://open-vsx.org/extension/freerave/dotshare) for VSCodium, Cursor and Windsurf. Requires VS Code **1.90** or later.

1. Click the **DotShare** icon in the Activity Bar.
2. On a platform card, add your credentials (see the [setup guides](#-platform-setup-guides)).
3. Click **✨ Create Post**, write or generate your post, and press **Share** (or `Ctrl+Enter`).

Run **DotShare: Open Publishing Library** to work with the same drafts and templates your agent uses.

### ⌨️ From the terminal

The `dotshare` CLI runs the same flow: `dotshare drafts create`, `dotshare drafts preview`, then `dotshare drafts publish` with the preview ID. The **DotShare CLI** section below and the [agent guide](docs/AGENT_INTEGRATION.md) list every command.

### Drafts, templates and the Publishing Library

Saved drafts have explicit **Draft → Preview → Published** states, with separate
in-progress/uncertain results and publication URLs. Editing invalidates the preview;
`publish_draft` sends the saved revision and verified local image bytes. Use
`create_draft`, `update_draft`, `preview_draft` and `publish_draft` from your agent,
or the CLI's `drafts` commands.

Reusable local **templates** support literal `{{variables}}`, required/default values,
HTTPS URL fields and platform/account variants. Start with five built-in recipes,
save your own, then create an independent draft. Inspect each account's version with
`get_draft_variants` and edit it with `set_draft_variant`; every edit requires a fresh
publication preview. Rendering and draft creation never publish or call an AI provider.
The same workflow is available through `templates` and `drafts` CLI commands.

In VS Code, run **DotShare: Open Publishing Library** (or use the sidebar button)
to work with those **same MCP drafts and templates** visually. Edit shared content
and account versions, fill/customize templates, prepare a saved preview and publish
it with per-account receipts. External edits refresh automatically; unsaved changes
are preserved and stale saves are rejected. The library connects to your configured
local MCP installation, without copying platform credentials. Earlier platform
composer drafts remain in their existing screen; no automatic migration occurs.

→ [Publishing Library guide](docs/PUBLISHING_LIBRARY.md)

→ [Agent setup, configuration, examples and supported limits](docs/AGENT_INTEGRATION.md)

Upgrading an existing library? Stop active publications, run `dotshare-agent security protect`, and restart all DotShare MCP clients and VS Code windows. Linux requires an unlocked Secret Service session. See the [upgrade and recovery guide](SECURITY.md#upgrading-an-existing-library).

---

## ✨ Features

### 🤖 AI release copilot
- Generate posts and full articles with **Google Gemini, OpenAI, Anthropic Claude, DeepSeek, xAI Grok or OpenRouter**, using your own API key. Models are discovered live from each provider.
- DotShare reads your **CHANGELOG, README, package manifest, Git commits and diffs** so posts describe what actually changed.
- Five writing tones: Professional, Build in Public, Technical Deep-Dive, Quick TL;DR, and Full Markdown Article.
- Writes in **English or Arabic**. Run **DotShare: Inspect AI Release Context** to see exactly what the AI receives.
- Known secret patterns (API keys, tokens, private keys) are redacted from code excerpts before they reach an AI provider.

### 🧵 Thread composer
- Build threads for **X, Bluesky and Mastodon**, with a character counter per post and up to **4 images or one video per post**.
- Long single posts are split into numbered threads automatically.
- **X Premium** mode for posts up to 25,000 characters.

### 📰 Dev.to publishing
- Generate technical articles with YAML frontmatter, or load the Markdown file open in your editor.
- Live sanitized preview with word count and reading time; publish as draft or public, with series support.

### 📸 CodeSnap
- Turn selected code into a polished image with 9+ themes (Dracula, Nord, Tokyo Night, GitHub, Catppuccin and more).
- Send the snapshot straight to the composer, or save it as PNG.

### 💻 GitHub Gists
- Create a public or secret Gist from a selection or a whole file, then share it in one click.

### 📊 Productivity
- **Drafts** for social posts, articles and Gists.
- **Analytics** for share counts and success rates per platform.
- **AI disclosure**: say whether AI helped with a post. X, YouTube and Dev.to show their own AI label, and other platforms get a short line at the end.
- **Smart hashtags** from your project, commits and tech stack (skipped where they don't help, such as Discord).
- **Saved API sets** to switch between accounts.
- Interface available in **English, Arabic and Russian**.

---

## 🌐 Supported Platforms

| Platform | Posts | Threads | Images | Video | Cloud scheduling | Sign-in |
|---|:---:|:---:|:---:|:---:|:---:|---|
| 🔗 **LinkedIn** | ✅ | — | 1 | ✅ | ✅ | OAuth or access token |
| 𝕏 **X (Twitter)** | ✅ | ✅ | 4 | With your own X token | ✅ | OAuth |
| 🦋 **Bluesky** | ✅ | ✅ | 4 | ✅ | ✅ | Handle + app password |
| 🐘 **Mastodon** | ✅ | ✅ | 4 | ✅ | ✅ | Instance URL + access token |
| 📱 **Telegram** | ✅ | — | 10 | ✅ | ✅ | Bot token + chat ID |
| 💬 **Discord** | ✅ | — | 10 | ✅ | — | Webhook URL |
| 👨‍💻 **Dev.to** | Articles | — | Cover image URL | — | — | API key |
| ▶️ **YouTube** | Videos | — | — | ✅ | — | Google sign-in ([guide](https://github.com/kareem2099/DotShare/blob/master/docs/YOUTUBE.md)) |
| ⚡ **GitHub Gist** | Snippets | — | — | — | — | GitHub sign-in |

---

## 💎 Free vs DotSuite Plans

Everything that runs inside VS Code with your own accounts and AI keys is **free and open source**. Paid plans add cloud services hosted by DotSuite.

| | **Free** | **Pro** | **Max** |
|---|:---:|:---:|:---:|
| Direct publishing to every platform | ✅ | ✅ | ✅ |
| AI generation with your own key | ✅ | ✅ | ✅ |
| Threads, drafts, Gists, analytics | ✅ | ✅ | ✅ |
| Cloud-scheduled posts per month | 100 | Unlimited | Unlimited |
| Scheduled posts with images per month | 10 | Unlimited | Unlimited |
| Scheduler precision | Hourly | Every 5 minutes | Exact time |
| CodeSnap without watermark, custom branding, 3× and JPG/WEBP export | — | ✅ | ✅ |
| Price | **$0** | **$15 / month** | **$30 / month** |

See current plans on the [DotShare page on DotSuite](https://dotsuite.dev/en/product/dotshare).

---

## 🔑 Platform Setup Guides

<details>
<summary><b>🐘 Mastodon</b></summary>

1. On your Mastodon server, open **Preferences → Development → New application** (for example `https://mastodon.social/settings/applications/new`).
2. Enter any name, keep the redirect URI as `urn:ietf:wg:oauth:2.0:oob`, and enable only **`write:statuses`**, **`write:media`** and **`profile`** (`profile` lets `dotshare-agent doctor` verify the account).
3. Save, open the application, and copy **Your access token**.
4. In DotShare's Mastodon card, enter your instance URL (such as `https://mastodon.social`) and the token.

Any instance works. The URL must use HTTPS, and the token is only ever sent to that server.
</details>

<details>
<summary><b>🦋 Bluesky</b></summary>

1. Go to [Bluesky → Settings → App passwords](https://bsky.app/settings/app-passwords) and create an app password (never use your main password).
2. Enter your handle (such as `yourname.bsky.social`) and the app password in DotShare.
</details>

<details>
<summary><b>𝕏 X (Twitter)</b></summary>

Click **Connect** on the X card and authorize DotShare in your browser. Tokens refresh automatically.
</details>

<details>
<summary><b>🔗 LinkedIn</b></summary>

Click **Connect** on the LinkedIn card to sign in with OAuth. You can also paste an access token with the `w_member_social` scope from [LinkedIn Developers](https://www.linkedin.com/developers/) under the advanced options.
</details>

<details>
<summary><b>📱 Telegram</b></summary>

1. Message [@BotFather](https://t.me/botfather), create a bot with `/newbot`, and copy its token.
2. Add the bot to your channel or group, then get the chat ID (for example with [@FreeID](https://github.com/kareem2099/FreeID)).
3. Enter both in DotShare.
</details>

<details>
<summary><b>💬 Discord</b></summary>

In your server, open **Channel settings → Integrations → Webhooks**, create a webhook, and paste its URL into DotShare.
</details>

<details>
<summary><b>👨‍💻 Dev.to</b></summary>

Generate a key under [Dev.to Settings → Extensions](https://dev.to/settings/extensions) and paste it into DotShare. Dev.to's API doesn't accept image uploads, so use publicly hosted image URLs in your article and cover image.
</details>

<details>
<summary><b>▶️ YouTube</b></summary>

Click **Connect with Google** on the YouTube card and choose your channel. DotShare asks only for permission to upload videos, and separately for playlists if you turn them on. Choose a thumbnail, or make one with your own Gemini, OpenAI or OpenRouter key. Google hasn't verified DotShare's own Google client yet, so for now you create a free one once, with the [step-by-step guide](https://github.com/kareem2099/DotShare/blob/master/docs/YOUTUBE.md#create-your-own-google-client).

Videos are **private** unless you choose Unlisted or Public.
</details>

---

## ⌨️ DotShare CLI

Use named local accounts from your terminal or CI. Requires Node.js 22.12+ and
an unlocked OS credential store. Install the CLI with `npm install -g dotshare-cli`.
With an account already connected, save and preview a draft from the terminal:

```bash
printf '%s\n' '{"title":"My first draft","content":{"accountIds":["personal-mastodon"],"text":"Hello from DotShare!"}}' | dotshare-agent drafts create --input -
dotshare-agent drafts preview DRAFT_ID --revision 1
```

Replace `DRAFT_ID` with the ID from the create response. After reviewing the output,
see the [CLI draft commands](docs/AGENT_INTEGRATION.md) for publishing the saved revision.

Credentials stay in the required OS keyring. Shared drafts, custom templates and
journals are encrypted with a separate OS-keyring master key. The old `dotshare
"message"` relay and legacy login are disabled; use the direct named-account tools.
[Input formats and examples](docs/AGENT_INTEGRATION.md).

---

## 🔐 Security & Privacy

- **Your keys stay in VS Code SecretStorage.** Webviews only receive whether a key is saved, never its value, and saved keys show as **🔒 Key Saved & Active**.
- **Direct publishing** sends each credential only to its own platform. AI prompts go only to the provider you choose.
- **Cloud scheduling is opt-in.** Before any credential is synced to DotSuite, DotShare asks for explicit consent (Mastodon has its own prompt). Sync requires HTTPS and a signed-in DotSuite account.
- **Logs are redacted**: credential values and OAuth callback queries are excluded, and known secret formats are masked.
- **DotShare: Clear All Credentials** (Command Palette) removes local platform, AI, GitHub and DotSuite secrets and cloud consent. It doesn't revoke tokens at each platform. To delete copies already synced to DotSuite, email support@dotsuite.dev.

Server-side handling is implemented in the separately maintained DotSuite backend; local SecretStorage does not protect copies held there. Full details: **[DotShare Privacy Policy](https://dotsuite.dev/en/dotshare/privacy)**.

---

## ❓ FAQ

**Is DotShare free?**
Yes. The extension is open source under Apache 2.0, and direct publishing with your own accounts and AI keys is free. Only DotSuite cloud services, such as higher scheduling limits, are paid.

**Do I need my own server to post to Mastodon?**
No. You only need an account on any Mastodon instance and an access token. DotShare talks to your instance directly.

**Which AI models can I use?**
Any text model your key can access from Google Gemini, OpenAI, Anthropic Claude, DeepSeek, xAI Grok or OpenRouter, where one key opens models from many companies. DotShare lists them live from each provider.

**Can I schedule posts for later?**
Yes, with a free DotSuite account. Scheduled posts run on DotSuite servers, so your computer doesn't need to stay on.

**Does DotShare work in VSCodium, Cursor or Windsurf?**
Yes, install it from [Open VSX](https://open-vsx.org/extension/freerave/dotshare).

**Where are my API keys stored?**
In VS Code's encrypted SecretStorage on your machine. See [Security & Privacy](#-security--privacy).

---

## 🤝 Contributing

Bug reports, platform ideas and pull requests are welcome. Read the [contributing guide](https://github.com/kareem2099/DotShare/blob/master/CONTRIBUTING.md) to get started, and see the [roadmap](https://github.com/kareem2099/DotShare/blob/master/ROADMAP.md) for what's planned.

## 💝 Support the Project

If DotShare saves you time, you can help keep it alive:

<div align="center">

<a href="https://www.buymeacoffee.com/freerave"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black" alt="Buy Me a Coffee"></a>
<a href="https://github.com/sponsors/kareem2099"><img src="https://img.shields.io/badge/Sponsor%20on-GitHub-ea4aaa?style=for-the-badge&logo=github-sponsors" alt="Sponsor on GitHub"></a>
<a href="https://paypal.me/freerave1"><img src="https://img.shields.io/badge/Donate-PayPal-00457C?style=for-the-badge&logo=paypal" alt="Donate via PayPal"></a>

</div>

Or ⭐ [star the repository](https://github.com/kareem2099/DotShare), share DotShare with your network, and [report issues](https://github.com/kareem2099/DotShare/issues).

## 📄 License

DotShare is licensed under the [Apache License 2.0](https://github.com/kareem2099/DotShare/blob/master/LICENSE).

<div align="center">

**Made with ❤️ by [FreeRave](https://dotsuite.dev) for developers who build in public.**

</div>
