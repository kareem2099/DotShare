import type * as vscode from 'vscode';
import { SchedulerClient } from '../../services/SchedulerClient';
import { DotShareAuth } from '../../services/DotShareAuth';

it('does not read or upload any credentials without cloud consent', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true } as Response);
    const get = jest.fn();
    const token = jest.spyOn(DotShareAuth, 'getToken').mockResolvedValue('private-session-token');
    try {
        await SchedulerClient.syncLocalCredentials({ globalState: { get: () => false }, secrets: { get } } as unknown as vscode.ExtensionContext, ['devto', 'telegram']);
        expect(get).not.toHaveBeenCalled();
        expect(token).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    } finally { fetchMock.mockRestore(); token.mockRestore(); }
});

it('needs separate consent before uploading a Mastodon token', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true } as Response);
    const token = jest.spyOn(DotShareAuth, 'getToken').mockResolvedValue('private-session-token');
    const secrets = { get: async (key: string) => key === 'mastodonInstance' ? 'https://mastodon.example/' : key.startsWith('dotshare.') ? undefined : 'private-mastodon-token', store: jest.fn() };
    const contextWith = (mastodonConsent: boolean | undefined) => ({
        globalState: { get: (key: string) => key === 'dotshare.cloudMastodonConsentGiven' ? mastodonConsent : true },
        secrets,
    } as unknown as vscode.ExtensionContext);
    try {
        await SchedulerClient.syncLocalCredentials(contextWith(undefined), ['mastodon']);
        await SchedulerClient.syncLocalCredentials(contextWith(false), ['mastodon']);
        expect(fetchMock).not.toHaveBeenCalled();

        await SchedulerClient.syncLocalCredentials(contextWith(true), ['mastodon']);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body as string)).toEqual({
            platform: 'mastodon',
            token: 'https://mastodon.example::private-mastodon-token',
            source: 'extension',
            replace_account: false,
        });
    } finally { fetchMock.mockRestore(); token.mockRestore(); }
});

it('uploads a selected platform only after consent and sign-in', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true } as Response);
    const token = jest.spyOn(DotShareAuth, 'getToken').mockResolvedValue('private-session-token');
    try {
        await SchedulerClient.syncLocalCredentials({ globalState: { get: () => true }, secrets: { get: async key => key === 'devtoApiKey' ? 'private-devto-key' : undefined, store: jest.fn() } } as unknown as vscode.ExtensionContext, ['devto']);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, request] = fetchMock.mock.calls[0];
        expect(String(url).startsWith('https://')).toBe(true);
        expect(JSON.parse(request.body as string)).toEqual({ platform: 'devto', token: 'private-devto-key', source: 'extension', replace_account: false });
    } finally { fetchMock.mockRestore(); token.mockRestore(); }
});

describe('credential sync results', () => {
    const answer = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body } as unknown as Response);
    function contextWith(stored = new Map<string, string>()) {
        const secrets = new Map<string, string>([['blueskyIdentifier', 'me.bsky.social'], ['blueskyPassword', 'private-app-password'], ...stored]);
        return { context: { globalState: { get: () => true }, secrets: { get: async (k: string) => secrets.get(k), store: async (k: string, v: string) => { secrets.set(k, v); } } } as unknown as vscode.ExtensionContext, secrets };
    }

    it('sends a credential once, and again only when it changed or DotSuite lost it', async () => {
        const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(answer(200, { account: { name: '@me.bsky.social' } }));
        const token = jest.spyOn(DotShareAuth, 'getToken').mockResolvedValue('private-session-token');
        try {
            const { context, secrets } = contextWith();
            expect(await SchedulerClient.syncLocalCredentials(context, ['bluesky'])).toEqual([{ platform: 'bluesky', status: 'synced', account: '@me.bsky.social' }]);
            expect(await SchedulerClient.syncLocalCredentials(context, ['bluesky'], { connected: ['bluesky'] })).toEqual([]);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            await SchedulerClient.syncLocalCredentials(context, ['bluesky'], { connected: [] });
            expect(fetchMock).toHaveBeenCalledTimes(2);
            secrets.set('blueskyPassword', 'private-new-password');
            await SchedulerClient.syncLocalCredentials(context, ['bluesky'], { connected: ['bluesky'] });
            expect(fetchMock).toHaveBeenCalledTimes(3);
        } finally { fetchMock.mockRestore(); token.mockRestore(); }
    });

    it('reports a refusal and another account, and retries a refused one next time', async () => {
        const fetchMock = jest.spyOn(global, 'fetch')
            .mockResolvedValueOnce(answer(422, { error: { message: 'Bluesky refused the credential (401 Unauthorized)' } }))
            .mockResolvedValueOnce(answer(409, { error: { message: 'This bluesky credential is for @b, but DotSuite is connected to @a.' } }));
        const token = jest.spyOn(DotShareAuth, 'getToken').mockResolvedValue('private-session-token');
        try {
            const { context } = contextWith();
            expect(await SchedulerClient.syncLocalCredentials(context, ['bluesky'])).toEqual([{ platform: 'bluesky', status: 'refused', message: 'Bluesky refused the credential (401 Unauthorized)' }]);
            const [other] = await SchedulerClient.syncLocalCredentials(context, ['bluesky']);
            expect(other.status).toBe('other_account');
            expect(fetchMock).toHaveBeenCalledTimes(2);
        } finally { fetchMock.mockRestore(); token.mockRestore(); }
    });

    it('never sends X keys', async () => {
        const fetchMock = jest.spyOn(global, 'fetch');
        const token = jest.spyOn(DotShareAuth, 'getToken').mockResolvedValue('private-session-token');
        try {
            const { context } = contextWith(new Map([['xAccessToken', 'private-x'], ['xAccessSecret', 'private-x-secret']]));
            expect(await SchedulerClient.syncLocalCredentials(context, ['x'])).toEqual([]);
            expect(fetchMock).not.toHaveBeenCalled();
        } finally { fetchMock.mockRestore(); token.mockRestore(); }
    });
});
