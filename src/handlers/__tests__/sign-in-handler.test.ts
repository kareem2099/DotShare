import * as vscode from 'vscode';
import { DotShareAuth } from '../../services/DotShareAuth';
import { startSignIn } from '../../services/SignInState';
import { TokenManager } from '../../services/TokenManager';
import { MessageHandler } from '../MessageHandler';
import { handleSignInLink } from '../SignInHandler';

jest.mock('../../utils/Logger', () => ({ Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

// Which app owns editor links depends on the computer; editor-link.test.ts covers it.
jest.mock('child_process', () => ({ ...jest.requireActual('child_process'), execFile: (_c: string, _a: string[], _o: object, done: (error: Error) => void) => done(new Error('not available')) }));
jest.mock('../../ui/DotShareWebView', () => ({ DotShareWebView: {} }));

const mine = `ds_prod_${'a'.repeat(48)}`, other = `ds_prod_${'b'.repeat(48)}`;
const originalFetch = global.fetch;
const warn = vscode.window.showWarningMessage as jest.Mock;
const view = { refreshAccounts: jest.fn(), postToSidebar: jest.fn() };
let secrets: Map<string, string>;
let state: Map<string, unknown>;
let context: vscode.ExtensionContext;
let ping: number;

const open = (path: string, query: Record<string, string>) =>
    handleSignInLink(context, { path, query: new URLSearchParams(query).toString() } as vscode.Uri, view);
const accounts = () => [...secrets].filter(([key]) => !key.startsWith('dotshare.signIn.'));

beforeEach(() => {
    jest.clearAllMocks();
    for (const show of [warn, vscode.window.showInformationMessage as jest.Mock, vscode.window.showErrorMessage as jest.Mock]) show.mockResolvedValue(undefined);
    secrets = new Map([['DOTSHARE_API_TOKEN', mine], ['linkedinToken', 'my-linkedin'], ['xAccessToken', 'my-x']]);
    state = new Map();
    context = {
        secrets: {
            get: async (key: string) => secrets.get(key),
            store: async (key: string, value: string) => { secrets.set(key, value); },
            delete: async (key: string) => { secrets.delete(key); },
        },
        globalState: { get: (key: string, fallback?: unknown) => state.get(key) ?? fallback, update: async (key: string, value: unknown) => { state.set(key, value); } },
    } as unknown as vscode.ExtensionContext;
    TokenManager.init(context);
    ping = 200;
    global.fetch = jest.fn(async (url: unknown) => String(url).endsWith('/v1/ping')
        ? new Response('{}', { status: ping }) : new Response(JSON.stringify({ tier: 'free' }))) as unknown as typeof fetch;
});
afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });

describe('a link that does not answer a sign-in started here', () => {
    const forged: [string, string, Record<string, string>][] = [
        ['a DotSuite key', '/login', { token: other }],
        ['a LinkedIn token', '/auth', { platform: 'linkedin', access_token: 'theirs' }],
        ['an X token', '/auth', { platform: 'x', access_token: 'theirs' }],
        ['X through DotSuite', '/auth', { platform: 'x', via: 'dotsuite' }],
    ];
    it.each(forged)('changes nothing: %s', async (_name, path, query) => {
        const before = accounts();
        await open(path, query);
        await open(path, { ...query, nonce: 'guess' });
        // A sign-in is waiting, but the link carries the wrong code.
        for (const target of ['dotsuite', 'linkedin', 'x'] as const) await startSignIn(context, target);
        await open(path, { ...query, nonce: 'g'.repeat(32) });
        expect(accounts()).toEqual(before);
        expect(state.size).toBe(0);
        expect(global.fetch).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(3);
    });
});

it('connects LinkedIn once, and ignores the same link opened again', async () => {
    const nonce = await startSignIn(context, 'linkedin');
    await open('/auth', { platform: 'linkedin', access_token: 'new', nonce });
    expect(secrets.get('linkedinToken')).toBe('new');
    await open('/auth', { platform: 'linkedin', access_token: 'theirs', nonce });
    expect(secrets.get('linkedinToken')).toBe('new');
    expect(warn).not.toHaveBeenCalled();
});

it('connects X, directly or through DotSuite', async () => {
    await open('/auth', { platform: 'x', access_token: 'new', expires_in: '7200', nonce: await startSignIn(context, 'x') });
    expect(secrets.get('xAccessToken')).toBe('new');
    await open('/auth', { platform: 'x', via: 'dotsuite', nonce: await startSignIn(context, 'x') });
    expect(secrets.has('xAccessToken')).toBe(false);
});

it('does not accept a code made for another account', async () => {
    const nonce = await startSignIn(context, 'x');
    await open('/login', { token: other, nonce });
    expect(secrets.get('DOTSHARE_API_TOKEN')).toBe(mine);
});

it('keeps one code while a sign-in is waiting, makes a new one after it, and lets it expire', async () => {
    const first = await startSignIn(context, 'linkedin');
    expect(await startSignIn(context, 'linkedin')).toBe(first);
    await open('/auth', { platform: 'linkedin', access_token: 'new', nonce: first });
    const second = await startSignIn(context, 'linkedin');
    expect(second).not.toBe(first);
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 31 * 60 * 1000);
    await open('/auth', { platform: 'linkedin', access_token: 'late', nonce: second });
    expect(secrets.get('linkedinToken')).toBe('new');
});

it('sends the code from every Connect button, and accepts the answer', async () => {
    const opened = vscode.env.openExternal as jest.Mock;
    const handler = new MessageHandler({ webview: { postMessage: jest.fn() } } as unknown as vscode.WebviewView, context, {} as never, {} as never, {} as never);
    const press = async (message: object) => {
        opened.mockClear();
        await handler.handleMessage(message as never);
        return new URL(String(opened.mock.calls[0][0])).searchParams.get('nonce') ?? '';
    };
    for (const platform of ['linkedin', 'x']) {
        const nonce = await press({ command: 'openOAuth', platform });
        expect(nonce).toMatch(/^[A-Za-z0-9_-]{32}$/);
        await open('/auth', { platform, access_token: `new-${platform}`, nonce });
    }
    await open('/login', { token: other, nonce: await press({ command: 'connectToDashboard' }) });
    expect([secrets.get('linkedinToken'), secrets.get('xAccessToken'), secrets.get('DOTSHARE_API_TOKEN')]).toEqual(['new-linkedin', 'new-x', other]);
});

describe('a DotSuite sign-in started here', () => {
    const signIn = async () => open('/login', { token: other, nonce: await startSignIn(context, 'dotsuite') });
    it('saves a key DotSuite accepts', async () => {
        await signIn();
        expect(secrets.get('DOTSHARE_API_TOKEN')).toBe(other);
        expect(view.postToSidebar).toHaveBeenCalledWith({ command: 'fetchProfile' });
    });
    it('keeps the current key when DotSuite rejects the new one', async () => {
        ping = 401; await signIn();
        expect(secrets.get('DOTSHARE_API_TOKEN')).toBe(mine);
    });
    it('saves the key when DotSuite is down', async () => {
        ping = 503; await signIn();
        expect(secrets.get('DOTSHARE_API_TOKEN')).toBe(other);
    });
    it('keeps the current key when the new one is malformed', async () => {
        await open('/login', { token: 'nope', nonce: await startSignIn(context, 'dotsuite') });
        expect(secrets.get('DOTSHARE_API_TOKEN')).toBe(mine);
        await expect(DotShareAuth.getToken(context)).resolves.toBe(mine);
    });
});
