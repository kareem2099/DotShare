import axios from 'axios';
import { AccountStore, Account } from './accounts';
import { AgentCloud, usd } from './cloud';
import { redactSensitiveText } from '../security/redaction';
import { normalizeBlueskyIdentifier } from '../platforms/bluesky';

const cleanIdentity = (identity: string): string => [...redactSensitiveText(identity)].map(char => {
    const code = char.codePointAt(0)!;
    return code < 32 || (code >= 127 && code <= 159) ? ' ' : char;
}).join('').trim();

export interface AccountCheck {
    id: string; platform: string; status: 'pass' | 'warn' | 'fail'; identity?: string; message: string; fix?: string;
}
export type CheckAccount = (store: AccountStore, account: Account) => Promise<AccountCheck>;

/** Identity checks only: no posts, uploads, scheduling or credential sync. An expiring X sign-in is refreshed first. */
export const checkAccount: CheckAccount = async (store, account) => {
    const base = { id: account.id, platform: account.platform };
    const browser = ['linkedin', 'x', 'youtube'].includes(account.platform);
    const fix = `Reconnect in your terminal: dotshare-agent accounts ${browser ? 'connect' : 'add'} ${account.id} --platform ${account.platform}`;
    try {
        const credentials = await store.freshCredentials(account.id);
        if (account.platform === 'x' && credentials.via === 'dotsuite') {
            const usage = await new AgentCloud(store).xUsage();
            return { ...base, status: usage.remaining_micros > 0 ? 'pass' : 'warn', identity: 'DotSuite',
                message: `Posts through DotSuite. ${usd(usage.remaining_micros)} of this month's ${usd(usage.budget_micros)} X budget left; ${usage.posts_today} of ${usage.daily_post_limit} posts used today.` };
        }
        if (account.platform === 'youtube') {
            // The upload permission can't read the channel; a fresh token proves Google still accepts the sign-in.
            await store.youTubeRefresher(credentials.refreshToken, { id: credentials.clientId, secret: credentials.clientSecret });
            return { ...base, status: 'pass', message: 'Google accepts the sign-in. DotShare doesn\'t read the channel, so it can\'t show its name.' };
        }
        const options = { timeout: 10000, maxRedirects: 0 };
        const bearer = { ...options, headers: { Authorization: `Bearer ${credentials.accessToken}` } };
        let identity: unknown;
        switch (account.platform) {
            case 'mastodon': {
                const { data } = await axios.get(`${credentials.instance}/api/v1/accounts/verify_credentials`, bearer);
                identity = data.acct; break;
            }
            case 'x': {
                const { data } = await axios.get('https://api.x.com/2/users/me', bearer);
                identity = data.data?.username; break;
            }
            case 'linkedin': {
                const { data } = await axios.get('https://api.linkedin.com/v2/userinfo', bearer);
                identity = data.name || data.sub; break;
            }
            case 'telegram': {
                const { data } = await axios.get(`https://api.telegram.org/bot${credentials.botToken}/getMe`, options);
                if (!data.ok) throw new Error('Telegram identity check failed.');
                identity = data.result?.username;
                const chat = await axios.get(`https://api.telegram.org/bot${credentials.botToken}/getChat`, { ...options, params: { chat_id: credentials.chatId } });
                if (!chat.data.ok) throw new Error('Telegram destination check failed.');
                break;
            }
            case 'discord': {
                const { data } = await axios.get(credentials.webhookUrl, options);
                identity = data.id && (data.name || `Webhook ${data.id}`); break;
            }
            case 'devto': {
                const { data } = await axios.get('https://dev.to/api/users/me', { ...options, headers: { 'api-key': credentials.apiKey } });
                identity = data.username; break;
            }
            case 'bluesky': {
                // Signs in with the app password, which proves it still works. This
                // creates a session and posts nothing.
                const { data } = await axios.post('https://bsky.social/xrpc/com.atproto.server.createSession',
                    { identifier: normalizeBlueskyIdentifier(credentials.identifier), password: credentials.password }, options);
                if (typeof data.did !== 'string' || !data.did.startsWith('did:')) throw new Error('Bluesky returned no account.');
                identity = typeof data.handle === 'string' && data.handle ? `@${data.handle}` : data.did; break;
            }
        }
        if (typeof identity !== 'string' || !identity.trim() || identity.length > 256) throw new Error('Platform returned no usable identity.');
        const expiresAt = Number(credentials.expiresAt || 0) * 1000;
        if (expiresAt && !credentials.refreshToken && expiresAt - Date.now() < 7 * 24 * 60 * 60 * 1000) {
            const days = Math.max(0, Math.floor((expiresAt - Date.now()) / 86400000));
            return { ...base, status: 'warn', identity: cleanIdentity(identity), message: `Account identity verified, but the sign-in expires in ${days} day(s).`, fix };
        }
        return { ...base, status: 'pass', identity: cleanIdentity(identity), message: 'Account identity verified. Posting permissions were not exercised.' };
    } catch (error) {
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        // Never return raw request URLs, response bodies, or library errors. Bluesky's
        // one-line reason is the exception: it says what was wrong with the sign-in.
        if (status === 403 && account.platform === 'mastodon') return { ...base, status: 'warn', message: 'The token cannot read its own profile, so its identity was not verified. Posting with write:statuses and write:media may still work.', fix: 'Recreate the Mastodon application token with the profile scope (or read:accounts) in addition to write:statuses and write:media.' };
        if (status === 403) return { ...base, status: 'warn', message: 'The platform denied the identity lookup. Read permissions or API-plan access may be missing; posting may still work.', fix: 'Check the platform token scopes and API access plan.' };
        if ((status === 400 || status === 401) && account.platform === 'bluesky') {
            const said = blueskyReason(error);
            const why = status === 401 ? 'The app password may have been deleted or mistyped.' : 'Check that the handle looks like name.bsky.social or your own domain.';
            return { ...base, status: 'fail', message: `Bluesky refused the handle and app password${said ? ` ("${said}")` : ''}. ${why}`, fix: `Create an app password in Bluesky (Settings → Privacy and security → App passwords), then: dotshare-agent accounts add ${account.id} --platform bluesky` };
        }
        return { ...base, status: 'fail', message: status === 401 ? 'The platform rejected authentication. The credential may be invalid or expired.'
            : status === 429 ? 'The platform rate-limited this check. Wait before trying doctor again.'
                : 'Could not verify this account. Check the OS keyring, credentials, destination and network access.', fix };
    }
};

/** Bluesky's own reason for refusing a sign-in, as one short redacted line. */
function blueskyReason(error: unknown): string {
    const said = axios.isAxiosError(error) ? (error.response?.data as { message?: unknown } | undefined)?.message : undefined;
    if (typeof said !== 'string') return '';
    return redactSensitiveText(said.replace(/[\p{Cc}"]/gu, ' ').replace(/\s+/g, ' ').trim()).slice(0, 200);
}
