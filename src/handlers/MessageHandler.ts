import * as vscode from 'vscode';
import { DOTSUITE_CONNECT_URL } from '../constants';
import * as path from 'path';
import * as fs from 'fs';
import { HistoryService } from '../services/HistoryService';
import { AnalyticsService } from '../services/AnalyticsService';
import { MediaService } from '../services/MediaService';
import { ConfigHandler } from './ConfigHandler';

import { PostHandler } from './PostHandler';
import { GistHandler } from './GistHandler';
import { Logger } from '../utils/Logger';
import { TokenManager } from '../services/TokenManager';
import { DraftsService } from '../services/DraftsService';
import { DotShareAuth } from '../services/DotShareAuth';
import { IMAGE_TYPES, mediaKind } from '../platforms/media';
import { SchedulerClient } from '../services/SchedulerClient';
import { openDotSuiteLogin, openSignIn } from '../utils/editor-link';
import axios from 'axios';
import { openArticlePreviewLink } from '../services/PreviewLinkService';
import { youTubeFormat } from '../platforms/youtube';
import { connectYouTube, disconnectYouTube, youTubePlaylists } from '../services/YouTubeAccount';

interface Message {
    command: string;
    [key: string]: unknown;
}

export class MessageHandler {
    private configHandler: ConfigHandler;

    private postHandler: PostHandler;
    private gistHandler: GistHandler;
    private draftsService: DraftsService;

    constructor(
        private view: vscode.WebviewView,
        private context: vscode.ExtensionContext,
        historyService: HistoryService,
        analyticsService: AnalyticsService,
        private mediaService: MediaService
    ) {
        // Initialize sub-handlers
        this.draftsService = new DraftsService(context.globalState);
        this.configHandler = new ConfigHandler(view, context);

        this.postHandler = new PostHandler(view, context, historyService, analyticsService, mediaService, this.draftsService);
        this.gistHandler = new GistHandler(view, context);
    }

    public async handleMessage(message: unknown) {
        if (!this.isValidMessage(message)) {
            Logger.error('[MessageHandler] Invalid message format');
            return;
        }
        const cmd = message.command;

        // Smart routing based on command patterns - check specific commands first
        if (cmd.startsWith('share') || cmd === 'generatePost' || cmd === 'loadPostHistory' ||
            cmd === 'loadAnalytics' || cmd.startsWith('schedule') || cmd === 'editScheduledPost' ||
            cmd === 'readMarkdownFile' || cmd === 'resetBlogMarkdown' || cmd === 'loadScheduledPosts' ||
            cmd === 'cancelScheduledPost' || cmd === 'loadOAuthConnections' || cmd === 'openSupportLink' ||
            cmd === 'extractReleaseContext' || cmd === 'generateReleasePost' || cmd === 'applyModelSelection' ||
            cmd === 'fetchAiModels' || cmd === 'loadImageModels' || cmd === 'generateThumbnail' || cmd === 'loadUserCtaLinks' || cmd === 'saveUserCtaLinks' ||
            (cmd.includes('Draft') && !cmd.includes('Gist'))) {
            // Posting and content operations including Drafts
            await this.postHandler.handleMessage(message);
        }
        else if (cmd === 'createGist' || cmd === 'saveGistDraft' || cmd === 'loadGistDrafts' ||
            cmd === 'deleteGistDraft') {
            // GitHub Gist operations
            await this.gistHandler.handleMessage(message);
        }
        else if (cmd === 'clearAllCredentials') {
            // Always confirm in a native modal; a webview message alone never deletes credentials.
            await vscode.commands.executeCommand('dotshare.clearAllCredentials');
        }
        else if (cmd.startsWith('save') || cmd === 'loadConfiguration' || cmd.includes('Api')) {
            // Configuration operations (excluding loadPostHistory and loadAnalytics)
            await this.configHandler.handleMessage(message);
        }
        else {
            // Handle remaining commands directly
            await this.handleOtherCommands(message);
        }
    }

    private async handleOtherCommands(message: Message): Promise<void> {
        const cmd = message.command;

        try {
            switch (cmd) {
                case 'openPublishingLibrary':
                    await vscode.commands.executeCommand('dotshare.openLibrary');
                    break;
                case 'openArticlePreviewLink': {
                    const opened = await openArticlePreviewLink(message.url);
                    await this.view.webview.postMessage({ command: 'articlePreviewLinkResult', opened });
                    break;
                }
                case 'openOAuth': {
                    const platform = message.platform as string;

                    // GitHub Gist uses VS Code's built-in authentication
                    if (platform === 'gist') {
                        await this.handleGitHubGistAuth();
                        return;
                    }
                    // Signs in with Google directly, without dotsuite.dev.
                    if (platform === 'youtube') {
                        const wanted = message.playlists === true;
                        const connected = await connectYouTube(this.context, { ownClient: message.ownClient === true, playlists: wanted });
                        if (connected) {
                            await this.configHandler.handleMessage({ command: 'loadConfiguration' });
                            if (wanted && !connected.playlists) this.sendError('YouTube is connected, but the playlist permission was left unticked. Try again and tick it.');
                            else this.sendSuccess(wanted ? 'Playlists are on.' : 'YouTube connected. Videos upload to the channel you chose.');
                            if (wanted) await this.sendYouTubePlaylists();
                        }
                        return;
                    }

                    const validPlatforms = ['linkedin', 'x'];
                    if (!platform || !validPlatforms.includes(platform)) {
                        this.sendError(`DotShare: Unknown OAuth platform "${platform}"`);
                        return;
                    }
                    const authUrl = `${DOTSUITE_CONNECT_URL}/${platform}?scheme=${encodeURIComponent(vscode.env.uriScheme)}`;
                    Logger.info(`[MessageHandler] DotShare: Opening OAuth for ${platform} → ${authUrl}`);
                    await openSignIn(authUrl);
                    break;
                }

                case 'openSettings':
                    // The accounts and keys are in DotShare's own sidebar.
                    await vscode.commands.executeCommand('dotshareView.focus');
                    break;

                case 'openFullWebview': {
                    const page = (message.action === 'analytics' || message.page === 'analytics') ? 'analytics' : 'post';
                    const options = message.platform ? { platform: message.platform } : {};
                    vscode.commands.executeCommand('dotshare.openFullWebview', page, options);
                    break;
                }

                case 'triggerCodeSnap':
                    vscode.commands.executeCommand('dotshare.codeSnap');
                    break;

                case 'loadYouTubePlaylists':
                    await this.sendYouTubePlaylists();
                    break;

                case 'inspectVideo': {
                    const file = String(message.mediaPath || '');
                    const missing = !fs.existsSync(file);
                    this.view.webview.postMessage({ command: 'videoInspected', mediaPath: file, missing, ...(!missing && youTubeFormat(file)) });
                    break;
                }

                case 'selectVideo':
                    await this.handleSelectVideo(message);
                    break;

                case 'uploadFile':
                    await this.handleUploadFile(message);
                    break;

                case 'uploadLocalImage':
                    await this.handleUploadLocalImage(message);
                    break;

                case 'attachMedia':
                    await this.handleAttachMedia(message);
                    break;

                case 'removeMedia':
                    await this.handleRemoveMedia();
                    break;


                case 'disconnectOAuth': {
                    const platform = message.platform as string;

                    // GitHub Gist
                    if (platform === 'gist') {
                        await TokenManager.clearGitHubToken();
                        this.sendSuccess('✅ GitHub disconnected');
                        // Reload config so UI updates
                        const { ConfigHandler } = await import('./ConfigHandler');
                        const cfgHandler = new ConfigHandler(this.view, this.context);
                        await cfgHandler.handleMessage({ command: 'loadConfiguration' });
                        return;
                    }
                    if (platform === 'youtube') {
                        const revoked = await disconnectYouTube(this.context);
                        await this.configHandler.handleMessage({ command: 'loadConfiguration' });
                        this.sendSuccess(revoked ? 'YouTube disconnected' : 'YouTube disconnected here. Google couldn\'t be told; you can also remove DotShare at myaccount.google.com/connections.');
                        return;
                    }

                    const validPlatforms = ['linkedin', 'x'];
                    if (!platform || !validPlatforms.includes(platform)) {
                        this.sendError(`Unknown platform: ${platform}`);
                        return;
                    }
                    switch (platform) {
                        case 'linkedin':
                            await this.context.secrets.store('linkedinToken', '');
                            break;
                        case 'x':
                            await TokenManager.clearToken(platform as 'x');
                            // Posts stop going through DotSuite; the X connection there stays until
                            // removed in the DotSuite dashboard (Disconnect).
                            await this.context.globalState.update('dotshare.xVia', undefined);
                            break;
                    }
                    // Reload full config so webview reflects disconnected state immediately
                    const { ConfigHandler } = await import('./ConfigHandler');
                    const cfgHandler = new ConfigHandler(this.view, this.context);
                    await cfgHandler.handleMessage({ command: 'loadConfiguration' });
                    this.sendSuccess(`${platform} disconnected`);
                    break;
                }

                case 'setGitHubToken': {
                    const token = message.token as string;
                    if (!token || token.trim().length === 0) {
                        this.sendError('⚠️ Token cannot be empty');
                        return;
                    }
                    try {
                        await TokenManager.setToken('github', token);
                        await this.configHandler.handleMessage({ command: 'loadConfiguration' });
                        this.sendSuccess('✅ GitHub token stored securely!');
                        Logger.info('[MessageHandler] GitHub token saved from manual entry');
                    } catch (error: unknown) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        this.sendError(`Failed to store token: ${errorMessage}`);
                    }
                    break;
                }

                case 'forceRefresh': {
                    const platform = message.platform as 'x';
                    Logger.info(`[MessageHandler] Manual refresh requested for ${platform}`);
                    const success = await TokenManager.forceRefresh(platform);
                    if (success) {
                        this.sendSuccess(`${platform.toUpperCase()} connection refreshed!`);
                        // Reload config to update UI status
                        const { ConfigHandler } = await import('./ConfigHandler');
                        const cfgHandler = new ConfigHandler(this.view, this.context);
                        await cfgHandler.handleMessage({ command: 'loadConfiguration' });
                    } else {
                        this.sendError(`${platform.toUpperCase()} refresh failed. Please try reconnecting.`);
                    }
                    break;
                }

                case 'changeLanguage': {
                    const language = message.language as string || 'en';
                    const validLanguages = ['en', 'ar', 'ru'];
                    if (!validLanguages.includes(language)) {
                        this.sendError(`Invalid language: ${language}`);
                        return;
                    }
                    await this.context.globalState.update('dotshareLanguage', language);

                    let translations = {};
                    try {
                        const filePath = path.join(this.context.extensionPath, 'media', 'locales', `${language}.json`);
                        if (fs.existsSync(filePath)) {
                            translations = JSON.parse(fs.readFileSync(filePath, 'utf8'));
                        }
                    } catch (e) {
                        Logger.warn(`[MessageHandler] Failed to load translations for ${language}`, e);
                    }

                    this.view.webview.postMessage({ command: 'languageChanged', language, translations });
                    this.sendSuccess(`Language changed to ${language}`);
                    break;
                }

                case 'logout': {
                    // 🔴 Emergency logout - show confirmation dialog
                    Logger.info('[MessageHandler] Logout requested from Sidebar');
                    vscode.commands.executeCommand('dotshare.confirmLogout');
                    break;
                }

                case 'fetchProfile': {
                    await this.handleFetchProfile();
                    break;
                }

                case 'connectToDashboard': {
                    await openDotSuiteLogin();
                    break;
                }

                case 'loginWithApiKey': {
                    const token = message.token as string;
                    if (!token) {
                        this.view.webview.postMessage({ command: 'loginResult', success: false, error: 'API key cannot be empty.' });
                        return;
                    }
                    try {
                        await DotShareAuth.storeToken(this.context, token);
                        const verification = await DotShareAuth.verifyToken(this.context);
                        if (verification.valid) {
                            await this.handleFetchProfile();
                            this.view.webview.postMessage({ command: 'loginResult', success: true });
                        } else if (verification.reason === 'server_error') {
                            // Token saved but server unreachable — still show as connected
                            await this.handleFetchProfile();
                            this.view.webview.postMessage({ command: 'loginResult', success: true, warning: 'Server unreachable — key saved, will verify later.' });
                        } else {
                            await DotShareAuth.logout(this.context);
                            this.view.webview.postMessage({ command: 'loginResult', success: false, error: 'Invalid API key. Check it and try again.' });
                        }
                    } catch (error) {
                        const msg = error instanceof Error ? error.message : String(error);
                        this.view.webview.postMessage({ command: 'loginResult', success: false, error: msg });
                    }
                    break;
                }

                default:
                    Logger.info('[MessageHandler] Unhandled command:', cmd);
            }
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.sendError(`Error: ${errorMessage}`);
        }
    }

    private async handleFetchProfile(): Promise<void> {
        try {
            const token = await DotShareAuth.getToken(this.context);
            if (!token) {
                Logger.info("[MessageHandler] No API token found, skipping profile fetch.");
                vscode.window.showInformationMessage("Please log in to view your profile and connect your accounts.", "Log In").then(selection => {
                    if (selection === "Log In") {
                        void openDotSuiteLogin();
                    }
                });
                this.view.webview.postMessage({ command: 'LOGOUT_SUCCESS' });
                return;
            }

            const baseUrl = DotShareAuth.getApiBaseUrl();
            const response = await axios.get(`${baseUrl}/v1/users/me`, {
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                validateStatus: () => true // Prevent axios from throwing on 4xx/5xx
            });

            if (response.status >= 200 && response.status < 300) {
                this.view.webview.postMessage({ command: 'SET_PROFILE', data: response.data });
                // 🔥 Sync connections immediately after profile fetch so UI buttons unlock automatically
                this.postHandler.handleMessage({ command: 'loadOAuthConnections' });
            } else if (response.status === 401) {
                Logger.warn("[MessageHandler] Token invalid or expired (401). Auto-logging out.");
                await DotShareAuth.logout(this.context);
                vscode.window.showErrorMessage("Session expired. Please log in again.");
                this.view.webview.postMessage({ command: 'LOGOUT_SUCCESS' });
            } else {
                Logger.warn(`[MessageHandler] Failed to fetch profile: ${response.status}`);
                vscode.window.showErrorMessage(`Failed to load profile (Status: ${response.status}).`);
            }
        } catch (error: unknown) {
            Logger.error('[MessageHandler] Error fetching profile:', error);
            // Exit loading state gracefully — token may still be valid, just no network
            this.view.webview.postMessage({ command: 'LOGOUT_SUCCESS' });
        }
    }

    /** Picks a video by path: it can be hundreds of MB, and DotSuite's media storage takes images only. */
    /** Fills the composer's playlist list. A failure leaves the rest of the composer usable. */
    private async sendYouTubePlaylists(): Promise<void> {
        try {
            const playlists = await youTubePlaylists(this.context);
            this.view.webview.postMessage({ command: 'youtubePlaylists', allowed: playlists !== undefined, playlists: playlists || [] });
        } catch (error: unknown) {
            this.view.webview.postMessage({ command: 'youtubePlaylists', allowed: true, playlists: [], error: error instanceof Error ? error.message : String(error) });
        }
    }

    private async handleSelectVideo(message: Message): Promise<void> {
        const [uri] = await vscode.window.showOpenDialog({
            canSelectMany: false,
            filters: { 'Videos': ['mp4', 'mov', 'webm'] },
            openLabel: 'Attach Video',
        }) || [];
        if (!uri) return;
        const { size } = await vscode.workspace.fs.stat(uri);
        this.view.webview.postMessage({
            command: 'videoSelected', mediaPath: uri.fsPath, fileName: path.basename(uri.fsPath), fileSize: size, threadIndex: message.threadIndex,
        });
    }

    /**
     * An image picked or dropped in the composer. It is kept on this computer; only an
     * article's image goes to DotSuite's storage (`toCloud`), because Dev.to needs a link.
     */
    private async handleUploadFile(message: Message): Promise<void> {
        await this.attach(message, async () => {
            const file = message.file as { name: string; size: number; type: string; base64Data: string } | undefined;
            if (!file || !file.name || !file.base64Data) throw new Error('Invalid file data provided.');

            // Strip any path components and restrict to safe characters
            const name = file.name
                .replace(/.*[/\\]/, '')             // strip path traversal
                .replace(/[^a-zA-Z0-9._-]/g, '_')  // replace unsafe chars
                .slice(-64);                       // the end holds the extension
            const mediaPath = message.toCloud
                ? await this.uploadToCloud(name, file.base64Data, file.type)
                : await this.mediaService.saveUploadedFile({ name, base64Data: file.base64Data, size: file.size });
            return { mediaPath, fileName: file.name, fileSize: file.size };
        });
    }

    /** An image already on this computer (a CodeSnap) that an article needs as a link. */
    private async handleUploadLocalImage(message: Message): Promise<void> {
        await this.attach(message, async () => {
            const file = String(message.mediaPath || '');
            const kind = mediaKind(file);
            if (kind !== 'image' && kind !== 'gif') throw new Error(`${path.basename(file)} isn't an image.`);
            const bytes = fs.readFileSync(file);
            const mediaPath = await this.uploadToCloud(path.basename(file), bytes.toString('base64'), IMAGE_TYPES[path.extname(file).toLowerCase()]);
            return { mediaPath, fileName: path.basename(file), fileSize: bytes.length };
        });
    }

    /** Runs one attachment and always answers the composer, which holds the post until it does. */
    private async attach(message: Message, run: () => Promise<{ mediaPath: string; fileName: string; fileSize: number }>): Promise<void> {
        const reference = { uploadId: message.uploadId };
        try {
            this.view.webview.postMessage({ command: 'fileUploaded', ...await run(), ...reference });
        } catch (error: unknown) {
            this.view.webview.postMessage({ command: 'uploadFailed', ...reference });
            this.sendError(`The file wasn't attached: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private async uploadToCloud(name: string, base64Data: string, type: string): Promise<string> {
        if (!Object.values(IMAGE_TYPES).includes(type)) throw new Error('Only PNG, JPEG, WebP and GIF images can be used in an article.');
        this.view.webview.postMessage({ command: 'status', status: 'Uploading the image to DotSuite…', type: 'info' });
        const result = await SchedulerClient.uploadMediaBase64(this.context, name, base64Data, type);
        if (!result.success || !result.url) throw new Error(result.message || 'Failed to upload media to server.');
        return result.url;
    }

    private async handleAttachMedia(message: Message): Promise<void> {
        try {
            const mediaFilePath = message.mediaFilePath as string | undefined;
            const mediaFilePaths = message.mediaFilePaths as string[] | undefined;
            const mediaPath = message.mediaPath as string | undefined;
            const fileName = message.fileName as string | undefined;
            const fileSize = message.fileSize as number | undefined;

            if (mediaFilePaths && Array.isArray(mediaFilePaths)) {
                const mediaFiles = mediaFilePaths.map((filePath: string) => ({
                    mediaPath: filePath,
                    mediaFilePath: filePath,
                    fileName: fileName || path.basename(filePath),
                    fileSize: fileSize || 0
                }));

                this.view.webview.postMessage({
                    command: 'mediaAttached',
                    mediaFiles: mediaFiles
                });

                this.sendSuccess(`${mediaFilePaths.length} file(s) attached successfully!`);
            }
            else if (mediaFilePath || mediaPath) {
                const filePath = mediaFilePath || mediaPath || '';
                const mediaFiles = [{
                    mediaPath: mediaPath || filePath,
                    mediaFilePath: filePath,
                    fileName: fileName || path.basename(filePath),
                    fileSize: fileSize || 0
                }];

                this.view.webview.postMessage({
                    command: 'mediaAttached',
                    mediaFiles: mediaFiles
                });

                this.sendSuccess(`File attached successfully!`);
            } else {
                this.sendError('No media files provided for attachment.');
            }
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.sendError(`Error attaching media: ${errorMessage}`);
        }
    }

    private async handleRemoveMedia(): Promise<void> {
        try {
            this.view.webview.postMessage({
                command: 'mediaRemoved'
            });

            this.sendSuccess('Media attachment removed.');
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.sendError(`Error removing media: ${errorMessage}`);
        }
    }
    /**
     * Handle GitHub Gist authentication using VS Code's built-in GitHub provider
     * This is the "magic" — VS Code handles OAuth, token storage, and refresh automatically!
     */
    private async handleGitHubGistAuth(): Promise<void> {
        try {
            Logger.info('[MessageHandler] Starting VS Code GitHub authentication for Gist...');

            // Request GitHub session with 'gist' scope
            // This pops up a dialog asking the user for permission
            const session = await vscode.authentication.getSession('github', ['gist'], { createIfNone: true });

            if (!session || !session.accessToken) {
                this.sendError('Failed to get GitHub authentication token');
                Logger.warn('[MessageHandler] GitHub authentication session is empty');
                return;
            }

            // Store token securely via TokenManager
            await TokenManager.setToken('github', session.accessToken);

            Logger.info('[MessageHandler] ✅ GitHub Gist authentication successful!');
            Logger.info(`[MessageHandler] GitHub user: ${session.account.label}`);

            // Notify UI of successful authentication
            this.view.webview.postMessage({
                command: 'gitHubAuthSuccess',
                user: session.account.label
            });

            this.sendSuccess(`✅ Connected to GitHub as ${session.account.label}`);

        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            Logger.error('[MessageHandler] GitHub authentication failed:', errorMessage);

            // User cancelled the auth dialog or network error
            if (errorMessage.includes('User cancelled')) {
                Logger.info('[MessageHandler] User cancelled GitHub authentication');
                return; // Silent fail for user cancellation
            }

            this.sendError(`GitHub authentication failed: ${errorMessage}`);
        }
    }
    private isValidMessage(message: unknown): message is Message {
        return typeof message === 'object' && message !== null && 'command' in message && typeof (message as Message).command === 'string';
    }

    private sendSuccess(message: string) {
        this.view.webview.postMessage({ command: 'status', status: message, type: 'success' });
    }

    private sendError(message: string) {
        this.view.webview.postMessage({ command: 'status', status: message, type: 'error' });
    }
}
