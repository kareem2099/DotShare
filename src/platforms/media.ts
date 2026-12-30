import * as fs from 'fs';
import * as path from 'path';
import { PLATFORM_CONFIGS } from './platform-config';

export type MediaKind = 'image' | 'gif' | 'video';
const MB = 1024 * 1024;
/** Largest video each platform takes from DotShare. Bluesky's is for a single upload request; its app sends larger files in parts. */
export const VIDEO_LIMITS: Partial<Record<string, number>> = { x: 512 * MB, linkedin: 200 * MB, mastodon: 99 * MB, bluesky: 95 * MB, telegram: 50 * MB, discord: 10 * MB, youtube: 2048 * MB };
export const GIF_LIMITS: Partial<Record<string, number>> = { x: 15 * MB, mastodon: 16 * MB, telegram: 50 * MB, discord: 10 * MB };
/** Largest image: X and Bluesky set their own limit; DotShare uses 8 MB elsewhere. */
export const imageLimit = (platform: string): number => platform === 'bluesky' ? 2_000_000 : platform === 'x' ? 5 * MB : 8 * MB;
const WEBP_PLATFORMS = ['bluesky', 'mastodon', 'discord'];
/** Platforms where a video or GIF must be the post's only media. */
const ONE_MOVING_FILE = ['x', 'mastodon', 'bluesky', 'linkedin'];
export const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm'];

export const hasVideoExtension = (file: string): boolean => VIDEO_EXTENSIONS.includes(path.extname(file).toLowerCase());

/** What a local file really is, from its first bytes and a matching extension; undefined if unsupported. */
export function mediaKind(file: string): MediaKind | undefined {
    const header = Buffer.alloc(12);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, header, 0, 12, 0); } finally { fs.closeSync(fd); }
    const ext = path.extname(file).toLowerCase();
    if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff && ['.jpg', '.jpeg'].includes(ext)) return 'image';
    if (header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && ext === '.png') return 'image';
    if (header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP' && ext === '.webp') return 'image';
    if (header.toString('ascii', 0, 4) === 'GIF8' && ext === '.gif') return 'gif';
    if (header.toString('ascii', 4, 8) === 'ftyp' && ['.mp4', '.mov'].includes(ext)) return 'video';
    if (header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) && ext === '.webm') return 'video';
    return undefined;
}

/** Throws when the platform doesn't take this file. */
export function assertFile(platform: string, file: string, kind: MediaKind): void {
    const label = PLATFORM_CONFIGS[platform]?.name || platform;
    const size = fs.statSync(file).size;
    const extension = path.extname(file).toLowerCase();
    if (platform === 'youtube' && kind !== 'video') throw new Error('YouTube takes a video, not images or GIFs. Use MP4, MOV or WebM.');
    if (kind === 'image') {
        if (extension === '.webp' && !WEBP_PLATFORMS.includes(platform)) throw new Error(`${label} doesn't accept WebP. Use PNG or JPEG.`);
        const maximum = imageLimit(platform);
        if (size > maximum) throw new Error(`Image must be at most ${maximum} bytes on ${label}.`);
        return;
    }
    const maximum = (kind === 'gif' ? GIF_LIMITS : VIDEO_LIMITS)[platform];
    if (!maximum) throw new Error(`${label} posts from DotShare don't support ${kind === 'gif' ? 'GIFs' : 'videos'} yet.`);
    if (extension === '.webm' && !['mastodon', 'discord', 'youtube'].includes(platform)) throw new Error(`${label} doesn't accept WebM. Use MP4 or MOV.`);
    if (size > maximum) throw new Error(`${kind === 'gif' ? 'GIF' : 'Video'} must be at most ${Math.floor(maximum / MB)} MB on ${label}.`);
}

/** Throws when the platform can't show these files together in one post. */
export function assertMediaMix(platform: string, files: string[]): void {
    if (files.length < 2) return;
    const kinds = files.map(mediaKind);
    if (ONE_MOVING_FILE.includes(platform) && (kinds.includes('gif') || kinds.includes('video'))) {
        throw new Error(`${PLATFORM_CONFIGS[platform]?.name || platform} allows one video or GIF per post, without other media.`);
    }
    if (platform === 'telegram' && kinds.includes('gif')) throw new Error("Telegram can't put a GIF in an album. Send the GIF on its own.");
}

/** Checks a post's local files before anything is uploaded. */
export function assertMedia(platform: string, files: string[]): void {
    for (const file of files) {
        const kind = mediaKind(file);
        if (!kind) throw new Error(`${path.basename(file)} isn't a file DotShare can post. Use PNG, JPEG, GIF, MP4 or MOV.`);
        assertFile(platform, file, kind);
    }
    assertMediaMix(platform, files);
}

/** Largest `moov` box read for the dimensions; real ones are far smaller. */
const MAX_MOOV_BYTES = 32 * MB;

/** Display width and height of an MP4 or MOV, from its track header; undefined when they can't be read. */
export function videoDimensions(file: string): { width: number; height: number } | undefined {
    const moov = readMoov(file);
    return moov && trackSize(moov);
}

/** Size and length of an MP4 or MOV. `seconds` is missing when the file doesn't state its length. */
export function videoInfo(file: string): { width: number; height: number; seconds?: number } | undefined {
    const moov = readMoov(file);
    const size = moov && trackSize(moov);
    return size && { ...size, seconds: movieSeconds(boxes(moov, 'mvhd')[0]) };
}

const trackSize = (moov: Buffer): { width: number; height: number } | undefined => boxes(moov, 'trak').map(trak => trackDimensions(boxes(trak, 'tkhd')[0])).find(Boolean);

function movieSeconds(mvhd?: Buffer): number | undefined {
    // Version 1 headers hold 64-bit times.
    const long = mvhd?.[0] === 1;
    if (!mvhd || mvhd.length < (long ? 32 : 20)) return undefined;
    const scale = mvhd.readUInt32BE(long ? 20 : 12);
    const duration = long ? Number(mvhd.readBigUInt64BE(24)) : mvhd.readUInt32BE(16);
    // All ones means unknown; recordings saved in fragments say 0.
    return scale && duration && duration < (long ? Number.MAX_SAFE_INTEGER : 0xffffffff) ? duration / scale : undefined;
}

/** The `moov` box, which describes the video; it can be before or after the picture data. */
function readMoov(file: string): Buffer | undefined {
    const fd = fs.openSync(file, 'r');
    try {
        const total = fs.fstatSync(fd).size;
        const header = Buffer.alloc(16);
        for (let offset = 0; offset + 8 <= total;) {
            fs.readSync(fd, header, 0, 16, offset);
            let size = header.readUInt32BE(0);
            let start = 8;
            if (size === 1) { size = Number(header.readBigUInt64BE(8)); start = 16; }
            else if (size === 0) size = total - offset;
            if (size < start || offset + size > total) return undefined;
            if (header.toString('latin1', 4, 8) === 'moov') {
                if (size > MAX_MOOV_BYTES) return undefined;
                const moov = Buffer.alloc(size - start);
                fs.readSync(fd, moov, 0, moov.length, offset + start);
                return moov;
            }
            offset += size;
        }
        return undefined;
    } catch {
        return undefined;
    } finally {
        fs.closeSync(fd);
    }
}

/** The contents of each direct child box of this type. */
function boxes(parent: Buffer, type: string): Buffer[] {
    const found: Buffer[] = [];
    for (let offset = 0; offset + 8 <= parent.length;) {
        const size = parent.readUInt32BE(offset);
        if (size < 8 || offset + size > parent.length) break;
        if (parent.toString('latin1', offset + 4, offset + 8) === type) found.push(parent.subarray(offset + 8, offset + size));
        offset += size;
    }
    return found;
}

function trackDimensions(tkhd?: Buffer): { width: number; height: number } | undefined {
    if (!tkhd) return undefined;
    // Version 1 headers hold 64-bit times, so the matrix starts later.
    const matrix = tkhd[0] === 1 ? 52 : 40;
    if (tkhd.length < matrix + 44) return undefined;
    const width = tkhd.readUInt32BE(matrix + 36) >>> 16;
    const height = tkhd.readUInt32BE(matrix + 40) >>> 16;
    if (!width || !height) return undefined;
    // Phones store portrait video as landscape with a quarter turn.
    const turned = tkhd.readInt32BE(matrix) === 0 && tkhd.readInt32BE(matrix + 16) === 0;
    return turned ? { width: height, height: width } : { width, height };
}
