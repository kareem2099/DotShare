import axios from 'axios';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { deliveryState } from '../delivery';
import { shareToLinkedIn } from '../linkedin';

jest.mock('axios');
jest.mock('../../utils/Logger');
const http = jest.mocked(axios);

// Real URNs never say what the file is, for images or videos.
const VIDEO_ASSET = 'urn:li:digitalmediaAsset:C5605AQHAq1EzmbDx4A';
const IMAGE_ASSET = 'urn:li:digitalmediaAsset:C5522AQGTYER3k3ByHQ';

let directory: string;
let asset: string;
let statuses: (string | { status: number })[];
beforeEach(() => {
    jest.resetAllMocks(); jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-linkedin-video-'));
    asset = VIDEO_ASSET;
    statuses = ['AVAILABLE'];
    http.isAxiosError.mockImplementation((error: unknown) => Boolean(error && typeof error === 'object' && 'isAxiosError' in error));
    http.get.mockImplementation(async url => {
        if (String(url).endsWith('/userinfo')) return { data: { sub: 'member123' } };
        const next = statuses.length > 1 ? statuses.shift() : statuses[0];
        if (typeof next === 'object') throw { isAxiosError: true, response: next };
        return { data: { recipes: [{ recipe: 'urn:li:digitalmediaRecipe:feedshare-video', status: next }] } };
    });
    http.post.mockImplementation(async url => String(url).includes('registerUpload')
        ? { data: { value: { uploadMechanism: { 'com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest': { uploadUrl: 'https://api.linkedin.com/mediaUpload/1' } }, asset } } }
        : { headers: { 'x-restli-id': 'urn:li:share:1' }, data: {} });
    http.put.mockResolvedValue({ status: 201 });
});
afterEach(() => { jest.useRealTimers(); fs.rmSync(directory, { recursive: true, force: true }); });

const file = (name: string) => { const target = path.join(directory, name); fs.writeFileSync(target, 'media'); return target; };
const share = async (...media: string[]) => {
    // Observe the outcome right away so an early rejection isn't reported as unhandled.
    const outcome = shareToLinkedIn({ text: 'Demo', media }, 'token', { onSuccess: jest.fn(), onError: jest.fn() })
        .then(value => ({ value }), (error: unknown) => ({ error }));
    for (let i = 0; i < 25; i++) await jest.advanceTimersByTimeAsync(30_000);
    const result = await outcome;
    if ('error' in result) throw result.error;
    return result.value;
};
const calls = (part: string) => http.post.mock.calls.filter(([url]) => String(url).includes(part));
const checks = () => http.get.mock.calls.filter(([url]) => String(url).includes('/assets/'));
const content = () => (calls('/ugcPosts')[0][1] as { specificContent: Record<string, unknown> }).specificContent['com.linkedin.ugc.ShareContent'];

it.each(['demo.mp4', 'DEMO.MOV'])('posts %s as a video, without its file name', async name => {
    await expect(share(file(name))).resolves.toMatchObject({ id: 'urn:li:share:1' });
    expect(calls('registerUpload')[0][1]).toMatchObject({ registerUploadRequest: { recipes: ['urn:li:digitalmediaRecipe:feedshare-video'] } });
    expect(content()).toEqual({ shareCommentary: { text: 'Demo' }, shareMediaCategory: 'VIDEO', media: [{ status: 'READY', media: VIDEO_ASSET }] });
});

it('posts images as images, without waiting', async () => {
    asset = IMAGE_ASSET;
    await share(file('video-cover.png'), file('b.jpg'));
    expect(content()).toMatchObject({ shareMediaCategory: 'IMAGE', media: [{ media: IMAGE_ASSET }, { media: IMAGE_ASSET }] });
    expect(checks()).toHaveLength(0);
});

it('waits until LinkedIn has processed the video, through a temporary error', async () => {
    statuses = ['PROCESSING', { status: 503 }, 'PROCESSING', 'AVAILABLE'];
    http.post.mockImplementationOnce(http.post.getMockImplementation()!).mockImplementationOnce(async () => {
        expect(checks()).toHaveLength(4);
        return { headers: { 'x-restli-id': 'urn:li:share:1' }, data: {} };
    });
    await share(file('demo.mp4'));
    expect(checks()[0][0]).toBe('https://api.linkedin.com/v2/assets/C5605AQHAq1EzmbDx4A');
    expect(calls('/ugcPosts')).toHaveLength(1);
});

it('still posts when the token may not read the processing status', async () => {
    statuses = [{ status: 403 }];
    await share(file('demo.mp4'));
    expect(content()).toMatchObject({ shareMediaCategory: 'VIDEO' });
});

it.each([['CLIENT_ERROR', 'could not process demo.mp4'], ['PROCESSING', 'still processing demo.mp4']])('posts nothing when the video ends as %s', async (status, message) => {
    statuses = [status];
    const error = await share(file('demo.mp4')).catch((caught: unknown) => caught);
    expect(String(error)).toContain(message);
    expect(deliveryState(error)).toBe('not_sent');
    expect(calls('/ugcPosts')).toHaveLength(0);
});

it('refuses a video mixed with other media before uploading anything', async () => {
    await expect(share(file('demo.mp4'), file('a.png'))).rejects.toThrow('one video, or images');
    expect(calls('registerUpload')).toHaveLength(0);
});
