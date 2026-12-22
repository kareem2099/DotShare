import type * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import axios from 'axios';
import { shareToDiscord } from '../../platforms/discord';
import { SchedulerClient } from '../../services/SchedulerClient';
import { PostHandler } from '../PostHandler';

jest.mock('axios');
jest.mock('../../platforms/discord', () => ({ shareToDiscord: jest.fn() }));
jest.mock('../../services/SchedulerClient', () => ({ SchedulerClient: { schedulePost: jest.fn(), getPendingPosts: jest.fn(), uploadMediaBase64: jest.fn() } }));
jest.mock('../../services/DotShareAuth', () => ({ DotShareAuth: { getToken: jest.fn().mockResolvedValue('session') } }));
jest.mock('../../ui/DotShareWebView', () => ({ DotShareWebView: {} }));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-post-handler-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const image = path.join(dir, 'a.png');
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
fs.writeFileSync(image, png);
const video = path.join(dir, 'demo.mp4');
fs.writeFileSync(video, Buffer.from('\0\0\0\x18ftypisom'));

const secrets = new Map<string, string>();
const recordShare = jest.fn();
const discard = jest.fn();
let drafts: unknown[] = [];
const commands = () => postMessage.mock.calls.map(([m]) => m.command);
const postMessage = jest.fn();
let handler: PostHandler;

const statuses = () => postMessage.mock.calls.map(([m]) => m).filter(m => m.command === 'status' && m.type !== 'info');

beforeEach(() => {
    jest.clearAllMocks();
    secrets.clear();
    drafts = [];
    handler = new PostHandler(
        { webview: { postMessage } } as unknown as vscode.WebviewView,
        { secrets: { get: async (key: string) => secrets.get(key) }, globalState: { get: jest.fn() } } as unknown as vscode.ExtensionContext,
        { getHistory: () => [{ id: 'post-1' }], recordShare } as never,
        { calculate: jest.fn() } as never, { discard } as never, { getDrafts: () => drafts } as never,
    );
});

describe('Discord', () => {
    const share = { command: 'share', platforms: ['discord'], post: 'Shipped <3', mediaFilePaths: [image] };

    it('posts to the saved webhook and records the share', async () => {
        secrets.set('discordWebhook', ' https://discord.com/api/webhooks/1/abc ');
        await handler.handleMessage(share);
        expect(shareToDiscord).toHaveBeenCalledWith('https://discord.com/api/webhooks/1/abc', { text: 'Shipped <3', media: [image] });
        expect(recordShare).toHaveBeenCalledWith('post-1', 'discord', true);
        expect(statuses().every(m => m.type === 'success')).toBe(true);
        expect(commands()).toContain('shareComplete');
    });

    it('says the webhook is missing instead of posting', async () => {
        await handler.handleMessage(share);
        expect(shareToDiscord).not.toHaveBeenCalled();
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining('webhook not configured') })]);
    });

    it('says plainly when the platform could not be reached', async () => {
        secrets.set('discordWebhook', 'https://discord.com/api/webhooks/1/abc');
        const attempts = ['ETIMEDOUT', 'ENETUNREACH'].map(code => Object.assign(new Error(`connect ${code} 1.2.3.4:443`), { code, syscall: 'connect' }));
        jest.mocked(shareToDiscord).mockRejectedValueOnce(Object.assign(new Error('connect ETIMEDOUT'), { cause: { errors: attempts } }));
        await handler.handleMessage(share);
        const [status] = statuses();
        expect(status.status).toContain("Discord couldn't be reached: the connection to the server timed out before it opened. Nothing was posted");
        expect(status.status).not.toContain('1.2.3.4');
        expect(commands()).not.toContain('shareComplete');
    });

    it('reports and records a failed post', async () => {
        secrets.set('discordWebhook', 'https://discord.com/api/webhooks/1/abc');
        jest.mocked(shareToDiscord).mockRejectedValueOnce(new Error('Unknown Webhook'));
        await handler.handleMessage(share);
        expect(recordShare).toHaveBeenCalledWith('post-1', 'discord', false, 'Unknown Webhook');
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining('Unknown Webhook') })]);
        // The composer clears on shareComplete, so a failure must not send it.
        expect(commands()).not.toContain('shareComplete');
    });
});

describe('attached media', () => {
    beforeEach(() => { secrets.set('discordWebhook', 'https://discord.com/api/webhooks/1/abc'); });
    const share = (mediaFilePaths: string[]) => handler.handleMessage({ command: 'share', platforms: ['discord'], post: 'Hi', mediaFilePaths });

    it('gives the platform a file for an uploaded image, then deletes it', async () => {
        jest.mocked(axios.get).mockResolvedValue({ data: png, headers: { 'content-type': 'image/png' } });
        let sent = '';
        jest.mocked(shareToDiscord).mockImplementationOnce(async (_url, post) => { sent = post.media![0]; expect(fs.existsSync(sent)).toBe(true); });
        await share(['https://media.example/a.png']);
        expect(path.isAbsolute(sent)).toBe(true);
        expect(fs.existsSync(sent)).toBe(false);
    });

    it('sends a video from this computer as it is and keeps the original', async () => {
        await share([video]);
        expect(shareToDiscord).toHaveBeenCalledWith(expect.any(String), { text: 'Hi', media: [video] });
        expect(fs.existsSync(video)).toBe(true);
    });

    it('refuses a GIF where the platform would show a still picture', async () => {
        const gif = path.join(dir, 'loop.gif');
        fs.writeFileSync(gif, 'GIF89a000000');
        await handler.handleMessage({ command: 'share', platforms: ['linkedin'], post: 'Hi', mediaFilePaths: [gif] });
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining("don't support GIFs") })]);
    });

    it('cleans up its copies after posting, except those a draft still uses', async () => {
        const other = path.join(dir, 'b.png');
        fs.writeFileSync(other, png);
        drafts = [{ data: { text: '', posts: [{ text: 'One', media: [other] }] } }];
        await share([image, other]);
        expect(discard).toHaveBeenCalledWith([image]);
    });

    it('refuses a video over the platform limit before posting', async () => {
        const big = path.join(dir, 'big.mp4');
        fs.copyFileSync(video, big);
        fs.truncateSync(big, 11 * 1024 * 1024);
        await share([big]);
        expect(shareToDiscord).not.toHaveBeenCalled();
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining('at most 10 MB') })]);
    });
});

describe('threads', () => {
    it('keeps the thread in the composer when it could not be posted', async () => {
        await handler.handleMessage({ command: 'shareThread', platform: 'bluesky', posts: [{ text: 'One' }] });
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining('not configured') })]);
        expect(commands()).not.toContain('shareComplete');
    });
});

describe('scheduling', () => {
    it('uploads local images first, and schedules nothing when one fails', async () => {
        const schedule = () => handler.handleMessage({ command: 'schedulePost', platforms: ['bluesky'], postText: 'Hi', scheduledTime: '2027-01-05T10:00', mediaFilePaths: [image] });
        jest.mocked(SchedulerClient.uploadMediaBase64).mockResolvedValueOnce({ success: false, message: 'quota reached' });
        await schedule();
        expect(SchedulerClient.schedulePost).not.toHaveBeenCalled();
        expect(statuses()[0]).toMatchObject({ type: 'error', status: expect.stringContaining('quota reached') });
        jest.mocked(SchedulerClient.uploadMediaBase64).mockResolvedValueOnce({ success: true, url: 'https://cdn.example/a.png' });
        jest.mocked(SchedulerClient.schedulePost).mockResolvedValue({ success: true });
        await schedule();
        expect(jest.mocked(SchedulerClient.schedulePost).mock.calls[0][1]).toEqual({ text: 'Hi', media: ['https://cdn.example/a.png'] });
    });

    it("says a video can't be scheduled", async () => {
        await handler.handleMessage({ command: 'schedulePost', platforms: ['bluesky'], postText: 'Hi', scheduledTime: '2027-01-05T10:00', mediaFilePaths: [video] });
        expect(SchedulerClient.schedulePost).not.toHaveBeenCalled();
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining("Videos can't be scheduled yet") })]);
    });

    const schedule = (platforms: string[]) => handler.handleMessage({ command: 'schedulePost', platforms, postText: 'Hi', scheduledTime: '2027-01-05T10:00' });

    it.each([['devto', 'Dev.to'], ['discord', 'Discord']])('refuses %s before contacting DotSuite', async (platform, name) => {
        await schedule(['bluesky', platform]);
        expect(SchedulerClient.schedulePost).not.toHaveBeenCalled();
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining(`${name} can't be scheduled yet`) })]);
    });

    it('still schedules the platforms DotSuite publishes to', async () => {
        jest.mocked(SchedulerClient.schedulePost).mockResolvedValue({ success: true });
        await schedule(['bluesky']);
        expect(SchedulerClient.schedulePost).toHaveBeenCalledTimes(1);
    });

    it.each(['scheduleBlog', 'scheduleThread'])('%s is an error, never a success message', async command => {
        await handler.handleMessage({ command });
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining('nothing was scheduled') })]);
    });
});
