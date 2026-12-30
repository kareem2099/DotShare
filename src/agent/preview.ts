import * as fs from 'fs';
import * as path from 'path';
import { AccountStore } from './accounts';
import { Platform, PostInput, postSchema } from './schema';
import { PLATFORM_CONFIGS } from '../platforms/platform-config';
import { assertInstanceSize, fetchInstanceLimits, InstanceLimits } from '../platforms/mastodon';
import { assertFile, assertMediaMix, mediaKind } from '../platforms/media';
import { AI_LINES, AiDisclosure, AiLabelMethod, disclose } from '../platforms/ai-disclosure';
import { assertThumbnail, describeYouTubeFormat, hasAngleBrackets, YOUTUBE_CERTIFY, youTubeFormat } from '../platforms/youtube';
import { AgentCloud, CLOUD_IMAGE_MAX, usd } from './cloud';
import { playlistsNotAllowed } from './playlists';

export interface PlannedPart { text: string; media: string[]; characters: number; }
export interface PlannedTarget { accountId: string; platform: Platform; posts: PlannedPart[]; characterLimit: number; maxMedia: number; firstComment?: string; aiDisclosure?: { type: AiDisclosure; as: AiLabelMethod }; thumbnail?: string; }
export interface Preview { valid: boolean; targets: PlannedTarget[]; errors: string[]; warnings: string[]; }

/** One resolver for planning, template rendering and the editable variants view. */
export function resolveAccountContent(input: PostInput, accountId: string): { text: string; media: string[]; posts?: PostInput['posts']; firstComment?: string; aiDisclosure?: AiDisclosure } {
    const override = Object.prototype.hasOwnProperty.call(input.overrides, accountId) ? input.overrides[accountId] : {};
    const ai = override.aiDisclosure ?? input.aiDisclosure;
    return {
        text: override.text ?? (override.posts ? '' : input.text),
        media: override.media ?? (override.posts ? [] : input.media),
        posts: override.posts ?? (override.text === undefined ? input.posts : undefined),
        ...((override.firstComment ?? input.firstComment) !== undefined && { firstComment: override.firstComment ?? input.firstComment }),
        ...(ai && ai !== 'none' && { aiDisclosure: ai }),
    };
}

// Conservative code-point counting for Bluesky; X uses documented weighted ranges.
// Emoji sequences can be over-counted, so preview never promises an oversized post.
export function characterCount(text: string, platform: Platform): number {
    if (platform === 'x' || platform === 'mastodon') {
        text = text.replace(/https?:\/\/[^\s]+/giu, 'x'.repeat(23));
    }
    // YouTube limits the description in bytes.
    if (platform === 'youtube') return Buffer.byteLength(text);
    if (platform !== 'x') return platform === 'bluesky' ? [...text].length : text.length;
    return [...text].reduce((count, char) => {
        const point = char.codePointAt(0)!;
        return count + (point <= 0x10ff || (point >= 0x2000 && point <= 0x200d) || (point >= 0x2010 && point <= 0x201f) || (point >= 0x2032 && point <= 0x2037) ? 1 : 2);
    }, 0);
}

export function splitThread(text: string, platform: Platform, limit: number): string[] {
    text = text.trim();
    if (characterCount(text, platform) <= limit) return [text];
    const budget = limit - 12;
    if (budget < 24) throw new Error('Platform character limit is too small for automatic threads.');
    // URLs stay atomic; split other text by Unicode code point, preserving newlines.
    const tokens = (text.match(/https?:\/\/[^\s]+|[^\s]+|\s+/gu) || []).flatMap(token => {
        if (characterCount(token, platform) <= budget || /^https?:\/\//i.test(token)) return [token];
        return [...token]; // Only force-split words longer than an entire post.
    });
    const parts: string[] = [];
    let current = '';
    for (const token of tokens) {
        if (characterCount(token, platform) > budget) throw new Error('A URL is too long for this platform.');
        if (characterCount(current + token, platform) > budget) {
            if (current.trim()) parts.push(current.trim());
            current = '';
        }
        if (!current && !token.trim()) continue;
        current += token;
    }
    if (current.trim()) parts.push(current.trim());
    if (parts.length > 100) throw new Error('Automatic threads are limited to 100 posts.');
    return parts.map((part, i) => `${part} (${i + 1}/${parts.length})`);
}

/** Image directories the agent may publish from. Unset means local images are disabled. */
function configuredMediaRoots(): string[] {
    return (process.env.DOTSHARE_MEDIA_ROOTS || '').split(path.delimiter).filter(root => root.trim());
}

export class PostPlanner {
    private readonly roots: string[] = [];
    private readonly rootsError?: string;
    constructor(private readonly accounts: AccountStore, mediaRoots = configuredMediaRoots()) {
        // A bad setting disables images instead of stopping the server, so text posts still work.
        try {
            this.roots = mediaRoots.map(root => {
                if (!path.isAbsolute(root)) throw new Error(`DOTSHARE_MEDIA_ROOTS entries must be absolute paths: ${root}`);
                return fs.realpathSync(root);
            });
        } catch (error) {
            this.rootsError = error instanceof Error ? error.message : 'DOTSHARE_MEDIA_ROOTS is invalid.';
        }
    }

    /** Absolute paths are used as given; relative ones are looked up inside each media root, in order. */
    private locate(ref: string): string {
        if (path.isAbsolute(ref)) return fs.realpathSync(ref);
        for (const root of this.roots) {
            const candidate = path.join(root, ref);
            if (fs.existsSync(candidate)) return fs.realpathSync(candidate);
        }
        throw new Error(`Image "${ref}" was not found in DOTSHARE_MEDIA_ROOTS.`);
    }

    /** A file inside the media roots, by its real path. */
    private localFile(ref: string): string {
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref)) throw new Error('Use a local image path for social posts; only Dev.to accepts image URLs.');
        if (this.rootsError) throw new Error(`${this.rootsError} Local images are disabled until it is fixed.`);
        if (!this.roots.length) throw new Error('Local images are disabled. Set DOTSHARE_MEDIA_ROOTS to the image directories the agent may publish from.');
        const file = this.locate(ref);
        if (!this.roots.some(root => { const rel = path.relative(root, file); return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel)); })) {
            throw new Error('Image is outside DOTSHARE_MEDIA_ROOTS.');
        }
        const info = fs.statSync(file);
        if (!info.isFile() || info.size < 1) throw new Error('Media must be a non-empty regular file.');
        return file;
    }

    private media(ref: string, platform: Platform): string {
        if (platform === 'devto') {
            const url = new URL(ref);
            if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Dev.to images must be public HTTPS URLs.');
            return url.href;
        }
        const file = this.localFile(ref);
        const kind = mediaKind(file);
        if (!kind) throw new Error('Unsupported file. Use PNG/JPEG images (WebP on Bluesky, Mastodon and Discord), GIFs, or MP4/MOV videos (WebM on Mastodon and Discord).');
        assertFile(platform, file, kind);
        return file;
    }

    async preview(value: unknown): Promise<Preview> {
        const input: PostInput = postSchema.parse(value);
        const result: Preview = { valid: true, targets: [], errors: [], warnings: [] };
        if (new Set(input.accountIds).size !== input.accountIds.length) result.errors.push('Account IDs must be unique.');
        if (Object.keys(input.overrides).some(id => !input.accountIds.includes(id))) result.errors.push('An override references an account outside accountIds.');
        let xThroughDotSuite = 0;
        for (const id of input.accountIds) {
            try {
                const account = this.accounts.get(id);
                const config = PLATFORM_CONFIGS[account.platform];
                const { text, media, posts: explicit, firstComment, aiDisclosure } = resolveAccountContent(input, id);
                if (firstComment !== undefined && account.platform !== 'linkedin') result.warnings.push(`${id}: firstComment is only posted on LinkedIn, so it is ignored for ${account.platform}.`);
                let limit = config.maxChars;
                let maxMedia = config.maxMediaCount;
                let instance: InstanceLimits | undefined;
                let thumbnail: string | undefined;
                if (account.platform === 'mastodon') {
                    const credentials = this.accounts.credentials(id);
                    const limits = instance = await fetchInstanceLimits(credentials.instance);
                    limit = limits.maxChars; maxMedia = Math.min(4, limits.maxMedia);
                }
                if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100000 || !Number.isSafeInteger(maxMedia) || maxMedia < 0) throw new Error('Invalid instance limits.');
                if (explicit && (text.trim() || media.length)) throw new Error('Use either text/media or explicit posts, not both.');
                if (explicit && !config.supportsThreads) throw new Error('This platform does not support threads.');
                if (account.platform === 'devto' && !input.article) throw new Error('Dev.to requires article.title and article metadata.');
                if (account.platform === 'youtube') {
                    if (!input.video) throw new Error('YouTube requires video.title and video metadata.');
                    if (media.length !== 1) throw new Error('A YouTube post needs exactly one video in media.');
                    if (hasAngleBrackets(text)) throw new Error('YouTube descriptions can\'t contain < or >.');
                    if (input.video.thumbnail) { thumbnail = this.localFile(input.video.thumbnail); assertThumbnail(thumbnail); }
                    if ((input.video.playlistId || input.video.newPlaylist) && this.accounts.credentials(id).playlists !== 'yes') throw new Error(playlistsNotAllowed(id));
                    if (input.video.playlistId && input.video.newPlaylist) throw new Error('Use video.playlistId or video.newPlaylist, not both.');
                    if (input.video.madeForKids === undefined) result.warnings.push(`${id}: video.madeForKids isn't set, so YouTube Studio will ask whether the video is made for kids.`);
                    result.warnings.push(`${id}: the video will be uploaded as ${input.video.privacy}: ${{ private: 'only you can watch it', unlisted: 'anyone with the link can watch it', public: 'everyone can watch it as soon as YouTube has processed it' }[input.video.privacy]}.`);
                }
                if (account.platform === 'telegram' && media.length) limit = 1024;
                // The account's saved footer goes at the end of the last post, once.
                const footer = input.addFooter === false || account.platform === 'devto' ? undefined : account.footer;
                const addFooter = footer !== undefined && ![text, ...(explicit || []).map(part => part.text)].some(value => value.includes(footer));
                const withFooter = (value: string): string => value.trim() ? `${value.trimEnd()}\n\n${footer}` : footer!;
                const disclosed = disclose(account.platform, aiDisclosure, explicit
                    ? explicit.map((part, i) => addFooter && i === explicit.length - 1 ? { ...part, text: withFooter(part.text) } : part)
                    : [{ text: addFooter ? withFooter(text) : text, media }]);
                const body = disclosed.parts[0].text;
                const parts = explicit ? disclosed.parts
                    : input.autoSplit && config.supportsThreads
                        ? splitThread(body, account.platform, limit).map((part, i) => ({ text: part, media: i === 0 ? media : [] }))
                        : [{ text: body, media }];
                if (addFooter) result.warnings.push(`${id}: the account's saved footer was added${parts.length > 1 ? ' to the last post' : ''}. Use addFooter: false to leave it out.`);
                if (aiDisclosure) {
                    result.warnings.push(`${id}: ${disclosed.method === 'label' ? `the post will carry ${config.name}'s own AI label`
                        : disclosed.method === 'text' ? `"${AI_LINES[aiDisclosure]}" is in the post's text, because ${config.name} has no AI label for this`
                            : 'aiDisclosure "media" is left out, because this post has no media'}.`);
                }
                const posts = parts.map(part => {
                    if (!part.text.trim() && !part.media.length) throw new Error('An empty post cannot be published.');
                    if (part.media.length > maxMedia) throw new Error(`At most ${maxMedia} media file${maxMedia === 1 ? '' : 's'} per post.`);
                    const characters = characterCount(part.text, account.platform);
                    if (characters > limit) throw new Error(account.platform === 'youtube' ? `The description has ${characters} bytes; YouTube's limit is ${limit}. English letters take one, Arabic letters two and emoji four or more.`
                        : `Post has ${characters} characters; limit is ${limit}. Enable autoSplit for supported platforms.`);
                    if (account.platform === 'bluesky' && !part.text.trim()) throw new Error('Bluesky posts require text.');
                    const media = part.media.map(ref => this.media(ref, account.platform));
                    assertMediaMix(account.platform, media);
                    if (instance) for (const file of media) assertInstanceSize(file, instance);
                    return { text: part.text, media, characters };
                });
                if (account.platform === 'x' && this.accounts.xViaDotSuite(id)) {
                    if (++xThroughDotSuite > 1) throw new Error('Only one X account can post through DotSuite in a request.');
                    if (posts.some(post => post.media.some(file => mediaKind(file) === 'video'))) throw new Error('X posts through DotSuite support images and GIFs, not videos yet.');
                    if (posts.some(post => post.media.some(file => fs.statSync(file).size > CLOUD_IMAGE_MAX))) throw new Error('Images and GIFs on X through DotSuite must be at most 5 MB.');
                    const estimate = await new AgentCloud(this.accounts).xEstimate(posts.map(post => ({ text: post.text, media_urls: post.media.map(() => 'https://dotsuite.dev/estimate.png') })));
                    const left = estimate.usage.remaining_micros;
                    if (!estimate.affordable) throw new Error(`This can cost up to ${usd(estimate.estimated_micros)} on X but only ${usd(left)} of this month's X budget is left.`);
                    const links = estimate.posts.filter(post => post.kind === 'post_url').length;
                    result.warnings.push(`${id}: up to ${usd(estimate.estimated_micros)} of your X budget will be held for ${posts.length} post(s)${links ? `, ${links} with a link` : ''}. You pay what X actually deducts and the rest is released; at least ${usd(left - estimate.estimated_micros)} of this month's X budget will be left.`);
                }
                if (account.platform === 'youtube') {
                    const format = youTubeFormat(posts[0].media[0]);
                    result.warnings.push(`${id}: ${describeYouTubeFormat(format)}${format.kind === 'short' && thumbnail ? ' Its thumbnail is sent after YouTube has processed the video, which can take a few minutes.' : ''}`);
                    result.warnings.push(`${id}: ${YOUTUBE_CERTIFY}`);
                }
                result.targets.push({ accountId: id, platform: account.platform, posts, characterLimit: limit, maxMedia,
                    ...(firstComment !== undefined && account.platform === 'linkedin' && { firstComment }),
                    ...(thumbnail && { thumbnail }),
                    ...(aiDisclosure && disclosed.method && { aiDisclosure: { type: aiDisclosure, as: disclosed.method } }) });
            } catch (error) {
                result.errors.push(`${id}: ${error instanceof Error ? error.message : 'Preview failed.'}`);
            }
        }
        result.valid = result.errors.length === 0;
        result.warnings.push('X and Bluesky character counts are conservative for combined emoji. Preview never publishes or uploads media.');
        return result;
    }
}
