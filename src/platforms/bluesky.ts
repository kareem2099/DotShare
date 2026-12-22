import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '../utils/Logger';
import { PublicationObserver, PublicationReceipt } from './runtime';
import { POST_TIMEOUT_MS, uploadTimeout, beforePublishing, failure } from './delivery';
import { rememberSecret } from '../security/redaction';
import { randomUUID } from 'crypto';
import { assertMedia, hasVideoExtension, videoDimensions } from './media';

export interface BlueSkyPostData {
    text: string | string[];  // string[] = pre-split thread chunks from UI
    media?: string[];
    posts?: Array<{ text: string; media?: string[] }>;
    /** Thread parts an earlier attempt already posted (with their `uri` and `cid`): posting continues after them. */
    alreadyPosted?: PublicationReceipt[];
}

function createThreadChunks(text: string, maxLength = 290): string[] {
    if (text.length <= 300) return [text];

    // Split by any whitespace including newlines
    const words = text.split(/\s+/);
    const chunks: string[] = [];
    let currentChunk = '';

    for (const word of words) {
        if (!word) continue;
        const space = currentChunk ? ' ' : '';

        if ((currentChunk + space + word).length > maxLength) {
            if (!currentChunk) {
                // The word itself is longer than maxLength! Force split it.
                let remainingWord = word;
                while (remainingWord.length > maxLength) {
                    chunks.push(remainingWord.slice(0, maxLength));
                    remainingWord = remainingWord.slice(maxLength);
                }
                currentChunk = remainingWord;
            } else {
                chunks.push(currentChunk);
                currentChunk = word;
            }
        } else {
            currentChunk += space + word;
        }
    }
    if (currentChunk) chunks.push(currentChunk);

    return chunks.map((chunk, index) => `${chunk} (${index + 1}/${chunks.length})`);
}

interface BlobRef {
    $type: 'blob';
    ref: { $link: string };
    mimeType: string;
    size: number;
}

export interface Facet {
    index: { byteStart: number; byteEnd: number };
    features: Array<{ $type: 'app.bsky.richtext.facet#link'; uri: string } | { $type: 'app.bsky.richtext.facet#tag'; tag: string } | { $type: 'app.bsky.richtext.facet#mention'; did: string }>;
}

// Punctuation that ends a sentence rather than a URL, e.g. "see https://x.dev."
const TRAILING_URL_PUNCTUATION = /[.,;:!?'")\]]+$/;
const URL_PATTERN = /https?:\/\/[^\s]+/gu;
// A tag starts after whitespace or at the start, and needs at least one non-digit.
const TAG_PATTERN = /(^|\s)#([^\s#]*[^\d\s#][^\s#]*)/gu;
const MAX_TAG_LENGTH = 64;

/**
 * Bluesky only links URLs and hashtags that the post marks as facets, with
 * offsets in UTF-8 bytes. Without them both show as plain, unclickable text.
 */
export function detectFacets(text: string): Facet[] {
    const bytes = (end: number): number => Buffer.byteLength(text.slice(0, end), 'utf8');
    const facets: Facet[] = [];
    for (const match of text.matchAll(URL_PATTERN)) {
        const uri = match[0].replace(TRAILING_URL_PUNCTUATION, '');
        try { new URL(uri); } catch { continue; }
        const start = match.index!;
        facets.push({ index: { byteStart: bytes(start), byteEnd: bytes(start + uri.length) }, features: [{ $type: 'app.bsky.richtext.facet#link', uri }] });
    }
    for (const match of text.matchAll(TAG_PATTERN)) {
        const tag = match[2].replace(/\p{P}+$/u, '');
        if (!tag || tag.length > MAX_TAG_LENGTH || /^\d+$/.test(tag)) continue;
        const start = match.index! + match[1].length;
        facets.push({ index: { byteStart: bytes(start), byteEnd: bytes(start + 1 + tag.length) }, features: [{ $type: 'app.bsky.richtext.facet#tag', tag }] });
    }
    return facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

// A mention starts after whitespace, "(" or the start, like the Bluesky app's parser.
const MENTION_PATTERN = /(^|[\s(])@([a-zA-Z0-9.-]+)/gu;
const HANDLE = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

export interface MentionCandidate { start: number; end: number; handle: string; }
/** @handle.domain mentions in `text`, as UTF-16 offsets around the "@handle". */
export function detectMentions(text: string): MentionCandidate[] {
    const mentions: MentionCandidate[] = [];
    for (const match of text.matchAll(MENTION_PATTERN)) {
        const handle = match[2].replace(/[.-]+$/, '');
        if (handle.length > 253 || !HANDLE.test(handle)) continue;
        const start = match.index! + match[1].length;
        mentions.push({ start, end: start + 1 + handle.length, handle: handle.toLowerCase() });
    }
    return mentions;
}

export type HandleResolver = (handle: string) => Promise<string | undefined>;
/** Public handle lookup; unknown handles stay plain text, as in the Bluesky app. */
export const resolveHandle: HandleResolver = async handle => {
    try {
        const { data } = await axios.get('https://bsky.social/xrpc/com.atproto.identity.resolveHandle', { params: { handle }, timeout: 5000, maxRedirects: 0 });
        return typeof data?.did === 'string' && /^did:[a-z]+:[A-Za-z0-9._:%-]+$/.test(data.did) ? data.did : undefined;
    } catch { return undefined; }
};

/** Link, tag and mention facets; each distinct handle is looked up once. */
export async function buildFacets(text: string, resolve: HandleResolver = resolveHandle, cache = new Map<string, Promise<string | undefined>>()): Promise<Facet[]> {
    const facets = detectFacets(text);
    const bytes = (end: number): number => Buffer.byteLength(text.slice(0, end), 'utf8');
    for (const mention of detectMentions(text)) {
        const byteStart = bytes(mention.start); const byteEnd = bytes(mention.end);
        if (facets.some(facet => byteStart < facet.index.byteEnd && facet.index.byteStart < byteEnd)) continue;
        if (!cache.has(mention.handle)) cache.set(mention.handle, resolve(mention.handle));
        const did = await cache.get(mention.handle);
        if (did) facets.push({ index: { byteStart, byteEnd }, features: [{ $type: 'app.bsky.richtext.facet#mention', did }] });
    }
    return facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

function getMimeType(filePath: string): string {
    const ext = path.extname(filePath).toLowerCase();
    switch (ext) {
        case '.jpg':
        case '.jpeg': return 'image/jpeg';
        case '.png':  return 'image/png';
        case '.gif':  return 'image/gif';
        case '.webp': return 'image/webp';
        default:      return 'image/jpeg';
    }
}

async function uploadBlobToBluesky(filePath: string, accessJwt: string): Promise<BlobRef> {
    const fileBuffer = fs.readFileSync(filePath);
    const mimeType = getMimeType(filePath);

    const response = await axios.post(
        'https://bsky.social/xrpc/com.atproto.repo.uploadBlob',
        fileBuffer,
        {
            headers: {
                Authorization: `Bearer ${accessJwt}`,
                'Content-Type': mimeType,
            },
            timeout: uploadTimeout(fileBuffer.length),
        }
    );

    Logger.info(`BlueSky: blob uploaded for ${path.basename(filePath)}`);
    return response.data.blob as BlobRef;
}

const VIDEO_SERVICE = 'https://video.bsky.app/xrpc';
const VIDEO_POLL_INTERVAL_MS = 2_000;
const VIDEO_PROCESSING_TIMEOUT_MS = 10 * 60 * 1000;

interface VideoJob { jobId?: string; state?: string; blob?: BlobRef; error?: string; message?: string }
/** The service returns the job itself or inside `jobStatus`. */
const videoJob = (data: unknown): VideoJob => ((data as { jobStatus?: VideoJob })?.jobStatus ?? data ?? {}) as VideoJob;

/**
 * Sends a video to Bluesky's video service and waits until it is processed, so the post
 * never shows a missing video. The service saves the result on the account's own server
 * (PDS), which is why it needs a short-lived token made for that server.
 */
async function uploadVideoToBluesky(filePath: string, session: BlueskySession): Promise<BlobRef> {
    if (!session.pdsHost) throw new Error("Bluesky didn't say which server hosts this account, so the video can't be uploaded.");
    const auth = await axios.get('https://bsky.social/xrpc/com.atproto.server.getServiceAuth', {
        params: { aud: `did:web:${session.pdsHost}`, lxm: 'com.atproto.repo.uploadBlob', exp: Math.floor(Date.now() / 1000) + 30 * 60 },
        headers: { Authorization: `Bearer ${session.accessJwt}` },
        timeout: POST_TIMEOUT_MS,
    });
    const token = auth.data?.token;
    if (typeof token !== 'string' || !token) throw new Error('Bluesky returned no upload token for the video.');
    rememberSecret(token);

    const extension = path.extname(filePath).toLowerCase();
    const bytes = fs.readFileSync(filePath);
    const uploaded = await axios.post(`${VIDEO_SERVICE}/app.bsky.video.uploadVideo`, bytes, {
        // A random name: the local file name stays on this computer.
        params: { did: session.did, name: `${randomUUID()}${extension}` },
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': extension === '.mov' ? 'video/quicktime' : 'video/mp4' },
        timeout: uploadTimeout(bytes.length), maxBodyLength: Infinity, maxRedirects: 0,
        // 409: this video was uploaded before; the answer names the finished job.
        validateStatus: status => (status >= 200 && status < 300) || status === 409,
    });
    let job = videoJob(uploaded.data);
    const jobId = job.jobId;
    const deadline = Date.now() + VIDEO_PROCESSING_TIMEOUT_MS;
    while (!job.blob) {
        if (job.state === 'JOB_STATE_FAILED' || !jobId) throw new Error(`Bluesky could not process the video: ${job.message || job.error || 'no reason given'}`);
        if (Date.now() > deadline) throw new Error('Bluesky is still processing the video, so nothing was posted. Try again later.');
        await new Promise(resolve => setTimeout(resolve, VIDEO_POLL_INTERVAL_MS));
        try {
            job = videoJob((await axios.get(`${VIDEO_SERVICE}/app.bsky.video.getJobStatus`, { params: { jobId }, timeout: POST_TIMEOUT_MS })).data);
        } catch (error) {
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            if (status !== undefined && status < 500 && status !== 429) throw error;
            // Anything else is temporary: ask again until the deadline.
        }
    }
    Logger.info('BlueSky: video processed');
    return job.blob;
}

/** Bluesky's own reason for a failed upload, e.g. an unconfirmed email address. */
function uploadReason(error: unknown): string {
    const data = (error as { response?: { data?: { message?: string; error?: string } } }).response?.data;
    return data?.message || data?.error || (error instanceof Error ? error.message : String(error));
}

export async function shareToBlueSky(identifier: string, password: string, postData: BlueSkyPostData, onPublished?: PublicationObserver): Promise<string> {
    let published = 0;
    try {
        const session = await beforePublishing(() => authenticateBlueSky(identifier, password));

        const headers = {
            'Authorization': `Bearer ${session.accessJwt}`,
            'Content-Type': 'application/json'
        };

        // Handle both structured threads and single posts
        const threadPosts = [...(postData.posts || [])];
        if (threadPosts.length === 0) {
            // Convert single post to thread structure for unified processing
            const texts = Array.isArray(postData.text)
                ? postData.text.filter(t => t.trim())
                : createThreadChunks(postData.text, 290);
            
            texts.forEach((txt, idx) => {
                threadPosts.push({
                    text: txt,
                    media: idx === 0 ? postData.media : undefined // Attach media to first post only for auto-split
                });
            });
        }

        const done = postData.alreadyPosted || [];
        const reference = (receipt?: PublicationReceipt) => receipt?.uri && receipt.cid ? { uri: receipt.uri, cid: receipt.cid } : null;
        if (done.length && (!reference(done[0]) || !reference(done[done.length - 1]))) throw new Error('Earlier thread posts have no Bluesky reference to reply to; check the account before continuing this thread.');
        let firstPostUri = done[0]?.uri || '';
        let rootPost:   { uri: string; cid: string } | null = reference(done[0]);
        let parentPost: { uri: string; cid: string } | null = reference(done[done.length - 1]);
        published = done.length;

        const handles = new Map<string, Promise<string | undefined>>();
        for (let i = done.length; i < threadPosts.length; i++) {
            const currentPost = threadPosts[i];
            
            // 1. Upload media for THIS post, and resolve mentions; nothing is posted yet.
            const imageBlobs: BlobRef[] = [];
            let video: { blob: BlobRef; aspectRatio?: { width: number; height: number } } | undefined;
            const facets = await beforePublishing(async () => {
                if (currentPost.media && currentPost.media.length > 0) {
                    if (currentPost.media.length > 4) throw new Error('Bluesky supports at most 4 images per post.');
                    assertMedia('bluesky', currentPost.media);
                    for (const filePath of currentPost.media) {
                        if (hasVideoExtension(filePath)) {
                            try {
                                video = { blob: await uploadVideoToBluesky(filePath, session), aspectRatio: videoDimensions(filePath) };
                            } catch (uploadErr) {
                                throw failure(`Bluesky video upload failed: ${uploadReason(uploadErr)}`, uploadErr);
                            }
                            continue;
                        }
                        try {
                            imageBlobs.push(await uploadBlobToBluesky(filePath, session.accessJwt));
                        } catch (uploadErr) {
                            Logger.error(`BlueSky: failed to upload blob for ${path.basename(filePath)}:`, uploadErr);
                            throw failure(`Bluesky media upload failed for ${path.basename(filePath)}`, uploadErr);
                        }
                    }
                }
                return buildFacets(currentPost.text, resolveHandle, handles);
            });

            // 2. Prepare post record
            const record: Record<string, unknown> = {
                text: currentPost.text,
                createdAt: new Date().toISOString(),
                $type: 'app.bsky.feed.post'
            };
            if (facets.length > 0) record.facets = facets;

            // 3. Attach embeds if media exists
            if (imageBlobs.length > 0) {
                record.embed = {
                    $type: 'app.bsky.embed.images',
                    images: imageBlobs.map(blob => ({
                        image: blob,
                        alt: ''
                    }))
                };
            }

            if (video) {
                record.embed = {
                    $type: 'app.bsky.embed.video',
                    video: video.blob,
                    ...(video.aspectRatio && { aspectRatio: video.aspectRatio }),
                };
            }

            // 4. Link to previous post in thread
            if (parentPost && rootPost) {
                record.reply = {
                    root:   rootPost,
                    parent: parentPost
                };
            }

            // 5. Submit record
            const response = await axios.post(
                'https://bsky.social/xrpc/com.atproto.repo.createRecord',
                { collection: 'app.bsky.feed.post', repo: session.did, record },
                { headers, timeout: POST_TIMEOUT_MS }
            );

            if (!response.data?.uri || !response.data?.cid) throw new Error('Bluesky returned no post reference; check your account before retrying.');
            const uri: string = response.data.uri;
            const cid: string = response.data.cid;

            if (i === 0) {
                firstPostUri = uri;
                rootPost = { uri, cid };
            }
            parentPost = { uri, cid };
            published++;
            onPublished?.({ id: uri, uri, cid, url: `https://bsky.app/profile/${session.did}/post/${uri.split('/').pop()}` });

            Logger.info(`BlueSky: post ${i + 1}/${threadPosts.length} posted successfully (uri: ${uri})`);
        }

        return firstPostUri;
    } catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const axiosError = error as { response?: { data?: { message?: string } } };
        const apiMessage = axiosError.response?.data?.message;
        Logger.error('Error posting to BlueSky:', apiMessage || errorMessage);
        throw failure(`${apiMessage || errorMessage || 'Failed to post to BlueSky'}${published ? ` (${published} thread post(s) already published)` : ''}`, error);
    }
}

/** Bluesky refuses a handle copied with its "@", as profiles show it. */
export function normalizeBlueskyIdentifier(value: string): string {
    const trimmed = value.trim();
    return trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
}

export interface BlueskySession {
    accessJwt: string;
    refreshJwt: string;
    did: string;
    /** Host of the server that stores the account (its PDS), when Bluesky names it. */
    pdsHost?: string;
}

function pdsHost(didDoc: unknown): string | undefined {
    const services = (didDoc as { service?: Array<{ id?: string; serviceEndpoint?: unknown }> } | undefined)?.service;
    const endpoint = Array.isArray(services) ? services.find(service => service?.id?.endsWith('#atproto_pds'))?.serviceEndpoint : undefined;
    try { return typeof endpoint === 'string' ? new URL(endpoint).hostname : undefined; } catch { return undefined; }
}

export async function authenticateBlueSky(identifier: string, password: string): Promise<BlueskySession> {
    try {
        const response = await axios.post('https://bsky.social/xrpc/com.atproto.server.createSession', {
            identifier: normalizeBlueskyIdentifier(identifier),
            password
        });

        rememberSecret(response.data.accessJwt);
        rememberSecret(response.data.refreshJwt);
        return {
            accessJwt: response.data.accessJwt,
            refreshJwt: response.data.refreshJwt,
            did: response.data.did,
            pdsHost: pdsHost(response.data.didDoc),
        };
    } catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const axiosError = error as { response?: { data?: { message?: string } } };
        const apiMessage = axiosError.response?.data?.message;
        Logger.error('Error authenticating with BlueSky:', apiMessage || errorMessage);
        throw new Error(apiMessage || 'Failed to authenticate with BlueSky');
    }
}

export async function validateBlueSkyCredentials(identifier: string, password: string): Promise<boolean> {
    try {
        await authenticateBlueSky(identifier, password);
        return true;
    } catch {
        return false;
    }
}

export async function refreshBlueSkySession(refreshToken: string): Promise<{ accessJwt: string, refreshJwt: string, did: string }> {
    try {
        const response = await axios.post('https://bsky.social/xrpc/com.atproto.server.refreshSession', {}, {
            headers: {
                'Authorization': `Bearer ${refreshToken}`
            }
        });

        rememberSecret(response.data.accessJwt);
        rememberSecret(response.data.refreshJwt);
        return {
            accessJwt: response.data.accessJwt,
            refreshJwt: response.data.refreshJwt,
            did: response.data.did
        };
    } catch (error: unknown) {
        Logger.error('Error refreshing BlueSky session:', error);
        throw new Error('Failed to refresh BlueSky session');
    }
}