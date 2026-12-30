import { AccountStore } from './accounts';
import { OperationJournal, fingerprint, fingerprints, Fingerprints, Operation } from './journal';
import { PostPlanner, PlannedTarget } from './preview';
import { PublishInput, publishSchema } from './schema';
import { PublicationObserver, PublicationReceipt } from '../platforms/runtime';
import { beforePublishing, deliveryState, notSentReason } from '../platforms/delivery';
import { shareToLinkedIn } from '../platforms/linkedin';
import { shareToTelegram } from '../platforms/telegram';
import { shareToX } from '../platforms/x';
import { shareToBlueSky } from '../platforms/bluesky';
import { shareToMastodon } from '../platforms/mastodon';
import { shareToDiscord } from '../platforms/discord';
import { shareToDevTo } from '../platforms/devto';
import { uploadToYouTube } from '../platforms/youtube';
import { youTubeTokens } from '../platforms/youtube-auth';
import { redactSensitiveText, assertNoKnownSecrets } from '../security/redaction';
import { PublicationSeal, accountMatches, stageAssets } from './publication-seal';
import { AgentCloud } from './cloud';
import { mediaKind } from '../platforms/media';
import { createHash } from 'crypto';

export type PublishClaim = { operation: Operation; replayed: boolean };
export type ClaimGuard = (begin: () => PublishClaim) => PublishClaim;

/** `alreadyPosted`: thread parts an earlier attempt posted; only platforms that can resume a thread get any. */
export type PublishAdapter = (target: PlannedTarget, credentials: Record<string, string>, input: PublishInput, report: PublicationObserver, alreadyPosted: PublicationReceipt[]) => Promise<void>;

/**
 * Whether a thread that stopped after these receipts can be continued: the platform
 * replies to the last part posted. Bluesky needs each post's uri and cid for that.
 */
export function canResume(platform: string, credentials: Record<string, string> | undefined, receipts: PublicationReceipt[]): boolean {
    if (!receipts.length) return true;
    if (platform === 'mastodon') return true;
    if (platform === 'x') return credentials?.via !== 'dotsuite';
    if (platform === 'bluesky') return [receipts[0], receipts[receipts.length - 1]].every(receipt => Boolean(receipt.uri && receipt.cid));
    return false;
}

export const publishTarget: PublishAdapter = async (target, credentials, input, report, alreadyPosted) => {
    const first = target.posts[0];
    const thread = { text: first.text, posts: target.posts.map(({ text, media }) => ({ text, media })), alreadyPosted };
    const aiLabel = target.aiDisclosure?.as === 'label' ? target.aiDisclosure.type : undefined;
    switch (target.platform) {
        case 'mastodon':
            await shareToMastodon(credentials.instance, credentials.accessToken, thread, report); return;
        case 'bluesky':
            await shareToBlueSky(credentials.identifier, credentials.password, thread, report); return;
        case 'x':
            if (credentials.via === 'dotsuite') { await publishXThroughDotSuite(target, input, report); return; }
            await shareToX(credentials.accessToken, '', { ...thread, aiMedia: Boolean(aiLabel) }, { tokenProvider: async () => credentials.accessToken, onPublished: report }); return;
        case 'linkedin':
            await shareToLinkedIn(first, credentials.accessToken, undefined, report, { firstComment: target.firstComment }); return;
        case 'telegram':
            await shareToTelegram(first, credentials.botToken, credentials.chatId, undefined, undefined, report); return;
        case 'discord':
            await shareToDiscord(credentials.webhookUrl, first, report); return;
        case 'devto': {
            const result = await shareToDevTo(credentials.apiKey, { ...first, ...input.article, aiDisclosure: aiLabel });
            if (!result.id || !result.url) throw new Error('Dev.to returned no article receipt; inspect your articles before retrying.');
            report({ id: String(result.id), url: result.url }); return;
        }
        case 'youtube': {
            if (!input.video) throw new Error('YouTube requires video metadata.');
            await uploadToYouTube(youTubeTokens({
                refreshToken: credentials.refreshToken, accessToken: credentials.accessToken, expiresAt: Number(credentials.expiresAt || 0),
                client: { id: credentials.clientId, secret: credentials.clientSecret },
            }), { ...input.video, file: first.media[0], description: first.text, thumbnail: target.thumbnail, syntheticMedia: Boolean(aiLabel) }, report); return;
        }
    }
};

/**
 * Posts through DotSuite, which holds the X token and charges the plan's X budget.
 * The request ID is derived from the publish request, so a retry is recognised by
 * DotSuite and never posts or charges twice.
 */
async function publishXThroughDotSuite(target: PlannedTarget, input: PublishInput, report: PublicationObserver): Promise<void> {
    const cloud = new AgentCloud(new AccountStore());
    const posts: { text: string; media_urls: string[]; made_with_ai?: true }[] = [];
    // Uploading the images posts nothing yet.
    await beforePublishing(async () => {
        for (const post of target.posts) {
            if (post.media.some(file => mediaKind(file) === 'video')) throw new Error('X posts through DotSuite support images and GIFs, not videos yet.');
            const mediaUrls = [];
            for (const file of post.media) mediaUrls.push(await cloud.uploadImage(file));
            posts.push({ text: post.text, media_urls: mediaUrls, ...(target.aiDisclosure?.as === 'label' && mediaUrls.length && { made_with_ai: true as const }) });
        }
    });
    const requestId = `mcp-${createHash('sha256').update(`${input.requestId}\n${target.accountId}`).digest('hex').slice(0, 40)}`;
    const result = await cloud.xPublish(requestId, posts);
    for (const post of result.posts) if (post.status === 'published' && post.x_post_id) report({ id: post.x_post_id, url: post.url });
    if (result.status !== 'published') {
        const failed = result.posts.find(post => post.status !== 'published');
        throw new Error(failed?.status === 'uncertain' ? `X didn't confirm a post; check the account before trying again. ${failed.error || ''}`.trim() : failed?.error || 'X rejected the post.');
    }
}

/**
 * What went wrong, in plain words, and whether a retry is safe. `sent` is how many
 * thread parts went out before the failure.
 */
export function failureMessage(error: unknown, status: 'not_sent' | 'uncertain', sent: number, total: number): string {
    const detail = safeError(error);
    if (status === 'uncertain') return `${detail} It may have been posted: check the account before doing anything else.`;
    const reason = notSentReason(error);
    const what = sent ? `${sent} of ${total} posts were published; the rest weren't sent` : 'Nothing was posted';
    return `${what}${reason ? `: ${reason}` : ''}. Publish again with the same request ID to ${sent ? 'continue the thread' : 'retry'}. (${detail})`;
}

export function safeError(error: unknown): string {
    // Do not return Axios request configs, headers, webhook URLs, or response bodies.
    const message = error instanceof Error ? error.message : 'Operation failed.';
    return redactSensitiveText(message).slice(0, 1000);
}

export class AgentPublisher {
    readonly planner: PostPlanner;
    readonly journal: OperationJournal;
    constructor(readonly accounts = new AccountStore(), private readonly adapter: PublishAdapter = publishTarget, mediaRoots?: string[]) {
        this.planner = new PostPlanner(accounts, mediaRoots);
        this.journal = new OperationJournal(accounts.home, accounts.files);
    }

    async publish(value: unknown, signal?: AbortSignal): Promise<{ operation: Operation; replayed: boolean }> {
        const input = publishSchema.parse(value);
        const hash = fingerprints(input);
        // A failed request is retried below, after the same checks as the first attempt.
        const existing = this.journal.get(input.requestId);
        if (existing && existing.status !== 'failed') return this.journal.begin(input.requestId, hash, 'publish');
        if (signal?.aborted) throw new Error('Cancelled before publishing.');
        const content = { ...input } as Partial<PublishInput>;
        delete content.requestId;
        const preview = await this.planner.preview(content);
        if (!preview.valid) throw new Error(preview.errors.join('\n'));
        // Resolve every credential before publishing anywhere: a locked keyring
        // or missing account must not cause a partial cross-platform release.
        const credentials = await this.resolveCredentials(preview.targets.map(target => target.accountId));
        assertNoKnownSecrets({ targets: preview.targets, article: input.article, video: input.video });
        if (signal?.aborted) throw new Error('Cancelled before publishing.');
        return this.execute(input, preview.targets, credentials, hash, signal, undefined, undefined, Boolean(existing));
    }

    /** Revalidate a saved preview, then send its exact parts and image bytes. */
    async publishPrepared(value: unknown, seal: PublicationSeal, guard: ClaimGuard, signal?: AbortSignal): Promise<PublishClaim> {
        const input = publishSchema.parse(value);
        const hash = fingerprints({ input, seal });
        const existing = this.journal.get(input.requestId);
        if (existing && existing.status !== 'failed') return this.journal.begin(input.requestId, hash, 'publish');
        if (signal?.aborted) throw new Error('Cancelled before publishing.');
        const content = { ...input } as Partial<PublishInput>; delete content.requestId;
        const current = await this.planner.preview(content);
        if (!current.valid) throw new Error(current.errors.join('\n'));
        if (fingerprint(current.targets) !== fingerprint(seal.targets)) throw new Error('The platform plan or limits changed after preview. Preview the draft again before publishing.');
        const credentials = await this.resolveCredentials(seal.targets.map(target => target.accountId));
        for (const target of seal.targets) {
            const expected = seal.accounts.find(account => account.accountId === target.accountId)?.fingerprint;
            if (!expected || !accountMatches(this.accounts, target.accountId, credentials.get(target.accountId)!, expected)) throw new Error('An account or its credentials changed after preview. Preview the draft again before publishing.');
        }
        assertNoKnownSecrets({ targets: seal.targets, article: input.article, video: input.video });
        const staged = stageAssets(seal);
        try {
            if (signal?.aborted) throw new Error('Cancelled before publishing.');
            return await this.execute(input, staged.targets, credentials, hash, signal, seal.source, guard, Boolean(existing));
        } finally { staged.dispose(); }
    }

    /** Every account's usable credentials (refreshing X sign-ins) before anything is sent. */
    private async resolveCredentials(ids: string[]): Promise<Map<string, Record<string, string>>> {
        const credentials = new Map<string, Record<string, string>>();
        for (const id of ids) if (!credentials.has(id)) credentials.set(id, await this.accounts.freshCredentials(id));
        return credentials;
    }

    /** Sends every pending account. On a retry (`retry`), accounts already posted are skipped and threads resume. */
    private async execute(input: PublishInput, targets: PlannedTarget[], credentials: Map<string, Record<string, string>>, hash: Fingerprints, signal?: AbortSignal, source?: Operation['draft'], guard?: ClaimGuard, retry = false): Promise<PublishClaim> {
        const plan = fingerprint(targets.map(target => ({ accountId: target.accountId, posts: target.posts.map(post => post.text), firstComment: target.firstComment })));
        const begin = (): PublishClaim => retry ? this.journal.reopen(input.requestId, hash, 'publish', plan)
            : this.journal.begin(input.requestId, hash, 'publish', targets.map(target => ({ accountId: target.accountId, platform: target.platform, status: 'pending', receipts: [] })), source, plan);
        const claim = guard ? guard(begin) : begin();
        if (claim.replayed) return claim;
        const operation = claim.operation;
        for (let i = 0; i < targets.length; i++) {
            const result = operation.results[i];
            if (result.status !== 'pending') continue;
            if (signal?.aborted) {
                result.status = 'cancelled';
                this.journal.save(operation);
                continue;
            }
            const account = credentials.get(result.accountId)!;
            const alreadyPosted = [...result.receipts];
            result.status = 'publishing';
            this.journal.save(operation);
            try {
                await this.adapter(targets[i], account, input, receipt => {
                    result.receipts.push(receipt);
                    this.journal.save(operation);
                    // With nothing left to post, stopping would only lose what follows it, such as a video's thumbnail.
                    if (signal?.aborted && result.receipts.length < targets[i].posts.length) throw new Error('Cancelled after this receipt. Check published thread parts before taking further action.');
                }, alreadyPosted);
                if (!result.receipts.length) throw new Error('Platform returned no publication receipt; verify the destination before retrying.');
                result.status = 'published';
            } catch (error) {
                // A timeout or dropped connection might mean the server accepted the post, so
                // those are never resent. Only a failure that provably sent nothing (and a
                // thread this platform can continue) may be retried with the same request.
                const safe = deliveryState(error) === 'not_sent' && canResume(result.platform, account, result.receipts);
                result.status = safe ? 'not_sent' : 'uncertain';
                result.error = failureMessage(error, result.status, result.receipts.length, targets[i].posts.length);
            }
            this.journal.save(operation);
        }
        operation.status = operation.results.every(result => result.status === 'published') ? 'completed'
            : operation.results.every(result => ['published', 'not_sent'].includes(result.status)) ? 'failed' : 'needs_review';
        this.journal.save(operation);
        return { operation, replayed: false };
    }
}
