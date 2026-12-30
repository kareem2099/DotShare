import axios from 'axios';
import * as http from 'http';
import { createHash, randomBytes } from 'crypto';
import { rememberSecret } from '../security/redaction';
import { signInPage } from '../utils/sign-in-page';

/**
 * Google sign-in for YouTube uploads, from this computer straight to Google: the
 * browser returns to a port on 127.0.0.1 and nothing goes through DotSuite. It asks
 * only to upload videos. Playlists need a much wider permission, so that one is asked
 * for separately, when the user turns them on.
 */
export const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
/** "Manage your YouTube account": the narrowest scope that can both list playlists and add to them. */
export const YOUTUBE_PLAYLIST_SCOPE = 'https://www.googleapis.com/auth/youtube';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

/** A Google Cloud "Desktop app" client. Google doesn't treat its secret as confidential, because every copy of an app holds it. */
export interface GoogleClient { id: string; secret?: string }
/** `expiresAt` is Unix seconds. */
export interface YouTubeToken { accessToken: string; refreshToken: string; expiresAt: number }

// Set when DotShare is built (esbuild.js), so the values stay out of the repository.
const BUILT_IN: GoogleClient = { id: process.env.DOTSHARE_GOOGLE_CLIENT_ID || '', secret: process.env.DOTSHARE_GOOGLE_CLIENT_SECRET || undefined };
/** DotShare's own Google client; undefined in builds made without one. */
export const builtInGoogleClient = (): GoogleClient | undefined => BUILT_IN.id ? BUILT_IN : undefined;

const CLIENT_ID = /^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/;
export const isGoogleClientId = (value: string): boolean => CLIENT_ID.test(value);

/** Reads the client file downloaded from Google Cloud (a "Desktop app" client). */
export function parseGoogleClient(json: string): GoogleClient {
    let data: { installed?: { client_id?: unknown; client_secret?: unknown }; web?: unknown };
    try { data = JSON.parse(json) as typeof data; } catch { throw new Error('That isn\'t a Google client file. Download the JSON of a "Desktop app" client from Google Cloud.'); }
    if (data?.web) throw new Error('That is a "Web application" client. Create a "Desktop app" client in Google Cloud and use its file.');
    const id = data?.installed?.client_id, secret = data?.installed?.client_secret;
    if (typeof id !== 'string' || !isGoogleClientId(id)) throw new Error('That isn\'t a Google client file. Download the JSON of a "Desktop app" client from Google Cloud.');
    return { id, ...(typeof secret === 'string' && secret && { secret }) };
}

const NO_CLIENT = 'This build of DotShare has no Google client yet. Create a "Desktop app" client in Google Cloud and use its file (see docs/YOUTUBE.md).';

const TIMEOUT = { timeout: 15_000, maxRedirects: 0 };
const form = (values: Record<string, string | undefined>): URLSearchParams =>
    new URLSearchParams(Object.entries(values).filter((entry): entry is [string, string] => Boolean(entry[1])));

/** Google's error code, such as `invalid_grant`. */
const googleError = (error: unknown): string | undefined => {
    const code = axios.isAxiosError(error) ? (error.response?.data as { error?: unknown } | undefined)?.error : undefined;
    return typeof code === 'string' ? code : undefined;
};

export interface YouTubeSignInOptions {
    client?: GoogleClient;
    /** Also ask for the playlist permission. */
    playlists?: boolean;
    openBrowser: (url: string) => unknown;
    /** Shows the link, for when the browser doesn't open. */
    announce?: (url: string) => void;
    timeoutMs?: number;
}

/** Opens Google's sign-in and waits for it to return to this computer. */
export async function signInToYouTube(options: YouTubeSignInOptions): Promise<{ token: YouTubeToken; client: GoogleClient; playlists: boolean }> {
    const client = options.client || builtInGoogleClient();
    if (!client) throw new Error(NO_CLIENT);
    const verifier = randomBytes(48).toString('base64url');
    const state = randomBytes(24).toString('base64url');
    let redirect = '';

    const code = await new Promise<string>((resolve, reject) => {
        let settled = false;
        const server = http.createServer((req, res) => {
            const url = new URL(req.url || '/', 'http://127.0.0.1');
            const answered = url.searchParams.get('code'), refused = url.searchParams.get('error');
            // Anything but this sign-in's own answer is ignored, so another page can't end or replace it.
            if (req.method !== 'GET' || url.pathname !== '/' || settled || url.searchParams.get('state') !== state || !(answered || refused)) { res.writeHead(404).end(); return; }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', Connection: 'close' });
            if (answered) {
                res.end(signInPage('Almost done', 'You can close this tab and return to DotShare.', true));
                finish(undefined, answered);
            } else {
                res.end(signInPage('Not connected', 'The sign-in did not finish. You can close this tab.', false));
                finish(new Error(refused === 'access_denied' ? 'YouTube wasn\'t connected: Google reports the sign-in was cancelled or not allowed.' : 'Google did not finish the sign-in. Try again.'));
            }
        });
        const timer = setTimeout(() => finish(new Error('Timed out waiting for the Google sign-in. Try again.')), options.timeoutMs ?? 5 * 60 * 1000);
        function finish(error?: Error, value?: string): void {
            if (settled) return;
            settled = true; clearTimeout(timer);
            // Browsers can hold spare connections open; let the page arrive, then drop them.
            server.close(); setTimeout(() => server.closeAllConnections(), 500);
            if (error) reject(error); else resolve(value!);
        }
        server.on('error', () => finish(new Error('Could not listen on 127.0.0.1 for the Google sign-in.')));
        server.listen(0, '127.0.0.1', () => {
            redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
            const url = `${AUTH_URL}?${form({
                client_id: client.id, redirect_uri: redirect, response_type: 'code', scope: options.playlists ? `${YOUTUBE_SCOPE} ${YOUTUBE_PLAYLIST_SCOPE}` : YOUTUBE_SCOPE, state,
                code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
                // Always return a refresh token, and let the user pick the channel.
                access_type: 'offline', prompt: 'consent select_account',
            })}`;
            options.announce?.(url);
            options.openBrowser(url);
        });
    });

    let data: Record<string, unknown>;
    try {
        ({ data } = await axios.post(TOKEN_URL, form({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, client_id: client.id, client_secret: client.secret }), TIMEOUT));
    } catch (error) {
        throw new Error(googleError(error) === 'invalid_client' ? 'Google refused the client file. Download it again from Google Cloud.' : 'Google didn\'t complete the sign-in. Check your connection and try again.');
    }
    // Google lets people untick a permission on the consent page.
    const granted = typeof data.scope === 'string' ? data.scope.split(' ') : [YOUTUBE_SCOPE, ...(options.playlists ? [YOUTUBE_PLAYLIST_SCOPE] : [])];
    if (!granted.includes(YOUTUBE_SCOPE)) throw new Error('The permission to upload videos was left unticked. Connect again and tick it.');
    if (typeof data.refresh_token !== 'string' || !data.refresh_token) throw new Error('Google returned no lasting sign-in. Connect again.');
    return { token: { ...accessToken(data), refreshToken: data.refresh_token }, client, playlists: granted.includes(YOUTUBE_PLAYLIST_SCOPE) };
}

function accessToken(data: Record<string, unknown>): { accessToken: string; expiresAt: number } {
    if (typeof data.access_token !== 'string' || !data.access_token || typeof data.expires_in !== 'number') throw new Error('Google returned an invalid sign-in. Connect YouTube again.');
    rememberSecret(data.access_token);
    if (typeof data.refresh_token === 'string') rememberSecret(data.refresh_token);
    return { accessToken: data.access_token, expiresAt: Math.floor(Date.now() / 1000) + Math.floor(data.expires_in) };
}

export type YouTubeRefresher = (refreshToken: string, client: GoogleClient) => Promise<{ accessToken: string; expiresAt: number }>;

/** Access tokens last an hour. Google keeps the same refresh token. */
export const refreshYouTubeToken: YouTubeRefresher = async (refreshToken, client) => {
    try {
        const { data } = await axios.post(TOKEN_URL, form({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: client.id, client_secret: client.secret }), TIMEOUT);
        return accessToken(data as Record<string, unknown>);
    } catch (error) {
        const code = googleError(error);
        if (code === 'invalid_grant') throw new Error('The YouTube sign-in expired or was removed. Connect YouTube again. (While a Google project is in "Testing", Google ends sign-ins after 7 days; "Publish app" in Google Cloud stops that.)');
        if (code === 'invalid_client' || code === 'unauthorized_client') throw new Error('Google no longer accepts the client YouTube was connected with. Connect YouTube again.');
        throw new Error('Could not refresh the YouTube sign-in. Check your connection and try again.');
    }
};

/** Gives a token with at least five minutes left each time it is asked, refreshing when needed. */
export function youTubeTokens(account: { refreshToken: string; accessToken?: string; expiresAt?: number; client: GoogleClient }, refresh: YouTubeRefresher = refreshYouTubeToken): () => Promise<string> {
    let current = { accessToken: account.accessToken || '', expiresAt: account.expiresAt || 0 };
    return async () => {
        if (!current.accessToken || current.expiresAt * 1000 - Date.now() < 5 * 60 * 1000) current = await refresh(account.refreshToken, account.client);
        return current.accessToken;
    };
}

/** Tells Google to end the sign-in. False when Google couldn't be told; the user can also remove it at myaccount.google.com/connections. */
export async function revokeYouTubeToken(refreshToken: string): Promise<boolean> {
    try { await axios.post(REVOKE_URL, form({ token: refreshToken }), TIMEOUT); return true; } catch { return false; }
}
