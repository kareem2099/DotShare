import { z } from 'zod';
import { AI_DISCLOSURES } from '../platforms/ai-disclosure';
import { hasAngleBrackets, YOUTUBE_PLAYLIST_TITLE_MAX, YOUTUBE_PRIVACY, YOUTUBE_TAGS_MAX, YOUTUBE_TITLE_MAX, youTubeTagsLength } from '../platforms/youtube';

export const platformSchema = z.enum(['linkedin', 'telegram', 'x', 'discord', 'bluesky', 'mastodon', 'devto', 'youtube']);
export type Platform = z.infer<typeof platformSchema>;
export const accountIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
export const requestIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/)
    .describe('Stable unique ID for this user-authorized action. Reuse it on retries; never change it to bypass an uncertain result.');
const mediaArraySchema = z.array(z.string().min(1).max(4096)).max(10);
const mediaSchema = mediaArraySchema.default([]);
const partSchema = z.object({ text: z.string().max(100000), media: mediaSchema }).strict();
/** LinkedIn's comment length limit. */
export const FIRST_COMMENT_MAX = 1250;
const firstCommentSchema = z.string().trim().min(1).max(FIRST_COMMENT_MAX)
    .describe('LinkedIn only: posted as the first comment right after the post, e.g. the article link. Ignored on other platforms.');
export const aiDisclosureSchema = z.enum(AI_DISCLOSURES)
    .describe('What AI did in this post, when the user says so: assisted (helped write it), media (it has AI-made images, video or voice) or generated (AI made it). X, YouTube and Dev.to get their own AI label where it fits; other platforms get a short line at the end of the post. Omit when the user has not said.');
export const overrideSchema = z.object({
    text: z.string().max(100000).optional(),
    media: mediaArraySchema.optional(),
    posts: z.array(partSchema).min(1).max(100).optional(),
    firstComment: firstCommentSchema.optional(),
    aiDisclosure: z.enum([...AI_DISCLOSURES, 'none']).optional().describe('AI disclosure for this account only; none leaves it out here.'),
}).strict();
/** YouTube's fields. The post's text is the description and its one media file is the video. */
export const videoSchema = z.object({
    title: z.string().trim().min(1).max(YOUTUBE_TITLE_MAX).refine(text => !hasAngleBrackets(text), 'YouTube titles can\'t contain < or >.'),
    tags: z.array(z.string().trim().min(1).max(100)).max(100).refine(tags => youTubeTagsLength(tags) <= YOUTUBE_TAGS_MAX, `YouTube tags can have ${YOUTUBE_TAGS_MAX} characters in total.`).default([]),
    privacy: z.enum(YOUTUBE_PRIVACY).default('private'),
    madeForKids: z.boolean().optional().describe('Whether the video is made for kids. Ask the user; never guess.'),
    categoryId: z.string().regex(/^[0-9]{1,3}$/).optional().describe('YouTube category, e.g. 28 for Science & Technology.'),
    notifySubscribers: z.boolean().default(true),
    thumbnail: z.string().min(1).max(4096).optional().describe('Local JPEG or PNG for the thumbnail, best at 16:9 and at least 1280x720, or 9:16 for a Short. Same allowed directories as media.'),
    playlistId: z.string().regex(/^[A-Za-z0-9_-]{2,64}$/).optional().describe('Add the video to this playlist; IDs come from list_youtube_playlists.'),
    newPlaylist: z.string().trim().min(1).max(YOUTUBE_PLAYLIST_TITLE_MAX).refine(text => !hasAngleBrackets(text), 'Playlist titles can\'t contain < or >.').optional().describe('Create a playlist with this title and the video\'s privacy, and add the video to it. Use instead of playlistId.'),
}).strict().describe('Required for YouTube accounts. The post text becomes the description and its media is the one video.');
export const postSchema = z.object({
    accountIds: z.array(accountIdSchema).min(1).max(20),
    text: z.string().max(100000).default(''),
    media: mediaSchema,
    posts: z.array(partSchema).min(1).max(100).optional().describe('Explicit thread parts. Supported by X, Bluesky and Mastodon.'),
    autoSplit: z.boolean().default(false).describe('Split long text into numbered threads on supported platforms. Preview shows exact parts.'),
    overrides: z.record(accountIdSchema, overrideSchema).default({}).describe('Optional content override per account ID.'),
    firstComment: firstCommentSchema.optional(),
    addFooter: z.boolean().optional().describe("Set false to leave out the accounts' saved footers (shown by list_accounts) for this post."),
    article: z.object({
        title: z.string().min(1).max(128),
        tags: z.array(z.string().regex(/^[a-z0-9]{1,30}$/)).max(4).default([]),
        published: z.boolean().default(true),
        canonicalUrl: z.url({ protocol: /^https$/ }).optional(),
        coverImage: z.url({ protocol: /^https$/ }).optional(),
        description: z.string().max(500).optional(),
        series: z.string().max(100).optional(),
    }).strict().optional(),
    aiDisclosure: aiDisclosureSchema.optional(),
    video: videoSchema.optional(),
}).strict();
export const publishSchema = postSchema.extend({ requestId: requestIdSchema });
export const scheduleSchema = z.object({
    requestId: requestIdSchema,
    platforms: z.array(platformSchema.exclude(['discord', 'devto', 'youtube'])).min(1).max(5),
    text: z.string().min(1).max(100000),
    mediaUrls: z.array(z.url({ protocol: /^https$/ })).max(4).default([]),
    scheduledAt: z.iso.datetime({ offset: true }).describe('Future ISO 8601 timestamp with an explicit timezone or Z.'),
}).strict();
/** Text added to the end of every post from an account, e.g. hashtags or a signature line. */
export const FOOTER_MAX = 500;
export const footerSchema = z.string().trim().min(1).max(FOOTER_MAX);
export const accountInputSchema = z.object({
    id: accountIdSchema,
    name: z.string().min(1).max(100),
    platform: platformSchema,
    footer: footerSchema.optional(),
    credentials: z.record(z.string(), z.string().min(1)),
}).strict();
export type PostInput = z.infer<typeof postSchema>;
export type PublishInput = z.infer<typeof publishSchema>;
export type ScheduleInput = z.infer<typeof scheduleSchema>;
export type AccountInput = z.infer<typeof accountInputSchema>;
export const CREDENTIAL_FIELDS: Record<Platform, readonly string[]> = {
    telegram: ['botToken', 'chatId'], linkedin: ['accessToken'], x: ['accessToken'],
    discord: ['webhookUrl'], bluesky: ['identifier', 'password'],
    mastodon: ['instance', 'accessToken'], devto: ['apiKey'],
    youtube: ['refreshToken', 'clientId'],
};
/**
 * Saved by `accounts connect` (browser sign-in). `connectionId` identifies one
 * sign-in, so refreshing an X token doesn't invalidate a saved preview, while
 * connecting a different login does. `expiresAt` is Unix seconds.
 */
export const OPTIONAL_CREDENTIAL_FIELDS: Partial<Record<Platform, readonly string[]>> = {
    linkedin: ['expiresAt', 'connectionId'],
    x: ['refreshToken', 'expiresAt', 'connectionId'],
    // `playlists: 'yes'` when the user also allowed playlists.
    youtube: ['clientSecret', 'accessToken', 'expiresAt', 'connectionId', 'playlists'],
};
/** Fields that change on every refresh and are left out of account fingerprints. */
export const ROTATING_CREDENTIAL_FIELDS: readonly string[] = ['accessToken', 'refreshToken', 'expiresAt'];
