import * as vscode from 'vscode';
import * as fs from 'fs';
import { listYouTubePlaylists, YouTubePlaylist } from '../platforms/youtube';
import { builtInGoogleClient, GoogleClient, parseGoogleClient, revokeYouTubeToken, signInToYouTube, youTubeTokens, YouTubeToken } from '../platforms/youtube-auth';

/** The YouTube sign-in, kept in VS Code's secret storage as one entry. */
export const YOUTUBE_SECRET = 'youtubeAccount';
type Stored = YouTubeToken & { client: GoogleClient; /** The user also allowed playlists. */ playlists?: boolean };

export const YOUTUBE_GUIDE_URL = 'https://github.com/kareem2099/DotShare/blob/master/docs/YOUTUBE.md';

async function read(context: vscode.ExtensionContext): Promise<Stored | undefined> {
    const value = await context.secrets.get(YOUTUBE_SECRET);
    if (!value) return undefined;
    try { return JSON.parse(value) as Stored; } catch { return undefined; }
}

async function chooseClientFile(): Promise<GoogleClient | undefined> {
    const [uri] = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'Google client file': ['json'] }, openLabel: 'Use this Google client' }) || [];
    return uri && parseGoogleClient(fs.readFileSync(uri.fsPath, 'utf8'));
}

/** Signs in with Google in the browser. Undefined when the user backed out before it started. */
export async function connectYouTube(context: vscode.ExtensionContext, { ownClient = false, playlists = false } = {}): Promise<{ playlists: boolean } | undefined> {
    // Reconnecting keeps the client and the permissions the account was connected with.
    const saved = await read(context);
    let client = ownClient ? undefined : saved?.client || builtInGoogleClient();
    if (!client) {
        if (!ownClient) {
            const choice = await vscode.window.showInformationMessage('Connect YouTube with your own Google client', {
                modal: true,
                detail: 'This version of DotShare doesn\'t include a Google client yet. Create a free "Desktop app" client in Google Cloud, download its file, and choose it here.',
            }, 'Choose File', 'Show Me How');
            if (choice === 'Show Me How') { await vscode.env.openExternal(vscode.Uri.parse(YOUTUBE_GUIDE_URL)); return undefined; }
            if (choice !== 'Choose File') return undefined;
        }
        client = await chooseClientFile();
        if (!client) return undefined;
    }
    const signIn = await signInToYouTube({ client, playlists: playlists || saved?.playlists === true, openBrowser: url => vscode.env.openExternal(vscode.Uri.parse(url, true)) });
    await context.secrets.store(YOUTUBE_SECRET, JSON.stringify({ ...signIn.token, client, playlists: signIn.playlists } satisfies Stored));
    return { playlists: signIn.playlists };
}

/** Forgets the sign-in and tells Google to end it. False when Google couldn't be told. */
export async function disconnectYouTube(context: vscode.ExtensionContext): Promise<boolean> {
    const stored = await read(context);
    await context.secrets.delete(YOUTUBE_SECRET);
    return !stored || revokeYouTubeToken(stored.refreshToken);
}

/** The channel's playlists; undefined when YouTube isn't connected or the user hasn't allowed them. */
export async function youTubePlaylists(context: vscode.ExtensionContext): Promise<YouTubePlaylist[] | undefined> {
    return (await read(context))?.playlists ? listYouTubePlaylists(await youTubeUploadTokens(context)) : undefined;
}

/** A token source for one upload; a long upload can outlast one token. */
export async function youTubeUploadTokens(context: vscode.ExtensionContext): Promise<() => Promise<string>> {
    const stored = await read(context);
    if (!stored?.refreshToken || !stored.client?.id) throw new Error('YouTube is not connected. Connect it in DotShare\'s sidebar.');
    return youTubeTokens(stored);
}
