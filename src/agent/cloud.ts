import axios, { AxiosInstance } from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import * as os from 'os';
import { AccountStore } from './accounts';
import { DOTSUITE_CORE_API_URL } from '../constants';
import { fingerprints, OperationJournal, Operation } from './journal';
import { characterCount } from './preview';
import { PLATFORM_CONFIGS } from '../platforms/platform-config';
import { scheduleSchema, requestIdSchema, Platform } from './schema';
import { safeError } from './publisher';
import { normalizeBlueskyIdentifier } from '../platforms/bluesky';
import { assertNoKnownSecrets, redactSensitiveText } from '../security/redaction';
import { failure } from '../platforms/delivery';

/** One DotSuite connection as status views show it. Never contains a secret. */
export interface CloudConnection {
    platform: string;
    kind?: 'oauth' | 'credential';
    account?: string | null;
    source?: string | null;
    verified_at?: string | null;
    updated_at?: string;
    last_result?: 'published' | 'failed' | null;
    last_error?: string | null;
    last_result_at?: string | null;
}

export interface CloudSyncResult { platform: Platform; account: { id: string; name: string }; verified_at: string; changed: boolean }

/** Platforms whose local credential can be synced to DotSuite. X and LinkedIn sign in with Connect. */
export const SYNCABLE: readonly Platform[] = ['bluesky', 'mastodon', 'telegram', 'devto', 'linkedin'];

/** The value DotSuite stores for a platform, in the same form the extension sends. */
export function cloudCredential(platform: Platform, credentials: Record<string, string>): string {
    const need = (...keys: string[]): string[] => keys.map(key => {
        const value = credentials[key];
        if (typeof value !== 'string' || !value.trim()) throw new Error(`The local ${platform} account has no ${key}.`);
        return value.trim();
    });
    switch (platform) {
        case 'bluesky': {
            const [identifier, password] = need('identifier', 'password');
            return `${normalizeBlueskyIdentifier(identifier)}::${password}`;
        }
        case 'mastodon': return need('instance', 'accessToken').join('::');
        case 'telegram': return need('botToken', 'chatId').join('::');
        case 'devto': return need('apiKey')[0];
        case 'linkedin': return need('accessToken')[0];
        case 'x': throw new Error('X connects to DotSuite with Connect on dotsuite.dev, not with a synced key.');
        default: throw new Error(`DotSuite doesn't schedule to ${platform}.`);
    }
}

/** A readable reason from a DotSuite error, without request details or secrets. */
function cloudError(error: unknown): Error {
    if (!axios.isAxiosError(error) || !error.response) return failure(safeError(error), error);
    const { status, data } = error.response as { status: number; data?: { error?: { message?: unknown } | string } };
    const said = typeof data?.error === 'string' ? data.error : typeof data?.error?.message === 'string' ? data.error.message : '';
    const reason = said ? redactSensitiveText(said).slice(0, 300) : `DotSuite answered ${status}`;
    if (status === 409) return new Error(`${reason} Run the command again with --replace-account to switch.`);
    // DotSuite's reason already names the platform, e.g. "Bluesky refused the credential (401 …)".
    if (status === 422) return new Error(`${reason.replace(/\.$/, '')}. Nothing was changed on DotSuite.`);
    if (status === 502) return new Error(`${reason}`);
    if (status === 429) return new Error('Too many credential checks. Wait a few minutes and try again. Nothing was changed.');
    if (status === 401) return new Error('DotSuite sign-in expired. Run dotshare-agent cloud login again.');
    return new Error(reason);
}

/** DotSuite answers with `post_id`; older responses used `id` or `post.id`. */
function scheduledId(data: unknown): string | undefined {
    const value = data as { post_id?: unknown; id?: unknown; post?: { id?: unknown } } | undefined;
    const id = value?.post_id ?? value?.id ?? value?.post?.id;
    return typeof id === 'string' || typeof id === 'number' ? String(id) : undefined;
}

const CLOUD_IMAGE_MAX = 5 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

export interface XUsage { month: string; budget_micros: number; spent_micros: number; reserved_micros: number; remaining_micros: number; posts_today: number; daily_post_limit: number; prices: { post_micros: number; post_with_link_micros: number; media_micros: number } }
export interface XPublishResponse { status: 'published' | 'needs_review' | 'failed'; charged_micros: number; posts: { status: string; x_post_id?: string; url?: string; error?: string; charged_micros: number }[]; usage: XUsage }
export const usd = (micros: number): string => `$${(micros / 1_000_000).toFixed(micros % 10_000 === 0 ? 2 : 3)}`;

/** One cloud post for one platform, taken from a saved preview. */
export interface CloudDraftPost { platform: Platform; accountIds: string[]; text: string; media: string[]; }

export class AgentCloud {
    private readonly http: AxiosInstance;
    private readonly journal: OperationJournal;
    constructor(private readonly accounts: AccountStore, baseURL = process.env.DOTSUITE_API_URL || DOTSUITE_CORE_API_URL) {
        const url = new URL(baseURL);
        if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('DotSuite API URL must use HTTPS without credentials or query parameters.');
        this.http = axios.create({ baseURL: url.href.replace(/\/$/, ''), timeout: 30000, maxRedirects: 0 });
        this.journal = new OperationJournal(accounts.home, accounts.files);
    }
    private auth() {
        return { headers: { Authorization: `Bearer ${this.accounts.cloudToken()}`, 'X-Machine-Id': createHash('sha256').update(`${os.hostname()}:${os.userInfo().username}`).digest('hex') } };
    }
    async connections(): Promise<string[]> {
        const response = await this.http.get('/v1/oauth/connections', this.auth());
        if (!Array.isArray(response.data?.connected_platforms)) throw new Error('DotSuite returned an invalid connections response.');
        return response.data.connected_platforms;
    }
    /** Each connection's account, source, last check and last result. */
    async connectionStatus(): Promise<CloudConnection[]> {
        const response = await this.http.get('/v1/oauth/connections', this.auth());
        const text = (value: unknown): string | null => typeof value === 'string' ? redactSensitiveText(value).slice(0, 300) : null;
        if (Array.isArray(response.data?.connections)) {
            return (response.data.connections as Record<string, unknown>[]).map(c => ({
                platform: String(c.platform), kind: c.kind === 'oauth' ? 'oauth' : 'credential',
                account: text(c.account), source: text(c.source), verified_at: text(c.verified_at), updated_at: text(c.updated_at) ?? undefined,
                last_result: c.last_result === 'published' || c.last_result === 'failed' ? c.last_result : null,
                last_error: text(c.last_error), last_result_at: text(c.last_result_at),
            }));
        }
        // An older DotSuite only lists platform names.
        if (Array.isArray(response.data?.connected_platforms)) return (response.data.connected_platforms as string[]).map(platform => ({ platform }));
        throw new Error('DotSuite returned an invalid connections response.');
    }
    /**
     * Sends a local account's credential to DotSuite for cloud scheduling. DotSuite signs
     * in with it first and keeps the stored one if it's refused or for another account.
     * Only called from the CLI after the user confirms; there is no MCP tool for it.
     */
    async syncCredential(accountId: string, options: { replaceAccount?: boolean } = {}): Promise<CloudSyncResult> {
        const account = this.accounts.get(accountId);
        const token = cloudCredential(account.platform, await this.accounts.freshCredentials(accountId));
        try {
            const response = await this.http.post('/v1/credentials', { platform: account.platform, token, source: 'cli', replace_account: options.replaceAccount === true }, this.auth());
            const data = response.data as Partial<CloudSyncResult> | undefined;
            if (!data?.account?.name) throw new Error('DotSuite is outdated and stored the credential without checking it. Check it with cloud status after the next scheduled post.');
            return { platform: account.platform, account: { id: String(data.account.id), name: redactSensitiveText(String(data.account.name)) }, verified_at: String(data.verified_at ?? ''), changed: data.changed !== false };
        } catch (error) {
            throw cloudError(error);
        }
    }
    /** Deletes DotSuite's stored credential for a platform. */
    async removeCredential(platform: Platform): Promise<void> {
        try {
            await this.http.delete(`/v1/credentials/${encodeURIComponent(platform)}`, this.auth());
        } catch (error) {
            if (axios.isAxiosError(error) && error.response?.status === 404) throw new Error(`DotSuite has no ${platform} credential.`);
            throw cloudError(error);
        }
    }
    async list(status: 'pending' | 'failed' = 'pending', limit?: number): Promise<unknown[]> {
        const response = await this.http.get(`/v1/posts?status=${status}${limit ? `&limit=${limit}` : ''}`, this.auth());
        const posts = Array.isArray(response.data) ? response.data : response.data?.posts;
        if (!Array.isArray(posts)) throw new Error('DotSuite returned an invalid scheduled posts response.');
        return posts;
    }
    /** The most recent failed cloud posts, with DotSuite's reason and advice. */
    async failed(limit = 10): Promise<unknown[]> {
        return (await this.list('failed', limit)).map(post => {
            const p = post as Record<string, unknown>;
            return { ...p, last_error: typeof p.last_error === 'string' ? redactSensitiveText(p.last_error).slice(0, 500) : p.last_error };
        });
    }
    async schedule(value: unknown): Promise<{ operation: Operation; replayed: boolean }> {
        const input = scheduleSchema.parse(value);
        const hash = fingerprints(input);
        if (this.journal.get(input.requestId)) return this.journal.begin(input.requestId, hash, 'schedule');
        if (Date.parse(input.scheduledAt) <= Date.now() + 60000) throw new Error('Schedule at least one minute in the future, including a timezone.');
        if (new Set(input.platforms).size !== input.platforms.length) throw new Error('Platforms must be unique.');
        for (const platform of input.platforms) {
            const limit = platform === 'telegram' && input.mediaUrls.length ? 1024 : PLATFORM_CONFIGS[platform].maxChars;
            if (characterCount(input.text, platform) > limit) throw new Error(`Scheduled text exceeds the ${platform} limit of ${limit}. Cloud threads are not supported.`);
            if (input.mediaUrls.length > PLATFORM_CONFIGS[platform].maxMediaCount) throw new Error(`Too many scheduled images for ${platform}.`);
        }
        for (const ref of input.mediaUrls) { const url = new URL(ref); if (url.username || url.password) throw new Error('Media URLs must not contain credentials.'); }
        const connected = await this.connections();
        if (input.platforms.some(platform => !connected.includes(platform))) throw new Error('Connect all requested platforms in the DotSuite dashboard first. Local accounts are separate from cloud accounts.');
        const auth = this.auth();
        assertNoKnownSecrets({ text: input.text, mediaUrls: input.mediaUrls });
        const claim = this.journal.begin(input.requestId, hash, 'schedule');
        if (claim.replayed) return claim;
        try {
            const response = await this.http.post('/v1/posts/schedule', {
                text: input.text, media_urls: input.mediaUrls, platforms: input.platforms,
                has_video: false, scheduled_at: input.scheduledAt,
            }, auth);
            const id = scheduledId(response.data);
            if (id) claim.operation.scheduledPostId = String(id);
            claim.operation.status = 'completed';
        } catch (error) {
            claim.operation.status = 'needs_review'; claim.operation.error = safeError(error);
        }
        this.journal.save(claim.operation);
        return claim;
    }
    /** Uploads a local image to DotSuite storage for scheduled posts; returns its public HTTPS URL. */
    async uploadImage(file: string): Promise<string> {
        const bytes = fs.readFileSync(file);
        if (bytes.length > CLOUD_IMAGE_MAX) throw new Error(`${path.basename(file)} is over 5 MB, the DotSuite upload limit for scheduled images.`);
        const form = new FormData();
        form.append('file', new Blob([bytes], { type: IMAGE_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' }), path.basename(file));
        const response = await this.http.post('/v1/media/upload', form, this.auth());
        const url = response.data?.media_url;
        if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error('DotSuite returned an invalid media URL.');
        return url;
    }

    /**
     * Schedules a previewed draft: one cloud post per platform, each with that
     * platform's own text and images. Local images are uploaded first, so a failed
     * upload schedules nothing; after the claim, each platform's result is recorded.
     */
    async scheduleDraft(input: { requestId: string; scheduledAt: string; posts: CloudDraftPost[]; source: NonNullable<Operation['draft']> },
        guard: (begin: () => { operation: Operation; replayed: boolean }) => { operation: Operation; replayed: boolean }): Promise<{ operation: Operation; replayed: boolean }> {
        requestIdSchema.parse(input.requestId);
        const hash = fingerprints({ requestId: input.requestId, scheduledAt: input.scheduledAt, source: input.source, posts: input.posts.map(post => ({ ...post, media: post.media.map(file => path.basename(file)) })) });
        const begin = (): { operation: Operation; replayed: boolean } => this.journal.begin(input.requestId, hash, 'schedule',
            input.posts.flatMap(post => post.accountIds.map(accountId => ({ accountId, platform: post.platform, status: 'pending' as const, receipts: [] }))), input.source);
        if (this.journal.get(input.requestId)) return guard(begin);
        if (Date.parse(input.scheduledAt) <= Date.now() + 60000) throw new Error('Schedule at least one minute in the future, including a timezone.');
        const connected = await this.connections();
        const missing = input.posts.map(post => post.platform).filter(platform => !connected.includes(platform));
        if (missing.length) throw new Error(`Connect ${missing.join(', ')} in the DotSuite dashboard first (dotsuite.dev → DotShare → Connected Accounts). Local accounts are separate from cloud accounts.`);
        assertNoKnownSecrets({ posts: input.posts.map(post => post.text) });
        const uploaded = new Map<string, string>();
        for (const file of new Set(input.posts.flatMap(post => post.media))) uploaded.set(file, await this.uploadImage(file));
        const auth = this.auth();
        const claim = guard(begin);
        if (claim.replayed) return claim;
        for (const post of input.posts) {
            const results = claim.operation.results.filter(result => result.platform === post.platform);
            results.forEach(result => { result.status = 'publishing'; });
            this.journal.save(claim.operation);
            try {
                const response = await this.http.post('/v1/posts/schedule', {
                    text: post.text, media_urls: post.media.map(file => uploaded.get(file)!), platforms: [post.platform],
                    has_video: false, scheduled_at: input.scheduledAt,
                }, auth);
                const id = scheduledId(response.data);
                if (!id) throw new Error('DotSuite returned no scheduled post ID; check list_scheduled_posts before retrying.');
                results.forEach(result => { result.status = 'scheduled'; result.receipts.push({ id }); });
            } catch (error) {
                results.forEach(result => { result.status = 'uncertain'; result.error = safeError(error); });
            }
            this.journal.save(claim.operation);
        }
        claim.operation.status = claim.operation.results.every(result => result.status === 'scheduled') ? 'completed' : 'needs_review';
        this.journal.save(claim.operation);
        return claim;
    }

    /** This month's X budget on DotSuite (DotSuite pays X per post through its app). */
    async xUsage(): Promise<XUsage> {
        const response = await this.http.get('/v1/x/usage', this.auth());
        return response.data as XUsage;
    }

    /** What these X posts would cost, without publishing. */
    async xEstimate(posts: { text: string; media_urls: string[] }[]): Promise<{ estimated_micros: number; affordable: boolean; usage: XUsage; posts: { kind: string; estimated_micros: number }[] }> {
        const response = await this.http.post('/v1/x/estimate', { posts }, this.auth());
        return response.data;
    }

    /** Publishes through DotSuite, which charges the plan's X budget. Idempotent by requestId. */
    async xPublish(requestId: string, posts: { text: string; media_urls: string[] }[]): Promise<XPublishResponse> {
        try {
            const response = await this.http.post('/v1/x/posts', { request_id: requestId, posts }, { ...this.auth(), timeout: 600000 });
            return response.data as XPublishResponse;
        } catch (error) {
            const data = axios.isAxiosError(error) ? error.response?.data as { error?: string } | undefined : undefined;
            // Keep the original: an unreachable DotSuite posted nothing and can be retried safely.
            throw failure(data?.error ? redactSensitiveText(data.error) : safeError(error), error);
        }
    }

    async cancel(requestId: string, postId: string): Promise<{ operation: Operation; replayed: boolean }> {
        requestIdSchema.parse(requestId);
        if (!/^[a-zA-Z0-9_-]{1,100}$/.test(postId)) throw new Error('Invalid scheduled post ID.');
        const hash = fingerprints({ requestId, postId });
        if (this.journal.get(requestId)) return this.journal.begin(requestId, hash, 'cancel');
        const auth = this.auth();
        const claim = this.journal.begin(requestId, hash, 'cancel');
        if (claim.replayed) return claim;
        try {
            await this.http.delete(`/v1/posts/${encodeURIComponent(postId)}`, auth);
            claim.operation.status = 'completed'; claim.operation.scheduledPostId = postId;
        } catch (error) {
            claim.operation.status = 'needs_review'; claim.operation.error = safeError(error);
        }
        this.journal.save(claim.operation);
        return claim;
    }
}
