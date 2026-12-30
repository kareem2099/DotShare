import { secureFetch } from '../security/http';
import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { TierInfo } from '../types';
import { Logger } from '../utils/Logger';
import { DOTSUITE_CORE_API_URL } from '../constants';


export class DotShareAuth {
    private static readonly TOKEN_KEY = 'DOTSHARE_API_TOKEN';
    // Production Railway backend — override with DOTSUITE_API_URL env var for development
    private static API_BASE_URL = process.env.DOTSUITE_API_URL || DOTSUITE_CORE_API_URL;
    
    private static cachedTierInfo: TierInfo | null = null;
    private static tierFetchedAt = 0;
    private static _context: vscode.ExtensionContext | null = null;
    // Note: _context is set via setContext() for future ban-check use
    public static getContext() { return this._context; }

    /** Call once during activation to allow ban checks from inside auth methods. */
    public static setContext(ctx: vscode.ExtensionContext): void {
        this._context = ctx;
    }

    /**
     * Hash the VS Code machine ID for privacy before sending as a header.
     * SHA-256(machineId) — one-way, no PII transmitted.
     */
    public static getHashedMachineId(): string {
        try {
            return crypto
                .createHash('sha256')
                .update(vscode.env.machineId)
                .digest('hex');
        } catch {
            return '';
        }
    }

    /**
     * Build standard headers for all API requests.
     * Includes Authorization and X-Machine-Id.
     */
    public static async buildHeaders(
        context: vscode.ExtensionContext,
        extra?: Record<string, string>
    ): Promise<Record<string, string>> {
        const token = await this.getToken(context);
        return {
            'Content-Type': 'application/json',
            ...(token ? { 'Authorization': `Bearer ${token}` } : {}),
            'X-Machine-Id': this.getHashedMachineId(),
            ...extra,
        };
    }

    /**
     * Check if an API response indicates a ban.
     * If banned: persists state to globalState, shows blocking modal, returns true.
     * Caller should abort if this returns true.
     */
    public static async handleBannedResponse(
        response: Response,
        context: vscode.ExtensionContext
    ): Promise<boolean> {
        if (response.status !== 403) return false;

        let data: Record<string, unknown> = {};
        try { data = (await response.clone().json()) as Record<string, unknown>; } catch { /* ignore */ }

        if (data.banned !== true) return false;

        const reason = (data.reason as string) ?? 'Terms of Service violation';

        // Persist across restarts
        await context.globalState.update('dotshare.banned', true);
        await context.globalState.update('dotshare.banReason', reason);

        // Disable all dotshare commands
        await vscode.commands.executeCommand('setContext', 'dotshare.accountActive', false);

        Logger.warn('[DotShareAuth] Account banned by server:', reason);

        // Show blocking modal
        vscode.window.showErrorMessage(
            `⛔ DotShare: Account Terminated\n\n${reason}\n\nContact: kareem209907@gmail.com`,
            { modal: true }
        );

        return true;
    }

    /**
     * Configure the API base URL (useful for testing or remote backends)
     */
    public static setApiBaseUrl(url: string): void {
        this.API_BASE_URL = url;
        Logger.info(`[DotShareAuth] API base URL set to: ${url}`);
    }

    /**
     * Get the current API base URL
     */
    public static getApiBaseUrl(): string {
        return this.API_BASE_URL;
    }

    /** Checks the format of a new key and undoes URL encoding. Throws when it can't be a DotSuite key. */
    private static parseToken(token: string): string {
        // Validate token format before storing
        if (!token || typeof token !== 'string') {
            throw new Error('Invalid token: token must be a non-empty string');
        }

        // URL decode the token in case it was URL-encoded during transmission
        const decodedToken = decodeURIComponent(token);
        
        
        // Validate token format: should start with 'ds_prod_' and be 56 chars total
        if (!decodedToken.startsWith('ds_prod_') || decodedToken.length !== 56) {
            throw new Error(`Invalid token format: expected ds_prod_* with length 56, got length ${decodedToken.length}`);
        }

        return decodedToken;
    }

    /**
     * Checks a new key with DotSuite, then saves it. A key DotSuite rejects is never saved, so
     * the current sign-in stays. When DotSuite can't be reached the key is saved unchecked.
     */
    public static async signIn(context: vscode.ExtensionContext, token: string): ReturnType<typeof DotShareAuth.verifyToken> {
        const key = this.parseToken(token);
        const verification = await this.verifyToken(context, key);
        if (verification.valid || verification.reason === 'server_error') await this.storeToken(context, key);
        return verification;
    }

    /**
     * Store the token in secure storage.
     */
    public static async storeToken(context: vscode.ExtensionContext, token: string): Promise<void> {
        await context.secrets.store(this.TOKEN_KEY, this.parseToken(token));
        this.cachedTierInfo = null;
        Logger.info('[DotShareAuth] Token stored successfully.');
        // Fetch and cache tier info immediately after storing
        await this.fetchTierInfo(context);
    }

    /**
     * Retrieve the stored token.
     */
    public static async getToken(context: vscode.ExtensionContext): Promise<string | undefined> {
        return await context.secrets.get(this.TOKEN_KEY);
    }

    /**
     * Verify the saved token, or a new one before it is saved, by pinging the backend.
     *
     * Returns:
     *  - `{ valid: true }`                           → token accepted by backend
     *  - `{ valid: false, reason: 'unauthorized' }`  → backend rejected the token (401/403)
     *  - `{ valid: false, reason: 'server_error' }`  → backend 5xx or unreachable
     */
    public static async verifyToken(
        context: vscode.ExtensionContext,
        candidate?: string
    ): Promise<{ valid: boolean; reason?: 'unauthorized' | 'server_error' | 'banned' }> {
        const token = candidate ?? await this.getToken(context);
        if (!token) {
            Logger.warn('[DotShareAuth] No token found for verification');
            return { valid: false, reason: 'unauthorized' };
        }

        try {
            const url = `${this.API_BASE_URL}/v1/ping`;
            Logger.info(`[DotShareAuth] Verifying token with backend at: ${url}`);

            const response = await secureFetch(url, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                    'X-Machine-Id': this.getHashedMachineId(),
                },
                signal: AbortSignal.timeout(10_000),
            });

            if (response.ok) {
                Logger.info('[DotShareAuth] Token verification successful');
                return { valid: true };
            }

            // Check for ban response before anything else
            if (await this.handleBannedResponse(response, context)) {
                return { valid: false, reason: 'banned' };
            }

            const responseText = await response.text().catch(() => '');
            Logger.warn(
                `[DotShareAuth] Token verification failed: HTTP ${response.status} — ${responseText}`
            );

            if (response.status === 401 || response.status === 403) {
                return { valid: false, reason: 'unauthorized' };
            }

            return { valid: false, reason: 'server_error' };

        } catch (error) {
            Logger.error('[DotShareAuth] Error verifying token (network):', error);
            return { valid: false, reason: 'server_error' };
        }
    }

    /**
     * Fetch user tier and quota information from the billing endpoint.
     */
    public static async fetchTierInfo(context: vscode.ExtensionContext): Promise<TierInfo | null> {
        const token = await this.getToken(context);
        if (!token) {
            Logger.warn('[DotShareAuth] Cannot fetch tier info: No token found.');
            return null;
        }

        try {
            const response = await secureFetch(`${this.API_BASE_URL}/v1/billing/status`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${token}`
                }
            });

            if (response.ok) {
                const data = await response.json() as TierInfo;
                this.cachedTierInfo = data;
                this.tierFetchedAt = Date.now();
                Logger.info('[DotShareAuth] Tier info fetched successfully:', data);
                return data;
            } else {
                Logger.warn('[DotShareAuth] Failed to fetch tier info. Status:', response.status);
                return null;
            }
        } catch (error) {
            Logger.error('[DotShareAuth] Error fetching tier info:', error);
            return null;
        }
    }

    /**
     * Get the cached tier info (or fetch if not available).
     */
    public static async getTierInfo(context: vscode.ExtensionContext): Promise<TierInfo | null> {
        if (this.cachedTierInfo && Date.now() - this.tierFetchedAt < 60_000) {
            return this.cachedTierInfo;
        }
        return await this.fetchTierInfo(context);
    }

    /**
     * Clear the stored token.
     */
    public static async logout(context: vscode.ExtensionContext): Promise<void> {
        await context.secrets.delete(this.TOKEN_KEY);
        this.cachedTierInfo = null;
        Logger.info('[DotShareAuth] Logged out successfully.');
    }
}
