import axios, { AxiosResponse } from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { Logger } from '../utils/Logger';
import { beforePublishing, deliveryState, failure, markNotSent, POST_TIMEOUT_MS, uploadTimeout } from './delivery';
import { mediaKind, videoInfo } from './media';
import { PublicationObserver, PublicationReceipt } from './runtime';

export const YOUTUBE_PRIVACY = ['private', 'unlisted', 'public'] as const;
export type YouTubePrivacy = typeof YOUTUBE_PRIVACY[number];
export const YOUTUBE_TITLE_MAX = 100;
/** Bytes, not characters: an Arabic letter counts as two and an emoji as four. */
export const YOUTUBE_DESCRIPTION_MAX = 5000;
export const YOUTUBE_CERTIFY = 'By uploading, you confirm that the video follows YouTube\'s Terms of Service, including its Community Guidelines (https://www.youtube.com/t/terms), and that you have the rights to everything in it.';
export const YOUTUBE_TAGS_MAX = 500;
export const YOUTUBE_PLAYLIST_TITLE_MAX = 150;
const THUMBNAIL_MAX = 50 * 1024 * 1024;
const THUMBNAIL_TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
/** YouTube refuses these in titles and descriptions. */
export const hasAngleBrackets = (text: string): boolean => /[<>]/.test(text);
/** How YouTube counts tags: a separator between them, and quotation marks around ones with spaces. */
export const youTubeTagsLength = (tags: string[]): number => tags.reduce((sum, tag) => sum + tag.length + (/\s/.test(tag) ? 2 : 0), Math.max(0, tags.length - 1));

/** Throws unless YouTube takes this file as a thumbnail. */
export function assertThumbnail(file: string): void {
    if (!THUMBNAIL_TYPES[path.extname(file).toLowerCase()] || mediaKind(file) !== 'image') throw new Error('A YouTube thumbnail must be a JPEG or PNG image.');
    if (fs.statSync(file).size > THUMBNAIL_MAX) throw new Error('A YouTube thumbnail must be at most 50 MB.');
}

export const SHORT_MAX_SECONDS = 180;
/** `kind` is missing when the file doesn't say enough, such as a WebM. */
export interface YouTubeFormat { kind?: 'short' | 'video'; width?: number; height?: number; seconds?: number }

/** YouTube has no setting for this: a vertical or square video of up to three minutes becomes a Short. */
export function youTubeFormat(file: string): YouTubeFormat {
    const info = videoInfo(file);
    if (!info) return {};
    const { width, height, seconds } = info;
    return { ...info, kind: width > height ? 'video' : seconds === undefined ? undefined : seconds <= SHORT_MAX_SECONDS ? 'short' : 'video' };
}

export function describeYouTubeFormat({ kind, width, height, seconds }: YouTubeFormat): string {
    const details = [width && `${width}x${height}`, seconds !== undefined && `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`].filter(Boolean).join(', ');
    return kind ? `YouTube will show it as a ${kind === 'short' ? 'Short' : 'regular video'} (${details}).`
        : `DotShare can't tell from this file whether it becomes a Short${details ? ` (${details})` : ''}. Vertical or square videos of up to 3 minutes do.`;
}

export interface YouTubeVideo {
    file: string;
    title: string;
    description?: string;
    tags?: string[];
    privacy?: YouTubePrivacy;
    /** Whether the video is made for kids; YouTube asks in Studio when it isn't said. */
    madeForKids?: boolean;
    categoryId?: string;
    notifySubscribers?: boolean;
    /** YouTube's "altered or synthetic content" label. */
    syntheticMedia?: boolean;
    /** A JPEG or PNG file; YouTube picks a frame without one. */
    thumbnail?: string;
    /** Adds the video to this playlist, or to a new one with this title. Needs the playlist permission. */
    playlistId?: string;
    newPlaylist?: string;
}
/** `warnings`: what didn't work after the video was already uploaded, such as its thumbnail. */
export interface YouTubeUpload { id: string; url: string; privacy: string; warnings: string[] }
/** `progress` gets the bytes YouTube has. `cancelled` is asked before each part; until the last one is sent, no video exists. */
export interface YouTubeUploadControl { progress?: (sent: number, total: number) => void; cancelled?: () => boolean }
export interface YouTubePlaylist { id: string; title: string; privacy: string; videos: number }

const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos';
const THUMBNAIL_URL = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';
const API_URL = 'https://www.googleapis.com/youtube/v3';
/** Google takes parts in multiples of 256 KB. */
const CHUNK = 8 * 1024 * 1024;
const RETRIES = 5;
const TYPES: Record<string, string> = { '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };

const REASONS: Record<string, string> = {
    quotaExceeded: 'the daily YouTube upload limit of this Google Cloud project is used up; try again tomorrow',
    uploadLimitExceeded: 'this channel reached YouTube\'s daily upload limit; try again tomorrow',
    youtubeSignupRequired: 'this Google account has no YouTube channel yet; create one on youtube.com first',
    accessNotConfigured: 'the YouTube Data API isn\'t enabled in the Google Cloud project',
    invalidTitle: 'YouTube didn\'t accept the title',
    invalidDescription: 'YouTube didn\'t accept the description',
    invalidTags: 'YouTube didn\'t accept the tags',
    insufficientPermissions: 'DotShare has no permission for this; connect YouTube again and allow playlists',
    playlistNotFound: 'the playlist no longer exists',
};

type Refusal = { error?: { message?: string; errors?: { reason?: string }[] } } | undefined;
const googleReason = (error: unknown): string | undefined => axios.isAxiosError(error) ? (error.response?.data as Refusal)?.error?.errors?.[0]?.reason : undefined;
function reason(error: unknown): string {
    if (!axios.isAxiosError(error)) return error instanceof Error ? error.message : String(error);
    return REASONS[googleReason(error) || ''] || (error.response?.data as Refusal)?.error?.message || error.message;
}

/** The upload address Google returns; the token and the video only ever go to Google. */
function sessionUrl(response: AxiosResponse): string {
    const value = (response.headers as Record<string, unknown>).location;
    const url = typeof value === 'string' ? new URL(value) : undefined;
    if (!url || url.protocol !== 'https:' || !(url.hostname === 'googleapis.com' || url.hostname.endsWith('.googleapis.com'))) throw new Error('YouTube returned no upload address.');
    return url.href;
}

/** 308 means "send more", not a redirect. */
const accepted = (status: number): boolean => status === 200 || status === 201 || status === 308;
/** Bytes Google already has, from the Range header of a 308. */
const received = (response: AxiosResponse): number => {
    const range = /bytes=0-(\d+)/.exec(String((response.headers as Record<string, unknown>).range || ''));
    return range ? Number(range[1]) + 1 : 0;
};

type Wait = (ms: number) => Promise<void>;
const pause: Wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const bearer = async (token: () => Promise<string>): Promise<{ Authorization: string }> => ({ Authorization: `Bearer ${await token()}` });

/** Setting the same thumbnail twice is harmless, so a connection problem is retried. */
async function setThumbnail(token: () => Promise<string>, videoId: string, image: Buffer, type: string, wait: Wait): Promise<void> {
    for (let attempt = 1; ; attempt++) {
        try {
            await axios.post(THUMBNAIL_URL, image, {
                params: { videoId, uploadType: 'media' }, headers: { ...await bearer(token), 'Content-Type': type },
                timeout: uploadTimeout(image.length), maxRedirects: 0, maxBodyLength: Infinity,
            });
            return;
        } catch (error) {
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            if (status === 403 && !REASONS[googleReason(error) || '']) throw new Error('YouTube refused it. Custom thumbnails need a channel with a verified phone number: https://www.youtube.com/verify');
            // Google may not know the new video yet (404).
            if (attempt === 3 || (status !== undefined && status !== 404 && status < 500)) throw error;
            await wait(attempt * 3000);
        }
    }
}

/**
 * YouTube can drop a Short's thumbnail that arrives before the video is processed.
 * True once it is processed. False when it takes over three minutes or DotShare may not
 * ask, because the permission to upload doesn't cover reading; it then waits a minute.
 */
async function processed(token: () => Promise<string>, videoId: string, wait: Wait): Promise<boolean> {
    for (let attempt = 0; attempt < 36; attempt++) {
        try {
            const { data } = await axios.get(`${API_URL}/videos`, { params: { part: 'processingDetails', id: videoId }, headers: await bearer(token), timeout: 30_000, maxRedirects: 0 }) as { data: { items?: { processingDetails?: { processingStatus?: string } }[] } };
            const status = data.items?.[0]?.processingDetails?.processingStatus;
            if (status === 'succeeded') return true;
            if (status === 'failed' || status === 'terminated') return false;
        } catch (error) {
            if (axios.isAxiosError(error) && [401, 403].includes(error.response?.status || 0)) { await wait(60_000); return false; }
        }
        await wait(5000);
    }
    return false;
}

/** Never retried: a repeat could add the video, or create the playlist, twice. */
async function addToPlaylist(token: () => Promise<string>, videoId: string, video: YouTubeVideo): Promise<void> {
    const create = async (resource: string, part: string, body: unknown): Promise<{ id?: string }> =>
        (await axios.post(`${API_URL}/${resource}`, body, { params: { part }, headers: await bearer(token), timeout: POST_TIMEOUT_MS, maxRedirects: 0 })).data as { id?: string };
    const playlistId = video.playlistId || (await create('playlists', 'snippet,status', { snippet: { title: video.newPlaylist!.trim() }, status: { privacyStatus: video.privacy || 'private' } })).id;
    if (!playlistId) throw new Error('YouTube returned no playlist ID');
    await create('playlistItems', 'snippet', { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } });
}

/** The channel's own playlists, up to 200. */
export async function listYouTubePlaylists(token: () => Promise<string>): Promise<YouTubePlaylist[]> {
    const playlists: YouTubePlaylist[] = [];
    let pageToken: string | undefined;
    try {
        do {
            const { data } = await axios.get(`${API_URL}/playlists`, {
                params: { part: 'snippet,status,contentDetails', mine: true, maxResults: 50, ...(pageToken && { pageToken }) },
                headers: await bearer(token), timeout: 30_000, maxRedirects: 0,
            }) as { data: { nextPageToken?: string; items?: { id: string; snippet?: { title?: string }; status?: { privacyStatus?: string }; contentDetails?: { itemCount?: number } }[] } };
            for (const item of data.items || []) playlists.push({ id: item.id, title: item.snippet?.title || item.id, privacy: item.status?.privacyStatus || '', videos: item.contentDetails?.itemCount || 0 });
            pageToken = data.nextPageToken;
        } while (pageToken && playlists.length < 200);
    } catch (error) { throw new Error(`Couldn't load the YouTube playlists: ${reason(error)}`); }
    return playlists;
}

/**
 * Uploads a video in parts. The video only exists once Google has the last byte, and
 * after a dropped connection Google is asked what it has, so a slow connection neither
 * restarts the upload nor uploads the video twice. The thumbnail and the playlist come
 * after it: if one fails, the video is still published and the failure is a warning.
 */
export async function uploadToYouTube(token: () => Promise<string>, video: YouTubeVideo, report?: PublicationObserver, wait: Wait = pause, control: YouTubeUploadControl = {}): Promise<YouTubeUpload> {
    try {
        const { total, thumbnail } = await beforePublishing(() => {
            if (!video.title.trim()) throw new Error('A YouTube video needs a title.');
            if (Buffer.byteLength(video.description || '') > YOUTUBE_DESCRIPTION_MAX) throw new Error(`YouTube descriptions can have ${YOUTUBE_DESCRIPTION_MAX} bytes. English letters take one, Arabic letters two and emoji four or more.`);
            if (video.thumbnail) assertThumbnail(video.thumbnail);
            return { total: fs.statSync(video.file).size, thumbnail: video.thumbnail && fs.readFileSync(video.thumbnail) };
        });
        const type = TYPES[path.extname(video.file).toLowerCase()] || 'application/octet-stream';
        const authorize = (): Promise<{ Authorization: string }> => bearer(token);
        const session = await beforePublishing(async () => sessionUrl(await axios.post(UPLOAD_URL, {
            snippet: {
                title: video.title.trim(), description: video.description || '',
                ...(video.tags?.length && { tags: video.tags }),
                ...(video.categoryId && { categoryId: video.categoryId }),
            },
            status: {
                // YouTube's own default is public.
                privacyStatus: video.privacy || 'private',
                ...(video.madeForKids !== undefined && { selfDeclaredMadeForKids: video.madeForKids }),
                ...(video.syntheticMedia && { containsSyntheticMedia: true }),
            },
        }, {
            params: { uploadType: 'resumable', part: 'snippet,status', ...(video.notifySubscribers === false && { notifySubscribers: false }) },
            headers: { ...await authorize(), 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Length': total, 'X-Upload-Content-Type': type },
            timeout: POST_TIMEOUT_MS, maxRedirects: 0,
        })));

        const send = async (body: Buffer | undefined, range: string): Promise<AxiosResponse> => axios.put(session, body, {
            headers: { ...await beforePublishing(authorize), 'Content-Range': range, 'Content-Length': body?.length || 0, ...(body && { 'Content-Type': type }) },
            timeout: uploadTimeout(body?.length || 0), maxRedirects: 0, maxBodyLength: Infinity, validateStatus: accepted,
        });
        const fd = await beforePublishing(() => fs.openSync(video.file, 'r'));
        let response: AxiosResponse | undefined;
        try {
            let offset = 0, failures = 0;
            while (response === undefined || response.status === 308) {
                if (control.cancelled?.()) throw markNotSent(new Error('The upload was cancelled. No video was created.'));
                control.progress?.(offset, total);
                const chunk = Buffer.alloc(Math.min(CHUNK, total - offset));
                const last = offset + chunk.length >= total;
                try {
                    if (!chunk.length || fs.readSync(fd, chunk, 0, chunk.length, offset) !== chunk.length) throw markNotSent(new Error('The video file changed during the upload.'));
                    response = await send(chunk, `bytes ${offset}-${offset + chunk.length - 1}/${total}`);
                } catch (error) {
                    // Refused, or the file changed: the video wasn't created.
                    if (deliveryState(error) === 'not_sent' && (!axios.isAxiosError(error) || error.response)) throw error;
                    for (;;) {
                        // Without the last part Google has no complete video.
                        if (++failures > RETRIES) throw last ? error : markNotSent(error);
                        await wait(2 ** failures * 1000);
                        try { response = await send(undefined, `bytes */${total}`); break; } catch { /* Ask again. */ }
                    }
                }
                if (response.status !== 308) break;
                let next = received(response);
                // Google has every byte and is still finishing the video: ask until it answers.
                while (next >= total) {
                    if (++failures > RETRIES) throw new Error('YouTube has the whole video but didn\'t confirm it; check YouTube Studio before trying again.');
                    await wait(2 ** failures * 1000);
                    response = await send(undefined, `bytes */${total}`);
                    if (response.status !== 308) break;
                    next = received(response);
                }
                if (response.status !== 308) break;
                if (next > offset) failures = 0;
                else if (++failures > RETRIES) throw markNotSent(new Error('YouTube stopped accepting the upload.'));
                offset = next;
            }
        } finally { fs.closeSync(fd); }

        control.progress?.(total, total);
        const data = response?.data as { id?: unknown; status?: { privacyStatus?: unknown } } | undefined;
        if (typeof data?.id !== 'string' || !data.id) throw new Error('YouTube returned no video ID; check YouTube Studio before trying again.');
        const result = { id: data.id, url: `https://www.youtube.com/watch?v=${encodeURIComponent(data.id)}`, privacy: typeof data.status?.privacyStatus === 'string' ? data.status.privacyStatus : video.privacy || 'private', warnings: [] as string[] };
        const receipt: PublicationReceipt = { id: result.id, url: result.url };
        report?.(receipt);
        Logger.info(`YouTube: video uploaded (id: ${result.id}, ${result.privacy})`);

        const afterwards = async (problem: string, run: () => Promise<void>): Promise<void> => {
            try { await run(); } catch (error) {
                result.warnings.push(`${problem}: ${reason(error)}`);
                Logger.warn(`YouTube: ${problem}:`, reason(error));
            }
        };
        const asked = video.privacy || 'private';
        if (result.privacy !== asked) result.warnings.push(`YouTube made the video ${result.privacy}, not ${asked}. Your channel's settings can cause this; change it in YouTube Studio.`);
        if (video.playlistId || video.newPlaylist?.trim()) await afterwards('The video may not be in the playlist', () => addToPlaylist(token, result.id, video));
        if (thumbnail) await afterwards('The thumbnail wasn\'t set', async () => {
            const ready = youTubeFormat(video.file).kind !== 'short' || await processed(token, result.id, wait);
            await setThumbnail(token, result.id, thumbnail, THUMBNAIL_TYPES[path.extname(video.thumbnail!).toLowerCase()], wait);
            if (!ready) result.warnings.push('YouTube may not show the Short\'s thumbnail, because DotShare couldn\'t confirm that the video was processed first. Check it in YouTube Studio.');
        });
        // The same receipt the observer already saved.
        if (result.warnings.length) receipt.warnings = result.warnings;
        return result;
    } catch (error) {
        const message = reason(error);
        Logger.error('Error uploading to YouTube:', message);
        // Google sends 403 for a used-up limit too; keep that from reading as a refused sign-in.
        const known = REASONS[googleReason(error) || ''] && deliveryState(error) === 'not_sent';
        throw failure(`Failed to upload to YouTube: ${message}`, known ? markNotSent(new Error(message)) : error);
    }
}
