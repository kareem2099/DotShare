import { secureFetch } from '../security/http';
import * as vscode from 'vscode';
import { DotShareAuth } from './DotShareAuth';
import { PostData, SocialPlatform, ScheduledPost } from '../types';
import { Logger } from '../utils/Logger';
import FormData from 'form-data';
import axios from 'axios';
import { normalizeMastodonInstance } from '../platforms/mastodon';
import { normalizeBlueskyIdentifier } from '../platforms/bluesky';
import { createHash } from 'crypto';
import { redactSensitiveText } from '../security/redaction';

/** What happened to one platform's credential during a sync. */
export interface CredentialSyncResult {
    platform: SocialPlatform;
    status: 'synced' | 'refused' | 'other_account' | 'failed';
    account?: string;
    message?: string;
}

export interface FailedPost { id: string; text_preview?: string; platforms?: string[]; scheduled_at?: string; last_error?: string; advice?: string }

export const MASTODON_CONSENT_KEY = 'dotshare.cloudMastodonConsentGiven';

export class SchedulerClient {
    
    /**
     * Get API base URL (delegates to DotShareAuth for consistency)
     */
    private static getApiBaseUrl(): string {
        return DotShareAuth.getApiBaseUrl();
    }

    /**
     * Uploads media (base64) to the Cloudflare R2 bucket via the Rust backend.
     * Returns the public media_url.
     */
    public static async uploadMediaBase64(
        context: vscode.ExtensionContext,
        fileName: string,
        base64Data: string,
        contentType: string
    ): Promise<{ success: boolean; url?: string; message?: string }> {
        const token = await DotShareAuth.getToken(context);
        if (!token) {
            return { success: false, message: 'Not authenticated with DotSuite.' };
        }

        try {
            // Convert base64 to Buffer
            const buffer = Buffer.from(base64Data, 'base64');

            // Build FormData
            const formData = new FormData();
            formData.append('file', buffer, {
                filename: fileName,
                contentType: contentType
            });

            // Use axios — native fetch doesn't handle the form-data npm package
            // correctly: the multipart boundary is missing/broken in the request body.
            const response = await axios.post(
                `${this.getApiBaseUrl()}/v1/media/upload`,
                formData,
                {
                    headers: {
                        'Authorization': `Bearer ${token}`,
                        ...formData.getHeaders(), // sets correct Content-Type + boundary
                    },
                    maxBodyLength: Infinity,
                    validateStatus: () => true,
                }
            );

            if (response.status >= 200 && response.status < 300) {
                const data = response.data as { media_url: string };
                Logger.info('[SchedulerClient] Media uploaded successfully:', data.media_url);
                return { success: true, url: data.media_url };
            } else {
                Logger.warn(`[SchedulerClient] Failed to upload media (${response.status}):`, JSON.stringify(response.data));
                return { success: false, message: `Upload failed: ${response.status} - ${JSON.stringify(response.data)}` };
            }
        } catch (error) {
            Logger.error('[SchedulerClient] Error uploading media:', error);
            const errorMessage = error instanceof Error ? error.message : String(error);
            return { success: false, message: `Network error: ${errorMessage}` };
        }
    }

    /**
     * Sends saved credentials to DotSuite for cloud scheduling, after consent. Only
     * credentials that changed since the last successful sync are sent; DotSuite signs
     * in with each one and keeps the stored one if it's refused or for another account.
     * X isn't synced: DotSuite reaches X through Connect on dotsuite.dev.
     */
    public static async syncLocalCredentials(context: vscode.ExtensionContext, platforms: SocialPlatform[], options: { replaceAccount?: SocialPlatform[]; connected?: string[] } = {}): Promise<CredentialSyncResult[]> {
        if (!context.globalState.get<boolean>('dotshare.cloudCredentialsConsentGiven', false)) return [];
        if (new URL(this.getApiBaseUrl()).protocol !== 'https:') throw new Error('Credential sync requires HTTPS');
        const token = await DotShareAuth.getToken(context);
        if (!token) return [];

        const results: CredentialSyncResult[] = [];
        for (const platform of platforms) {
            if (platform === 'mastodon' && context.globalState.get<boolean>(MASTODON_CONSENT_KEY) !== true) continue;
            const credToken = await this.localCredential(context, platform);
            if (!credToken) continue;
            const sentKey = `dotshare.cloudSynced.${platform}`;
            const digest = createHash('sha256').update(`${platform}\0${credToken}`).digest('hex');
            const replace = options.replaceAccount?.includes(platform) === true;
            // Unchanged since the last successful sync, and DotSuite still has it: nothing to send.
            const stillThere = !options.connected || options.connected.includes(platform);
            if (!replace && stillThere && await context.secrets.get(sentKey) === digest) continue;

            try {
                const res = await secureFetch(`${this.getApiBaseUrl()}/v1/credentials`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
                    body: JSON.stringify({ platform, token: credToken, source: 'extension', replace_account: replace }),
                });
                const body = await res.json().catch(() => undefined) as { account?: { name?: string }; error?: { message?: string } } | undefined;
                if (res.ok) {
                    await context.secrets.store(sentKey, digest);
                    results.push({ platform, status: 'synced', account: body?.account?.name });
                    Logger.info(`[SchedulerClient] DotSuite checked and saved the ${platform} credential`);
                } else {
                    const message = redactSensitiveText(body?.error?.message || `DotSuite answered ${res.status}`).slice(0, 300);
                    const status = res.status === 409 ? 'other_account' : res.status === 422 ? 'refused' : 'failed';
                    results.push({ platform, status, message });
                    Logger.warn(`[SchedulerClient] The ${platform} credential wasn't saved: ${res.status}`);
                }
            } catch (err) {
                results.push({ platform, status: 'failed', message: 'DotSuite could not be reached. Nothing was changed.' });
                Logger.error(`[SchedulerClient] Error syncing credential for ${platform}:`, err);
            }
        }
        return results;
    }

    /** The value DotSuite stores for a platform, from VS Code's secret storage. */
    private static async localCredential(context: vscode.ExtensionContext, platform: SocialPlatform): Promise<string | undefined> {
        const both = async (a: string, b: string, join: (x: string, y: string) => string): Promise<string | undefined> => {
            const [x, y] = [await context.secrets.get(a), await context.secrets.get(b)];
            return x && y ? join(x, y) : undefined;
        };
        switch (platform) {
            case 'telegram': return both('telegramBot', 'telegramChat', (bot, chat) => `${bot}::${chat}`);
            case 'devto': return (await context.secrets.get('devtoApiKey')) || undefined;
            case 'bluesky': return both('blueskyIdentifier', 'blueskyPassword', (id, pw) => `${normalizeBlueskyIdentifier(id)}::${pw}`);
            case 'mastodon': return both('mastodonInstance', 'mastodonToken', (instance, t) => `${normalizeMastodonInstance(instance)}::${t}`);
            case 'linkedin': return (await context.secrets.get('linkedinToken')) || undefined;
            default: return undefined;
        }
    }

    /** Recent failed cloud posts, with DotSuite's reason and advice. */
    public static async getFailedPosts(context: vscode.ExtensionContext): Promise<FailedPost[]> {
        const token = await DotShareAuth.getToken(context);
        if (!token) return [];
        try {
            const res = await secureFetch(`${this.getApiBaseUrl()}/v1/posts?status=failed&limit=10`, {
                method: 'GET',
                headers: { 'Authorization': `Bearer ${token}`, 'X-Machine-Id': DotShareAuth.getHashedMachineId() },
            });
            if (!res.ok) return [];
            const data = await res.json() as { posts?: FailedPost[] };
            return (data.posts ?? []).filter(p => typeof p.id === 'string');
        } catch (error) {
            Logger.warn('[SchedulerClient] Could not read failed posts', error);
            return [];
        }
    }

    /**
     * Schedule a new post via the Rust backend.
     */
    public static async schedulePost(
        context: vscode.ExtensionContext,
        postData: PostData,
        platforms: SocialPlatform[],
        scheduledTime: string // Expected as an ISO string
    ): Promise<{ success: boolean; message?: string; errorCode?: string }> {
        const token = await DotShareAuth.getToken(context);
        if (!token) {
            return { success: false, message: 'Not authenticated with DotSuite. Please set your token in settings.' };
        }

        try {
            const response = await secureFetch(`${this.getApiBaseUrl()}/v1/posts/schedule`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`,
                    'X-Machine-Id': DotShareAuth.getHashedMachineId(),
                },
                body: JSON.stringify({
                    text: postData.text,
                    media_urls: postData.media || [],
                    platforms: platforms,
                    has_video: false,
                    scheduled_at: scheduledTime
                })
            });

            if (await DotShareAuth.handleBannedResponse(response, context)) {
                return { success: false, message: 'Account terminated.', errorCode: 'ACCOUNT_TERMINATED' };
            }

            if (response.ok) {
                Logger.info('[SchedulerClient] Post scheduled successfully');
                return { success: true };
            } else {
                const errorText = await response.text();
                Logger.warn('[SchedulerClient] Failed to schedule post:', { status: response.status, errorText });
                
                try {
                    const errorData = JSON.parse(errorText) as { error?: { code?: string, message?: string } };
                    if (errorData?.error?.code) {
                        return { 
                            success: false, 
                            message: errorData.error.message || response.statusText, 
                            errorCode: errorData.error.code 
                        };
                    }
                } catch {
                    // Not JSON, fallback to generic
                }
                
                return { success: false, message: `Server error: ${response.statusText}` };
            }
        } catch (error) {
            Logger.error('[SchedulerClient] Error scheduling post:', error);
            const errorMessage = error instanceof Error ? error.message : String(error);
            return { success: false, message: `Network error: ${errorMessage}` };
        }
    }

    /**
     * Fetch all pending scheduled posts.
     */
    public static async getPendingPosts(context: vscode.ExtensionContext): Promise<ScheduledPost[]> {
        const token = await DotShareAuth.getToken(context);
        if (!token) return [];

        try {
            const response = await secureFetch(`${this.getApiBaseUrl()}/v1/posts?status=pending`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'X-Machine-Id': DotShareAuth.getHashedMachineId(),
                }
            });

            if (await DotShareAuth.handleBannedResponse(response, context)) {
                return [];
            }

            if (response.ok) {
                const data = await response.json() as { posts: ScheduledPost[] } | ScheduledPost[];
                return Array.isArray(data) ? data : (data.posts || []);
            } else {
                Logger.warn('[SchedulerClient] Failed to fetch pending posts:', response.status);
                return [];
            }
        } catch (error) {
            Logger.error('[SchedulerClient] Error fetching pending posts:', error);
            return [];
        }
    }

    /**
     * Cancel a scheduled post.
     */
    public static async cancelPost(context: vscode.ExtensionContext, postId: string): Promise<boolean> {
        const token = await DotShareAuth.getToken(context);
        if (!token) return false;

        try {
            const response = await secureFetch(`${this.getApiBaseUrl()}/v1/posts/${postId}`, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'X-Machine-Id': DotShareAuth.getHashedMachineId(),
                }
            });

            if (await DotShareAuth.handleBannedResponse(response, context)) {
                return false;
            }

            if (response.ok) {
                Logger.info(`[SchedulerClient] Post ${postId} cancelled successfully.`);
                return true;
            } else {
                Logger.warn(`[SchedulerClient] Failed to cancel post ${postId}:`, response.status);
                return false;
            }
        } catch (error) {
            Logger.error(`[SchedulerClient] Error cancelling post ${postId}:`, error);
            return false;
        }
    }

    /**
     * Fetch the list of platform names the user has connected via OAuth.
     * Used by the webview to disable schedule buttons for unconnected platforms.
     * Returns an empty array when unauthenticated or on network error (fail-silent).
     */
    public static async getConnections(context: vscode.ExtensionContext): Promise<string[]> {
        const token = await DotShareAuth.getToken(context);
        if (!token) return [];

        try {
            const response = await secureFetch(`${this.getApiBaseUrl()}/v1/oauth/connections`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'X-Machine-Id': DotShareAuth.getHashedMachineId(),
                }
            });

            if (await DotShareAuth.handleBannedResponse(response, context)) {
                return [];
            }

            if (response.ok) {
                const data = await response.json() as { connected_platforms: string[] };
                Logger.info('[SchedulerClient] Connected platforms:', data.connected_platforms);
                return data.connected_platforms ?? [];
            } else {
                Logger.warn('[SchedulerClient] Failed to fetch connections:', response.status);
                return [];
            }
        } catch (error) {
            Logger.error('[SchedulerClient] Error fetching connections:', error);
            return [];
        }
    }
}
