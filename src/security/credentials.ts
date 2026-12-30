import type * as vscode from 'vscode';
import type { SocialPlatform, SavedApiConfiguration } from '../types';

export const AI_PROVIDERS = ['gemini', 'openai', 'claude', 'xai', 'deepseek', 'openrouter'] as const;
export const PLATFORM_SECRET_KEYS: Record<SocialPlatform, readonly string[]> = {
    linkedin: ['linkedinToken'],
    telegram: ['telegramBot', 'telegramChat'],
    x: ['xAccessToken', 'xAccessSecret'],
    discord: ['discordWebhook'],
    bluesky: ['blueskyIdentifier', 'blueskyPassword'],
    mastodon: ['mastodonInstance', 'mastodonToken'],
    devto: ['devtoApiKey'],
    youtube: ['youtubeAccount'],
};
export const ALL_SECRET_KEYS = [
    ...Object.values(PLATFORM_SECRET_KEYS).flat(),
    ...AI_PROVIDERS.map(provider => `${provider}ApiKey`),
    'discordWebhookUrl', // Previous storage name; also removed during migration.
    'xRefreshToken', 'x_expires_at', 'linkedin_expires_at', 'githubToken',
    'DOTSHARE_API_TOKEN',
];

export function isPlatform(value: unknown): value is SocialPlatform {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(PLATFORM_SECRET_KEYS, value);
}

/** Never copy arbitrary properties or credential values into a webview response. */
/** True when a set name is a key: one of the set's own values, or a long token with no spaces, letters and digits. */
export function nameLooksLikeKey(name: string, values: string[] = []): boolean {
    const trimmed = name.trim();
    if (values.some(value => value.length >= 8 && (trimmed.includes(value) || value.includes(trimmed) && trimmed.length >= 8))) return true;
    return trimmed.length >= 20 && !/\s/.test(trimmed) && /[A-Za-z]/.test(trimmed) && /\d/.test(trimmed);
}
/** Values that name an account rather than unlock it; the sidebar shows them in full. */
const ACCOUNT_FIELDS = new Set(['telegramChat', 'blueskyIdentifier', 'mastodonInstance']);
export const CREDENTIAL_LABELS: Record<string, string> = {
    linkedinToken: 'Access token', telegramBot: 'Bot token', telegramChat: 'Chat ID', xAccessToken: 'Access token',
    xAccessSecret: 'Access secret', discordWebhook: 'Webhook', blueskyIdentifier: 'Handle', blueskyPassword: 'App password',
    mastodonInstance: 'Instance', mastodonToken: 'Access token', devtoApiKey: 'API key',
};
/** Only the last 4 characters, so a key can be recognized; short values show nothing. */
export function lastFour(value: string): string {
    return value.length > 8 ? `••••${value.slice(-4)}` : '••••';
}
function credentialHints(config: SavedApiConfiguration): { label: string; value: string }[] {
    const credentials = config.credentials as unknown as Record<string, string>;
    return PLATFORM_SECRET_KEYS[config.platform].flatMap(key => typeof credentials[key] === 'string' && credentials[key]
        ? [{ label: CREDENTIAL_LABELS[key] ?? key, value: ACCOUNT_FIELDS.has(key) ? credentials[key] : lastFour(credentials[key]) }] : []);
}
/** A name that is really a key is never sent to the sidebar. */
function publicName(config: SavedApiConfiguration): string {
    const values = Object.values(config.credentials as unknown as Record<string, string>).filter(value => typeof value === 'string');
    return nameLooksLikeKey(config.name, values) ? 'Hidden name (it looked like a key)' : config.name;
}
export function publicApiConfiguration(config: SavedApiConfiguration) {
    return {
        id: config.id, name: publicName(config), platform: config.platform, keys: credentialHints(config),
        created: config.created, lastUsed: config.lastUsed, isDefault: config.isDefault,
        hasCredentials: PLATFORM_SECRET_KEYS[config.platform].every(key =>
            !!(config.credentials as unknown as Record<string, string>)[key]),
    };
}

export async function credentialStatus(secrets: vscode.SecretStorage): Promise<Record<string, boolean>> {
    const status: Record<string, boolean> = {};
    for (const key of ALL_SECRET_KEYS) status[key] = !!await secrets.get(key);
    return status;
}
