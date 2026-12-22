import axios from 'axios';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { shareToBlueSky } from '../bluesky';
import { deliveryState } from '../delivery';
import { videoDimensions } from '../media';

jest.mock('axios');
jest.mock('../../utils/Logger', () => ({ Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
const http = jest.mocked(axios);

const box = (type: string, ...content: Buffer[]) => {
    const body = Buffer.concat(content);
    const header = Buffer.alloc(8);
    header.writeUInt32BE(body.length + 8, 0);
    header.write(type, 4, 'latin1');
    return Buffer.concat([header, body]);
};
/** Version 0 track header: matrix at 40, width and height (16.16) at 76 and 80. */
const track = (width: number, height: number, turned = false) => {
    const tkhd = Buffer.alloc(84);
    if (turned) { tkhd.writeInt32BE(0x10000, 44); tkhd.writeInt32BE(-0x10000, 52); }
    else { tkhd.writeInt32BE(0x10000, 40); tkhd.writeInt32BE(0x10000, 56); }
    tkhd.writeUInt32BE(width * 65536, 76);
    tkhd.writeUInt32BE(height * 65536, 80);
    return box('trak', box('tkhd', tkhd));
};
const movie = (...tracks: Buffer[]) => Buffer.concat([box('ftyp', Buffer.from('isom0000')), box('mdat', Buffer.alloc(32)), box('moov', ...tracks)]);

const blob = { $type: 'blob', ref: { $link: 'video' }, mimeType: 'video/mp4', size: 9 };
const session = { accessJwt: 'session-token', refreshJwt: 'refresh', did: 'did:plc:me', didDoc: { service: [{ id: '#atproto_pds', serviceEndpoint: 'https://shimeji.us-east.host.bsky.network' }] } };
let dir: string;
let video: string;
let jobs: unknown[];
let upload: unknown;

const posted = () => http.post.mock.calls.filter(call => String(call[0]).endsWith('createRecord'));

beforeEach(() => {
    jest.resetAllMocks();
    jest.spyOn(global, 'setTimeout').mockImplementation(((run: () => void) => { run(); return 0; }) as never);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-bluesky-video-'));
    video = path.join(dir, 'my private name.mp4');
    fs.writeFileSync(video, movie(track(1280, 720)));
    upload = { did: 'did:plc:me', jobId: 'job-1', state: 'JOB_STATE_CREATED' };
    jobs = [{ jobStatus: { jobId: 'job-1', state: 'JOB_STATE_ENCODING' } }, { jobStatus: { jobId: 'job-1', state: 'JOB_STATE_COMPLETED', blob } }];
    http.isAxiosError.mockImplementation(((error: { response?: unknown }) => !!error?.response) as never);
    http.get.mockImplementation(async url => {
        if (String(url).endsWith('getServiceAuth')) return { data: { token: 'service-token' } };
        const next = jobs.shift();
        if (next instanceof Error) throw next;
        return { data: next };
    });
    http.post.mockImplementation(async url => {
        if (String(url).endsWith('createSession')) return { data: session };
        if (String(url).endsWith('uploadVideo')) { if (upload instanceof Error) throw upload; return { data: upload }; }
        if (String(url).endsWith('createRecord')) return { data: { uri: 'at://did:plc:me/app.bsky.feed.post/1', cid: 'cid' } };
        throw new Error(`Unexpected ${url}`);
    });
});
afterEach(() => { jest.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

it('uploads the video, waits for processing, then posts it', async () => {
    await shareToBlueSky('me', 'secret', { text: 'Demo', media: [video] });
    expect(http.get.mock.calls[0][1]).toMatchObject({
        params: { aud: 'did:web:shimeji.us-east.host.bsky.network', lxm: 'com.atproto.repo.uploadBlob', exp: expect.any(Number) },
        headers: { Authorization: 'Bearer session-token' },
    });
    expect(Number.isInteger((http.get.mock.calls[0][1]!.params as { exp: number }).exp)).toBe(true);
    const sent = http.post.mock.calls.find(call => String(call[0]).endsWith('uploadVideo'))!;
    expect(sent[2]).toMatchObject({ params: { did: 'did:plc:me' }, headers: { Authorization: 'Bearer service-token', 'Content-Type': 'video/mp4' } });
    expect(JSON.stringify(sent[2])).not.toContain('private name');
    expect(jobs).toHaveLength(0);
    expect((posted()[0][1] as { record: unknown }).record).toMatchObject({ embed: { $type: 'app.bsky.embed.video', video: blob, aspectRatio: { width: 1280, height: 720 } } });
});

it('reuses a video Bluesky already has', async () => {
    upload = { jobId: 'job-0', error: 'already_exists', state: 'JOB_STATE_COMPLETED' };
    jobs = [{ jobStatus: { jobId: 'job-0', state: 'JOB_STATE_COMPLETED', error: 'already_exists', blob } }];
    await shareToBlueSky('me', 'secret', { text: 'Demo', media: [video] });
    expect(posted()).toHaveLength(1);
});

it('asks again after a temporary status error', async () => {
    jobs.unshift(Object.assign(new Error('bad gateway'), { response: { status: 502 } }));
    await shareToBlueSky('me', 'secret', { text: 'Demo', media: [video] });
    expect(posted()).toHaveLength(1);
});

it.each([
    ['processing fails', () => { jobs = [{ jobStatus: { jobId: 'job-1', state: 'JOB_STATE_FAILED', error: 'too long' } }]; }, 'too long'],
    ['the upload is refused', () => { upload = Object.assign(new Error('401'), { response: { status: 401, data: { error: 'unconfirmed_email' } } }); }, 'unconfirmed_email'],
])('posts nothing when %s, and says why', async (_name, arrange, reason) => {
    arrange();
    const error = await shareToBlueSky('me', 'secret', { text: 'Demo', media: [video] }).catch(e => e);
    expect(error.message).toContain(reason);
    expect(deliveryState(error)).toBe('not_sent');
    expect(posted()).toHaveLength(0);
});

it('refuses a video next to an image before uploading either', async () => {
    const image = path.join(dir, 'a.png');
    fs.writeFileSync(image, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]));
    await expect(shareToBlueSky('me', 'secret', { text: 'Demo', media: [image, video] })).rejects.toThrow('one video or GIF');
    expect(http.post.mock.calls.every(call => String(call[0]).endsWith('createSession'))).toBe(true);
});

describe('videoDimensions', () => {
    const read = (content: Buffer) => { fs.writeFileSync(video, content); return videoDimensions(video); };
    it('skips the sound track and turns phone videos upright', () => {
        expect(read(movie(track(0, 0), track(1920, 1080)))).toEqual({ width: 1920, height: 1080 });
        expect(read(movie(track(1920, 1080, true)))).toEqual({ width: 1080, height: 1920 });
    });
    it('gives nothing for a damaged file instead of failing', () => {
        expect(read(movie(track(1920, 1080)).subarray(0, 60))).toBeUndefined();
        expect(read(Buffer.from('ftyp'))).toBeUndefined();
        expect(read(Buffer.alloc(64))).toBeUndefined();
    });
});
