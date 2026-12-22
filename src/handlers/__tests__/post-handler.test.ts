import type * as vscode from 'vscode';
import { shareToDiscord } from '../../platforms/discord';
import { SchedulerClient } from '../../services/SchedulerClient';
import { PostHandler } from '../PostHandler';

jest.mock('../../platforms/discord', () => ({ shareToDiscord: jest.fn() }));
jest.mock('../../services/SchedulerClient', () => ({ SchedulerClient: { schedulePost: jest.fn(), getPendingPosts: jest.fn() } }));
jest.mock('../../services/DotShareAuth', () => ({ DotShareAuth: { getToken: jest.fn().mockResolvedValue('session') } }));
jest.mock('../../ui/DotShareWebView', () => ({ DotShareWebView: {} }));

const secrets = new Map<string, string>();
const recordShare = jest.fn();
const postMessage = jest.fn();
let handler: PostHandler;

const statuses = () => postMessage.mock.calls.map(([m]) => m).filter(m => m.command === 'status' && m.type !== 'info');

beforeEach(() => {
    jest.clearAllMocks();
    secrets.clear();
    handler = new PostHandler(
        { webview: { postMessage } } as unknown as vscode.WebviewView,
        { secrets: { get: async (key: string) => secrets.get(key) }, globalState: { get: jest.fn() } } as unknown as vscode.ExtensionContext,
        { getHistory: () => [{ id: 'post-1' }], recordShare } as never,
        { calculate: jest.fn() } as never, {} as never, {} as never,
    );
});

describe('Discord', () => {
    const share = { command: 'share', platforms: ['discord'], post: 'Shipped <3', mediaFilePaths: ['/tmp/a.png'] };

    it('posts to the saved webhook and records the share', async () => {
        secrets.set('discordWebhook', ' https://discord.com/api/webhooks/1/abc ');
        await handler.handleMessage(share);
        expect(shareToDiscord).toHaveBeenCalledWith('https://discord.com/api/webhooks/1/abc', { text: 'Shipped <3', media: ['/tmp/a.png'] });
        expect(recordShare).toHaveBeenCalledWith('post-1', 'discord', true);
        expect(statuses().every(m => m.type === 'success')).toBe(true);
    });

    it('says the webhook is missing instead of posting', async () => {
        await handler.handleMessage(share);
        expect(shareToDiscord).not.toHaveBeenCalled();
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining('webhook not configured') })]);
    });

    it('reports and records a failed post', async () => {
        secrets.set('discordWebhook', 'https://discord.com/api/webhooks/1/abc');
        jest.mocked(shareToDiscord).mockRejectedValueOnce(new Error('Unknown Webhook'));
        await handler.handleMessage(share);
        expect(recordShare).toHaveBeenCalledWith('post-1', 'discord', false, 'Unknown Webhook');
        expect(statuses()).toEqual([expect.objectContaining({ type: 'error', status: expect.stringContaining('Unknown Webhook') })]);
    });
});

describe('scheduling', () => {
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
