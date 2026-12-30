import * as vscode from 'vscode';
import { DOTSUITE_CORE_API_URL } from '../constants';
import { DotShareAuth } from '../services/DotShareAuth';
import { finishSignIn, type SignInTarget } from '../services/SignInState';
import { TokenManager } from '../services/TokenManager';
import { X_VIA_KEY } from '../services/XViaDotSuite';
import { Logger } from '../utils/Logger';

interface SignInView {
    refreshAccounts(): void;
    postToSidebar(message: { command: string }): void;
}

/** False, with nothing changed, unless this answers a sign-in the user started in DotShare. */
async function startedHere(context: vscode.ExtensionContext, target: SignInTarget, params: URLSearchParams): Promise<boolean> {
    const result = await finishSignIn(context, target, params.get('nonce'));
    if (result === 'refused') {
        Logger.warn(`[SignIn] Refused a ${target} link that doesn't match a sign-in started here`);
        vscode.window.showWarningMessage('DotShare: This sign-in link has expired or wasn\'t started from DotShare, so nothing was changed. To connect an account, press Connect in DotShare.');
    }
    return result === 'accepted';
}

/** Handles `<editor>://freerave.dotshare/login` (DotSuite) and `/auth` (LinkedIn, X). */
export async function handleSignInLink(context: vscode.ExtensionContext, uri: vscode.Uri, view: SignInView): Promise<void> {
    Logger.info(`[SignIn] Path: ${uri.path}`);

    if (uri.path === '/login') {
        const params = new URLSearchParams(uri.query);
        const token = params.get('token');

        if (token) {
            if (!await startedHere(context, 'dotsuite', params)) return;
            try {
                // Saved only if DotSuite accepts it, so a bad key never replaces a working one.
                const verification = await DotShareAuth.signIn(context, token);

                if (verification.valid) {
                    const tierInfo = await DotShareAuth.fetchTierInfo(context);
                    vscode.window.showInformationMessage(`✓ DotShare: Successfully connected to DotSuite Cloud! (Tier: ${tierInfo?.tier || 'Unknown'})`);
                    vscode.commands.executeCommand('workbench.view.extension.dotshare-container');

                    // Push fetchProfile to the sidebar so the cloud section
                    // switches immediately from "logged out" → "logged in"
                    view.postToSidebar({ command: 'fetchProfile' });
                    view.refreshAccounts();
                } else if (verification.reason === 'server_error') {
                    // 5xx or network error — the token may be fine, don't delete it
                    Logger.warn('[SignIn] Backend unreachable during token verification — keeping token, will retry on next use');
                    // Still push fetchProfile so the sidebar can show a partial connected state
                    view.postToSidebar({ command: 'fetchProfile' });
                    vscode.window.showWarningMessage(
                        '⚠️ DotShare: Could not reach the DotSuite server to verify your key. ' +
                        'The key has been saved — your connection will be confirmed automatically once the server is back online.',
                        'Retry Now'
                    ).then(async (sel) => {
                        if (sel === 'Retry Now') {
                            const retry = await DotShareAuth.verifyToken(context);
                            if (retry.valid) {
                                vscode.window.showInformationMessage('✓ DotShare: Connection verified successfully!');
                                vscode.commands.executeCommand('workbench.view.extension.dotshare-container');
                                view.postToSidebar({ command: 'fetchProfile' });
                            } else if (retry.reason === 'unauthorized') {
                                vscode.window.showErrorMessage('❌ DotShare: Security Alert — Invalid token. Please generate a new key.');
                                await DotShareAuth.logout(context);
                                view.postToSidebar({ command: 'LOGOUT_SUCCESS' });
                            }
                        }
                    });
                } else {
                    Logger.warn('[SignIn] DotSuite rejected the new key; it was not saved');
                    vscode.window.showErrorMessage('DotShare: DotSuite didn\'t accept this sign-in, so nothing was changed. Please connect again.');
                }
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                vscode.window.showErrorMessage(`❌ DotShare: Failed to process authentication: ${errorMessage}`);
            }
        } else {
            vscode.window.showErrorMessage('DotShare: Invalid login callback — missing token.');
        }
        return;
    }

    if (uri.path !== '/auth') return;

    const params = new URLSearchParams(uri.query);
    const platform = params.get('platform');
    const accessToken = params.get('access_token');
    const refreshToken = params.get('refresh_token');
    const expiresIn = params.get('expires_in');
    const expiresAt = params.get('expires_at');
    const shouldRefreshSoon = params.get('should_refresh_soon') === 'true';
    const warning = params.get('warning');

    if (platform !== 'linkedin' && platform !== 'x') {
        vscode.window.showErrorMessage('DotShare: Invalid auth callback — unknown platform.');
        return;
    }
    if (!await startedHere(context, platform, params)) return;

    // X connected on DotSuite: no token comes back; posts go through DotSuite.
    if (platform === 'x' && params.get('via') === 'dotsuite' && !accessToken) {
        await context.globalState.update(X_VIA_KEY, 'dotsuite');
        for (const key of ['xAccessToken', 'xRefreshToken', 'x_expires_at']) await context.secrets.delete(key);
        await context.globalState.update('x_should_refresh_soon', undefined);
        view.refreshAccounts();
        vscode.window.showInformationMessage('DotShare: X is connected through your DotSuite account. Each post is charged to your plan\'s monthly X budget.');
        return;
    }

    if (!accessToken) {
        vscode.window.showErrorMessage('DotShare: Invalid auth callback — missing token.');
        return;
    }

    try {
        switch (platform) {
            case 'linkedin':
                await context.secrets.store('linkedinToken', accessToken);
                break;
            case 'x':
                await TokenManager.storeToken(
                    'x',
                    accessToken,
                    refreshToken ?? undefined,
                    expiresIn ? Number(expiresIn) : undefined,
                    expiresAt ? Number(expiresAt) : undefined,
                    shouldRefreshSoon
                );
                if (warning === 'refresh_token_missing_reauth_required') {
                    vscode.window.showWarningMessage(
                        'DotShare: X refresh token was lost during rotation due to an auth server interruption. Your current session will work, but you must reconnect soon to avoid losing access.',
                        'Reconnect Now'
                    ).then(sel => {
                        if (sel === 'Reconnect Now') vscode.commands.executeCommand('dotshare.openFullWebview', 'settings', { platform: 'x' });
                    });
                }
                break;
        }

        // 🔐 Sync OAuth token to dotsuite-core so the website can show it as connected
        try {
            const apiKey = await DotShareAuth.getToken(context);
            if (apiKey && context.globalState.get<boolean>('dotshare.cloudCredentialsConsentGiven', false)) {
                const syncPayload = {
                    platform,
                    access_token: accessToken,
                    ...(refreshToken && { refresh_token: refreshToken }),
                    ...(expiresIn && { expires_in: Number(expiresIn) }),
                };

                const syncResponse = await fetch(`${DOTSUITE_CORE_API_URL}/v1/oauth/save`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${apiKey}`,
                        'X-Machine-Id': DotShareAuth.getHashedMachineId(),
                    },
                    body: JSON.stringify(syncPayload),
                });

                if (!syncResponse.ok) {
                    Logger.warn(`[SignIn] Failed to sync ${platform} token to dotsuite-core (HTTP ${syncResponse.status})`);
                    // Don't fail the entire flow; token is stored locally
                } else {
                    Logger.info(`[SignIn] ✅ ${platform} token synced to dotsuite-core`);
                }
            }
        } catch (syncError) {
            const errorMessage = syncError instanceof Error ? syncError.message : String(syncError);
            Logger.warn(`[SignIn] Failed to sync ${platform} token:`, errorMessage);
            // Don't fail; token is stored locally
        }

        view.refreshAccounts();

        const platformName = platform.charAt(0).toUpperCase() + platform.slice(1);
        vscode.window.showInformationMessage(
            `✓ ${platformName} connected successfully!`,
            'Open Hub'
        ).then(sel => {
            if (sel === 'Open Hub') {
                vscode.commands.executeCommand('workbench.view.extension.dotshare-container');
            }
        });

        Logger.info(`[SignIn] OAuth callback: ${platform} token saved`);

    } catch (error) {
        Logger.error('[SignIn] URI Handler error', error);
        vscode.window.showErrorMessage('DotShare: Failed to save token. Please try again.');
    }
}
