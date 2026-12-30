import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import axios from 'axios';
import { failureMessage } from '../../agent/publisher';
import { deliveryState } from '../delivery';
import { describeYouTubeFormat, listYouTubePlaylists, uploadToYouTube, youTubeFormat, youTubeTagsLength } from '../youtube';
import { parseGoogleClient, refreshYouTubeToken, signInToYouTube, YOUTUBE_PLAYLIST_SCOPE, YOUTUBE_SCOPE, youTubeTokens } from '../youtube-auth';

jest.mock('../../utils/Logger', () => ({ Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const MB = 1024 * 1024;
let directory: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-youtube-')); });
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(directory, { recursive: true, force: true }); });
const video = (bytes = 64) => { const file = path.join(directory, 'demo.mp4'); fs.writeFileSync(file, Buffer.alloc(bytes, 1)); return file; };
const noWait = async (): Promise<void> => undefined;
const token = async (): Promise<string> => 'access';
const SESSION = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=1';
const done = { status: 200, headers: {}, data: { id: 'vid-1', status: { privacyStatus: 'private' } } };
const more = (bytes: number) => ({ status: 308, headers: bytes ? { range: `bytes=0-${bytes - 1}` } : {}, data: '' });
const refused = (status: number, data?: unknown) => Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data } });
const dropped = () => Object.assign(new Error('socket hang up'), { isAxiosError: true, code: 'ECONNRESET' });

const box = (type: string, ...content: Buffer[]) => { const body = Buffer.concat(content), head = Buffer.alloc(8); head.writeUInt32BE(body.length + 8); head.write(type, 4, 'latin1'); return Buffer.concat([head, body]); };
/** The headers of an MP4 with this size and length. */
const clip = (width: number, height: number, seconds?: number, version = 0): Buffer => {
    const tkhd = Buffer.alloc(84); tkhd.writeInt32BE(0x10000, 40); tkhd.writeInt32BE(0x10000, 56); tkhd.writeUInt32BE(width * 65536, 76); tkhd.writeUInt32BE(height * 65536, 80);
    const mvhd = Buffer.alloc(112); mvhd[0] = version;
    if (version) { mvhd.writeUInt32BE(1000, 20); mvhd.writeBigUInt64BE(BigInt((seconds || 0) * 1000), 24); } else { mvhd.writeUInt32BE(1000, 12); mvhd.writeUInt32BE((seconds || 0) * 1000, 16); }
    return Buffer.concat([box('ftyp', Buffer.from('isom')), box('mdat', Buffer.alloc(32)), box('moov', box('mvhd', mvhd), box('trak', box('tkhd', tkhd)))]);
};

describe('upload', () => {
    let post: jest.SpyInstance, put: jest.SpyInstance;
    beforeEach(() => {
        post = jest.spyOn(axios, 'post').mockResolvedValue({ status: 200, headers: { location: SESSION }, data: '' });
        put = jest.spyOn(axios, 'put').mockResolvedValue(done);
    });
    const ranges = () => put.mock.calls.map(([, , config]) => config.headers['Content-Range']);

    it('explains a used-up daily limit without blaming the sign-in', async () => {
        post.mockRejectedValue(refused(403, { error: { errors: [{ reason: 'quotaExceeded' }] } }));
        const error = await uploadToYouTube(token, { file: video(), title: 'Demo' }, undefined, noWait).catch((e: unknown) => e);
        const message = failureMessage(error, 'not_sent', 0, 1);
        expect(deliveryState(error)).toBe('not_sent');
        expect(message).toContain('try again tomorrow');
        expect(message).not.toContain('reconnect');
    });

    it('refuses a description over 5000 bytes before anything is sent', async () => {
        await expect(uploadToYouTube(token, { file: video(), title: 'Demo', description: 'م'.repeat(2501) }, undefined, noWait)).rejects.toThrow('5000 bytes');
        expect(post).not.toHaveBeenCalled();
    });

    it('is private unless asked, and says it is synthetic only when the user did', async () => {
        const report = jest.fn();
        await uploadToYouTube(token, { file: video(), title: ' Demo ', description: 'Text' }, report, noWait);
        const [url, body, config] = post.mock.calls[0];
        expect(url).toBe('https://www.googleapis.com/upload/youtube/v3/videos');
        expect(body).toEqual({ snippet: { title: 'Demo', description: 'Text' }, status: { privacyStatus: 'private' } });
        expect(config.params).toEqual({ uploadType: 'resumable', part: 'snippet,status' });
        expect(report).toHaveBeenCalledWith({ id: 'vid-1', url: 'https://www.youtube.com/watch?v=vid-1' });

        await uploadToYouTube(token, { file: video(), title: 'Demo', tags: ['a'], privacy: 'public', madeForKids: false, notifySubscribers: false, syntheticMedia: true, categoryId: '28' }, undefined, noWait);
        expect(post.mock.calls[1][1]).toEqual({ snippet: { title: 'Demo', description: '', tags: ['a'], categoryId: '28' }, status: { privacyStatus: 'public', selfDeclaredMadeForKids: false, containsSyntheticMedia: true } });
        expect(post.mock.calls[1][2].params.notifySubscribers).toBe(false);
    });

    it('sends the video in parts and continues from what Google has', async () => {
        put.mockResolvedValueOnce(more(8 * MB)).mockResolvedValueOnce(more(8 * MB + 256 * 1024)).mockResolvedValueOnce(done);
        await uploadToYouTube(token, { file: video(9 * MB), title: 'Demo' }, undefined, noWait);
        expect(ranges()).toEqual([`bytes 0-${8 * MB - 1}/${9 * MB}`, `bytes ${8 * MB}-${9 * MB - 1}/${9 * MB}`, `bytes ${8 * MB + 256 * 1024}-${9 * MB - 1}/${9 * MB}`]);
    });

    it('asks Google what arrived after a dropped connection instead of uploading twice', async () => {
        put.mockRejectedValueOnce(dropped()).mockResolvedValueOnce(done);
        await expect(uploadToYouTube(token, { file: video(), title: 'Demo' }, undefined, noWait)).resolves.toMatchObject({ id: 'vid-1' });
        expect(ranges()).toEqual(['bytes 0-63/64', 'bytes */64']);
    });

    it('is uncertain only when the last part may have arrived', async () => {
        const outcome = (file: string) => uploadToYouTube(token, { file, title: 'Demo' }, undefined, noWait).catch((error: unknown) => error);
        put.mockRejectedValue(dropped());
        expect(deliveryState(await outcome(video(64)))).toBe('unknown');
        expect(deliveryState(await outcome(video(9 * MB)))).toBe('not_sent');
        put.mockRejectedValue(refused(400));
        expect(deliveryState(await outcome(video(64)))).toBe('not_sent');
    });

    it('explains Google\'s refusals plainly, and that nothing was posted', async () => {
        post.mockRejectedValue(refused(403, { error: { message: 'raw', errors: [{ reason: 'quotaExceeded' }] } }));
        const error = await uploadToYouTube(token, { file: video(), title: 'Demo' }, undefined, noWait).catch((e: unknown) => e as Error);
        expect((error as Error).message).toContain('daily YouTube upload limit');
        expect(deliveryState(error)).toBe('not_sent');
    });

    it('never sends the token or the video anywhere but Google', async () => {
        for (const location of ['https://evil.example/upload', 'http://www.googleapis.com/x', 'https://googleapis.com.evil.example/x', undefined]) {
            post.mockResolvedValue({ status: 200, headers: { location }, data: '' });
            await expect(uploadToYouTube(token, { file: video(), title: 'Demo' }, undefined, noWait)).rejects.toThrow('Failed to upload to YouTube');
        }
        expect(put).not.toHaveBeenCalled();
    });

    const png = (name = 'cover.png') => { const file = path.join(directory, name); fs.writeFileSync(file, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])); return file; };
    const extras = () => post.mock.calls.slice(1).map(([url, body, config]) => ({ url: String(url).replace('https://www.googleapis.com', ''), body, params: config.params }));

    it('sets the thumbnail and adds the video to a playlist after the upload', async () => {
        const report = jest.fn(() => { expect(post).toHaveBeenCalledTimes(1); });
        const result = await uploadToYouTube(token, { file: video(), title: 'Demo', thumbnail: png(), playlistId: 'PL1' }, report, noWait);
        expect(result.warnings).toEqual([]);
        expect(report).toHaveBeenCalledTimes(1);
        expect(extras()).toEqual([
            { url: '/youtube/v3/playlistItems', body: { snippet: { playlistId: 'PL1', resourceId: { kind: 'youtube#video', videoId: 'vid-1' } } }, params: { part: 'snippet' } },
            { url: '/upload/youtube/v3/thumbnails/set', body: expect.any(Buffer), params: { videoId: 'vid-1', uploadType: 'media' } },
        ]);
        expect(post.mock.calls[2][2].headers['Content-Type']).toBe('image/png');
    });

    it('creates a new playlist with the video\'s privacy', async () => {
        post.mockResolvedValueOnce({ status: 200, headers: { location: SESSION }, data: '' }).mockResolvedValueOnce({ data: { id: 'PL9' } }).mockResolvedValueOnce({ data: {} });
        await uploadToYouTube(token, { file: video(), title: 'Demo', privacy: 'unlisted', newPlaylist: ' Demos ' }, undefined, noWait);
        expect(extras()[0]).toMatchObject({ url: '/youtube/v3/playlists', body: { snippet: { title: 'Demos' }, status: { privacyStatus: 'unlisted' } } });
        expect(extras()[1].body.snippet.playlistId).toBe('PL9');
    });

    it('still publishes when the thumbnail or playlist fails, and says what is missing', async () => {
        const started = { status: 200, headers: { location: SESSION }, data: '' };
        const receipts: { warnings?: string[] }[] = [];
        post.mockResolvedValueOnce(started).mockRejectedValueOnce(dropped()).mockRejectedValueOnce(refused(403, { error: { message: 'raw', errors: [{ reason: 'forbidden' }] } }));
        const result = await uploadToYouTube(token, { file: video(), title: 'Demo', thumbnail: png(), playlistId: 'PL1' }, receipt => { receipts.push(receipt); }, noWait);
        expect(result.id).toBe('vid-1');
        expect(result.warnings).toEqual([expect.stringContaining('may not be in the playlist'), expect.stringContaining('youtube.com/verify')]);
        expect(receipts[0].warnings).toBe(result.warnings);
        expect(post).toHaveBeenCalledTimes(3); // Adding to a playlist is never repeated.

        post.mockClear().mockResolvedValueOnce(started).mockRejectedValueOnce(refused(404)).mockRejectedValueOnce(dropped()).mockResolvedValueOnce({ data: {} });
        expect((await uploadToYouTube(token, { file: video(), title: 'Demo', thumbnail: png() }, undefined, noWait)).warnings).toEqual([]);
        post.mockResolvedValueOnce(started).mockRejectedValueOnce(refused(403, { error: { errors: [{ reason: 'quotaExceeded' }] } }));
        expect((await uploadToYouTube(token, { file: video(), title: 'Demo', thumbnail: png() }, undefined, noWait)).warnings[0]).toContain('used up');
    });

    it('sends a Short\'s thumbnail only once the video is processed', async () => {
        const short = path.join(directory, 'short.mp4'); fs.writeFileSync(short, clip(1080, 1920, 20));
        const status = (processingStatus: string) => ({ data: { items: [{ processingDetails: { processingStatus } }] } });
        const get = jest.spyOn(axios, 'get').mockResolvedValueOnce(status('processing')).mockRejectedValueOnce(dropped()).mockImplementationOnce(async () => { expect(post).toHaveBeenCalledTimes(1); return status('succeeded'); });
        const upload = () => uploadToYouTube(token, { file: short, title: 'Demo', thumbnail: png() }, undefined, noWait);
        expect((await upload()).warnings).toEqual([]);
        expect(get.mock.calls[0][1]!.params).toEqual({ part: 'processingDetails', id: 'vid-1' });
        expect(post).toHaveBeenCalledTimes(2);

        // Upload-only permission can't read the status: it still sends the image, and says so.
        const waits: number[] = [];
        get.mockReset().mockRejectedValue(refused(403));
        const result = await uploadToYouTube(token, { file: short, title: 'Demo', thumbnail: png() }, undefined, async ms => { waits.push(ms); });
        expect(waits).toEqual([60_000]);
        expect(result.warnings).toEqual([expect.stringContaining('Check it in YouTube Studio')]);
        expect(post).toHaveBeenCalledTimes(4);
        // A video that never finishes doesn't hold the upload forever.
        get.mockReset().mockResolvedValue(status('processing'));
        expect((await upload()).warnings).toHaveLength(1);
        expect(get).toHaveBeenCalledTimes(36);
    });

    it('says when YouTube used another privacy', async () => {
        const upload = (privacy: 'public' | 'private') => uploadToYouTube(token, { file: video(), title: 'Demo', privacy }, undefined, noWait);
        expect((await upload('public')).warnings).toEqual([expect.stringContaining('private, not public')]);
        expect((await upload('private')).warnings).toEqual([]);
    });

    it('reports progress, and cancelling before the last part creates no video', async () => {
        put.mockResolvedValueOnce(more(8 * MB)).mockResolvedValueOnce(done);
        const seen: number[] = [];
        await uploadToYouTube(token, { file: video(9 * MB), title: 'Demo' }, undefined, noWait, { progress: sent => seen.push(sent) });
        expect(seen).toEqual([0, 8 * MB, 9 * MB]);

        put.mockClear().mockResolvedValueOnce(more(8 * MB));
        const error = await uploadToYouTube(token, { file: video(9 * MB), title: 'Demo' }, undefined, noWait, { cancelled: () => put.mock.calls.length > 0 }).catch((e: unknown) => e as Error);
        expect((error as Error).message).toContain('cancelled');
        expect(deliveryState(error)).toBe('not_sent');
        expect(put).toHaveBeenCalledTimes(1);
    });

    it('waits for YouTube when it has every byte, and never calls that "not sent"', async () => {
        put.mockResolvedValueOnce(more(64)).mockResolvedValueOnce(more(64)).mockResolvedValueOnce(done);
        await expect(uploadToYouTube(token, { file: video(), title: 'Demo' }, undefined, noWait)).resolves.toMatchObject({ id: 'vid-1' });
        expect(ranges()).toEqual(['bytes 0-63/64', 'bytes */64', 'bytes */64']);
        put.mockResolvedValue(more(64));
        const error = await uploadToYouTube(token, { file: video(), title: 'Demo' }, undefined, noWait).catch((e: unknown) => e as Error);
        expect((error as Error).message).toContain('check YouTube Studio');
        expect(deliveryState(error)).toBe('unknown');
    });

    it('checks the thumbnail before uploading anything', async () => {
        const text = path.join(directory, 'fake.png'); fs.writeFileSync(text, 'not an image');
        const error = await uploadToYouTube(token, { file: video(), title: 'Demo', thumbnail: text }, undefined, noWait).catch((e: unknown) => e as Error);
        expect((error as Error).message).toContain('JPEG or PNG');
        expect(deliveryState(error)).toBe('not_sent');
        expect(post).not.toHaveBeenCalled();
    });

    it('lists every page of playlists, and explains a missing permission', async () => {
        const item = (id: string) => ({ id, snippet: { title: `List ${id}` }, status: { privacyStatus: 'public' }, contentDetails: { itemCount: 2 } });
        const get = jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: { nextPageToken: 'p2', items: [item('a')] } }).mockResolvedValueOnce({ data: { items: [item('b')] } });
        expect(await listYouTubePlaylists(token)).toEqual([{ id: 'a', title: 'List a', privacy: 'public', videos: 2 }, { id: 'b', title: 'List b', privacy: 'public', videos: 2 }]);
        expect(get.mock.calls[1][1]!.params).toMatchObject({ mine: true, pageToken: 'p2' });
        get.mockRejectedValueOnce(refused(403, { error: { errors: [{ reason: 'insufficientPermissions' }] } }));
        await expect(listYouTubePlaylists(token)).rejects.toThrow('allow playlists');
    });

    it('counts tags as YouTube does', () => { expect(youTubeTagsLength(['a', 'two words'])).toBe(1 + 11 + 1); expect(youTubeTagsLength([])).toBe(0); });
});

describe('Short or regular video', () => {
    const movie = (width: number, height: number, seconds?: number, version = 0) => {
        const file = path.join(directory, 'format.mp4');
        fs.writeFileSync(file, clip(width, height, seconds, version));
        return youTubeFormat(file);
    };
    it.each([
        ['vertical', 1080, 1920, 45, 'short'], ['square', 1080, 1080, 60, 'short'], ['exactly three minutes', 1080, 1920, 180, 'short'],
        ['vertical but too long', 1080, 1920, 181, 'video'], ['horizontal', 1920, 1080, 20, 'video'],
    ])('%s', (_name, width, height, seconds, kind) => {
        expect(movie(width, height, seconds)).toEqual({ width, height, seconds, kind });
        expect(movie(width, height, seconds, 1).kind).toBe(kind);
    });
    it('does not guess when the file does not say', () => {
        expect(movie(1080, 1920)).toEqual({ width: 1080, height: 1920, seconds: undefined, kind: undefined });
        expect(movie(1920, 1080).kind).toBe('video');
        expect(youTubeFormat(video())).toEqual({});
        expect(describeYouTubeFormat({})).toContain("can't tell");
        expect(describeYouTubeFormat(movie(1080, 1920, 65))).toBe('YouTube will show it as a Short (1080x1920, 1:05).');
    });
});

describe('sign-in', () => {
    const client = { id: '1-a.apps.googleusercontent.com', secret: 's' };
    const get = (url: string) => new Promise<number>(resolve => http.get(url, { agent: false }, res => { res.resume(); resolve(res.statusCode!); }));
    const granted = { access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 3600, scope: YOUTUBE_SCOPE };

    it('asks only for uploads, and accepts only its own answer', async () => {
        const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: granted });
        const { token: result } = await signInToYouTube({ client, openBrowser: async url => {
            const query = new URL(url).searchParams;
            expect(new URL(url).origin).toBe('https://accounts.google.com');
            expect(query.get('scope')).toBe(YOUTUBE_SCOPE);
            expect(query.get('code_challenge_method')).toBe('S256');
            expect(url).not.toContain('client_secret');
            const redirect = query.get('redirect_uri')!;
            expect(await get(`${redirect}/?code=stolen&state=wrong`)).toBe(404);
            expect(await get(`${redirect}/?error=access_denied`)).toBe(404);
            expect(await get(`${redirect}/?code=good&state=${query.get('state')}`)).toBe(200);
        } });
        expect(result).toMatchObject({ accessToken: 'access-1', refreshToken: 'refresh-1' });
        expect(result.expiresAt).toBeGreaterThan(Date.now() / 1000 + 3500);
        const sent = post.mock.calls[0][1] as URLSearchParams;
        expect(post.mock.calls[0][0]).toBe('https://oauth2.googleapis.com/token');
        expect(Object.fromEntries(sent)).toMatchObject({ code: 'good', client_id: client.id, client_secret: 's', grant_type: 'authorization_code' });
        expect(sent.get('code_verifier')).toHaveLength(64);
    });

    it('stops when the user refuses or unticks the permission', async () => {
        const answer = (query: string) => signInToYouTube({ client, openBrowser: url => { const q = new URL(url).searchParams; void get(`${q.get('redirect_uri')}/?${query}&state=${q.get('state')}`); } });
        await expect(answer('error=access_denied')).rejects.toThrow('cancelled or not allowed');
        jest.spyOn(axios, 'post').mockResolvedValue({ data: { ...granted, scope: 'openid' } });
        await expect(answer('code=c')).rejects.toThrow('left unticked');
        await expect(signInToYouTube({ openBrowser: jest.fn() })).rejects.toThrow('no Google client yet');
    });

    it('asks for playlists only when wanted, and notices when the user unticks them', async () => {
        const connect = (scope: string) => {
            jest.spyOn(axios, 'post').mockResolvedValue({ data: { ...granted, scope } });
            return signInToYouTube({ client, playlists: true, openBrowser: url => { const q = new URL(url).searchParams; expect(q.get('scope')).toBe(`${YOUTUBE_SCOPE} ${YOUTUBE_PLAYLIST_SCOPE}`); void get(`${q.get('redirect_uri')}/?code=c&state=${q.get('state')}`); } });
        };
        expect((await connect(`${YOUTUBE_PLAYLIST_SCOPE} ${YOUTUBE_SCOPE}`)).playlists).toBe(true);
        expect((await connect(YOUTUBE_SCOPE)).playlists).toBe(false);
        await expect(connect(YOUTUBE_PLAYLIST_SCOPE)).rejects.toThrow('left unticked');
    });

    it('reads only a "Desktop app" client file', () => {
        expect(parseGoogleClient(JSON.stringify({ installed: { client_id: client.id, client_secret: 's' } }))).toEqual(client);
        expect(() => parseGoogleClient(JSON.stringify({ web: { client_id: client.id } }))).toThrow('Web application');
        for (const bad of ['nope', 'null', '{}', '{"installed":{"client_id":"evil.example"}}']) expect(() => parseGoogleClient(bad)).toThrow('Google client file');
    });

    it('refreshes a token only when it is about to end', async () => {
        const now = Math.floor(Date.now() / 1000);
        const refresh = jest.fn(async () => ({ accessToken: 'new', expiresAt: now + 3600 }));
        const source = youTubeTokens({ refreshToken: 'r', accessToken: 'old', expiresAt: now + 60, client }, refresh);
        expect([await source(), await source()]).toEqual(['new', 'new']);
        expect(refresh).toHaveBeenCalledTimes(1);
        jest.spyOn(axios, 'post').mockRejectedValue(refused(400, { error: 'invalid_grant' }));
        await expect(refreshYouTubeToken('r', client)).rejects.toThrow('expired or was removed');
    });
});
