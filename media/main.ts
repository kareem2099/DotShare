import { DOTSUITE_CONNECT_URL } from '../src/constants';
/**
 * DotShare Sidebar — Activity Bar WebView (Platforms/Settings only)
 * Entry point for media/index.html → compiled to media/app.js
 *
 * Architecture note:
 *   - This sidebar only manages platform credentials & OAuth.
 *   - "Create Post" and "Analytics" are separate full webviews (activity bar panels).
 *   - Clicking "✨ Create Post" on any card sends `openFullWebview { action:'createPost' }`.
 */

// ── VS Code API ──────────────────────────────────────────────
interface VsCodeApiSidebar {
    postMessage(msg: unknown): void;
}

const vscodeSidebar = ((): VsCodeApiSidebar => {
    const w = typeof window !== 'undefined' ? (window as any) : undefined;
    const g = typeof globalThis !== 'undefined' ? (globalThis as any) : undefined;
    if (w?.vscodeSidebar) return w.vscodeSidebar;
    if (g?.vscodeSidebar) return g.vscodeSidebar;
    // Fallback: should not happen in prod
    return { postMessage: (msg: unknown) => console.warn('[DotShare] vscodeSidebar not ready') };
})();

// ── DOM Element Cache ────────────────────────────────────────
const _elCache: Record<string, HTMLElement | null> = {};
function getEl<T extends HTMLElement>(id: string): T | null {
    if (_elCache[id] === undefined) _elCache[id] = document.getElementById(id);
    return _elCache[id] as T | null;
}

// ── Status Toast ─────────────────────────────────────────────
let statusTimer: ReturnType<typeof setTimeout> | undefined;
/** Fields whose new value was just sent; their badge confirms the save once the extension reports it stored. */
const justSaved = new Set<string>();
function showStatus(message: string, type: 'success' | 'error' | 'info' = 'info'): void {
    const el = getEl('statusMessage');
    if (!el) return;
    el.textContent = message;
    el.className = `status-message ${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.style.display = 'block';
    // A new message gets its own full time on screen instead of the previous one's remainder.
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { el.style.display = 'none'; }, type === 'error' ? 8000 : 4000);
}

// ── Value Helpers ────────────────────────────────────────────
function getValue(id: string): string {
    return (getEl<HTMLInputElement>(id)?.value ?? '').trim();
}

function setInputValue(id: string, value: string): void {
    const el = getEl<HTMLInputElement>(id);
    if (el && value !== undefined) el.value = value;
}

function renderCredentialStatus(id: string, saved: boolean): void {
    const input = getEl<HTMLInputElement>(id);
    if (!input) return;
    const pendingReplacement = !!input.value.trim();
    input.hidden = saved && !pendingReplacement;
    input.style.display = saved && !pendingReplacement ? 'none' : '';
    input.placeholder = 'Enter a new value';
    let badge = document.getElementById(`${id}SavedStatus`);
    if (!badge) {
        badge = document.createElement('div');
        badge.id = `${id}SavedStatus`;
        badge.className = 'credential-saved-status';
        input.before(badge);
    }
    const confirmed = saved && justSaved.delete(id);
    badge.textContent = confirmed ? '✓ New key saved' : saved ? '🔒 Key Saved & Active' : '';
    badge.classList.toggle('just-saved', confirmed);
    badge.hidden = !saved;
    if (confirmed) setTimeout(() => {
        if (!badge || !badge.classList.contains('just-saved')) return;
        badge.textContent = '🔒 Key Saved & Active'; badge.classList.remove('just-saved');
    }, 5000);
    let change = document.getElementById(`${id}ReplaceKey`);
    if (!change) {
        change = document.createElement('button');
        change.id = `${id}ReplaceKey`;
        change.className = 'credential-change-btn';
        change.setAttribute('type', 'button');
        change.textContent = 'Change saved key';
        change.addEventListener('click', () => {
            input.hidden = false;
            input.style.display = '';
            input.value = '';
            input.placeholder = 'Enter a replacement; leave blank to keep saved key';
            input.focus();
            change!.hidden = true;
            change!.style.display = 'none';
        });
        input.after(change);
    }
    change.hidden = !saved;
    change.style.display = saved && !pendingReplacement ? '' : 'none';
}

// ── send ─────────────────────────────────────────────────────
function send(msg: Record<string, unknown>): void {
    try {
        vscodeSidebar.postMessage(msg);
    } catch (e) {
        console.error('[DotShare] postMessage failed', e);
    }
}

// ── Platform Credential Savers ───────────────────────────────
const platformSavers: Record<string, () => void> = {
    linkedin: () => send({ command: 'saveLinkedinToken', linkedinToken: getValue('linkedinToken') }),
    telegram: () => send({ command: 'saveTelegramCredentials', telegramBot: getValue('telegramBot'), telegramChat: getValue('telegramChat') }),
    x: () => send({ command: 'saveXCredentials', xAccessToken: getValue('xAccessToken'), xAccessSecret: getValue('xAccessSecret') }),

    bluesky: () => send({ command: 'saveBlueSkyCredentials', blueskyIdentifier: getValue('blueskyIdentifier'), blueskyPassword: getValue('blueskyPassword') }),
    mastodon: () => send({ command: 'saveMastodonCredentials', mastodonInstance: getValue('mastodonInstance'), mastodonToken: getValue('mastodonToken') }),
    discord: () => send({ command: 'saveDiscordWebhook', discordWebhookUrl: getValue('discordWebhook') }),
    devto: () => send({ command: 'saveDevToCredentials', devtoApiKey: getValue('devtoApiKey') }),
};

// ── Article publisher (Dev.to) — mirrors media/webview ─────────
const BLOG_BTN_LABEL_DEVTO = '🚀 Publish to Dev.to';

function getBlogBodyText(): string {
    return getEl<HTMLTextAreaElement>('blog-body')?.value.trim() || '';
}

function revealBlogPublisherUi(): void {
    const preview = getEl('blog-preview');
    if (preview) preview.style.display = 'block';
    const devtoCard = getEl('blog-publish-devto-card');
    if (devtoCard) devtoCard.style.display = 'block';
    updateBlogPublishButtonsState();
}

function updateBlogPublishButtonsState(): void {
    const has = getBlogBodyText().length > 0;
    const bDev = getEl<HTMLButtonElement>('btn-publish-blog-devto');
    if (bDev) bDev.disabled = !has;
}

function resetBlogPublishUi(): void {
    const has = getBlogBodyText().length > 0;
    const bDev = getEl<HTMLButtonElement>('btn-publish-blog-devto');
    if (bDev) {
        bDev.disabled = !has;
        bDev.textContent = BLOG_BTN_LABEL_DEVTO;
    }
}

function sendBlogShare(platform: 'devto', publishStatus: string): void {
    const postText = getBlogBodyText();
    if (!postText) {
        showStatus('No article body to publish. Read a Markdown file or paste content first.', 'error');
        return;
    }
    const title = getValue('blog-title');
    const tagsInput = getValue('blog-tags');
    const tags = tagsInput ? tagsInput.split(',').map(t => t.trim()).filter(Boolean) : undefined;
    const description = getEl<HTMLTextAreaElement>('blog-description')?.value.trim();
    const coverImage = getValue('blog-cover-image');
    const canonicalUrl = getValue('blog-canonical-url');
    const series = getValue('blog-series');
    send({
        command: 'shareBlog',
        platforms: [platform],
        post: postText,
        title: title || undefined,
        tags,
        description: description || undefined,
        coverImage: coverImage || undefined,
        canonicalUrl: canonicalUrl || undefined,
        series: series || undefined,
        publishStatus,
        published: publishStatus === 'published',
    });
    showStatus('Publishing article…', 'info');
}

function wireBlogPublishButton(btn: HTMLButtonElement | null, platform: 'devto', getStatus: () => string): void {
    if (!btn) return;
    btn.addEventListener('click', () => {
        try {
            const publishStatus = getStatus() || 'draft';
            btn.disabled = true;
            btn.textContent = '⏳ Publishing...';
            sendBlogShare(platform, publishStatus);
        } catch (e) {
            console.error('[DotShare Sidebar] Publish error', e);
            showStatus('Failed to publish article', 'error');
            resetBlogPublishUi();
        }
    });
}

// ── OAuth ────────────────────────────────────────────────────
function openOAuth(platform: string): void {
    send({ command: 'openOAuth', platform });
    showStatus(`Opening ${platform} OAuth…`, 'info');
}

function disconnectOAuth(platform: string): void {
    send({ command: 'disconnectOAuth', platform });
    showStatus(`Disconnected from ${platform}`, 'success');
}

// ── OAuth Button UI Sync ─────────────────────────────────────
// Platforms that use OAuth (connect/disconnect flow)
const OAUTH_PLATFORMS = ['linkedin', 'x', 'youtube', 'gist'] as const;
type OAuthPlatform = typeof OAUTH_PLATFORMS[number];

function updateOAuthButtons(tokenMap: Record<string, boolean | undefined>): void {
    OAUTH_PLATFORMS.forEach(platform => {
        const hasToken = !!(tokenMap[platform]);
        const connectBtn = getEl(`oauthConnect_${platform}`);
        const disconnectBtn = getEl(`oauthDisconnect_${platform}`);
        if (connectBtn) connectBtn.style.display = hasToken ? 'none' : 'inline-flex';
        if (disconnectBtn) disconnectBtn.style.display = hasToken ? 'inline-block' : 'none';
        // A saved token can have expired, so it can be replaced without disconnecting first.
        const againBtn = getEl(`oauthConnect_${platform}_again`);
        if (againBtn) againBtn.style.display = hasToken ? 'inline-flex' : 'none';
    });
}

// ── Apply Translations ───────────────────────────────────────
function applyTranslations(dict: Record<string, string>): void {
    document.querySelectorAll('[data-key]').forEach(el => {
        const key = el.getAttribute('data-key');
        if (!key || !dict[key]) return;
        if (el.tagName === 'INPUT') {
            (el as HTMLInputElement).placeholder = dict[key];
        } else {
            el.textContent = dict[key];
        }
    });
}

// ── Saved APIs Modal ─────────────────────────────────────────
let _currentSavedApisPlatform = '';
const PLATFORM_NAMES: Record<string, string> = {
    linkedin: 'LinkedIn', telegram: 'Telegram', x: 'X', discord: 'Discord', bluesky: 'Bluesky',
    mastodon: 'Mastodon', devto: 'Dev.to', youtube: 'YouTube', gist: 'GitHub Gist',
};

function openSavedApisModal(platform: string): void {
    _currentSavedApisPlatform = platform;
    document.getElementById('inlineApiForm')?.remove();
    const platformNameEl = getEl('currentPlatformName');
    if (platformNameEl) platformNameEl.textContent = `— ${PLATFORM_NAMES[platform] ?? platform}`;
    send({ command: 'loadSavedApis', platform });
}

/** The fields a saved set holds; account fields are shown in full, keys only by their last 4 characters. */
const SET_FIELDS: Record<string, Array<{ key: string; label: string; secret: boolean }>> = {
    linkedin: [{ key: 'linkedinToken', label: 'Access token', secret: true }],
    telegram: [{ key: 'telegramBot', label: 'Bot token', secret: true }, { key: 'telegramChat', label: 'Chat ID', secret: false }],
    x: [{ key: 'xAccessToken', label: 'Access token', secret: true }, { key: 'xAccessSecret', label: 'Access secret', secret: true }],
    discord: [{ key: 'discordWebhook', label: 'Webhook URL', secret: true }],
    bluesky: [{ key: 'blueskyIdentifier', label: 'Handle', secret: false }, { key: 'blueskyPassword', label: 'App password', secret: true }],
    mastodon: [{ key: 'mastodonInstance', label: 'Instance URL', secret: false }, { key: 'mastodonToken', label: 'Access token', secret: true }],
    devto: [{ key: 'devtoApiKey', label: 'API key', secret: true }],
};

function renderSavedApis(savedApis: Array<{ id: string; name: string; isDefault?: boolean; keys?: Array<{ label: string; value: string }> }>): void {
    const listEl = getEl('savedApisList');
    if (!listEl) return;
    if (!savedApis.length) {
        listEl.innerHTML = '<div class="no-saved-apis"><p>No saved key sets yet.</p></div>';
    } else {
        listEl.innerHTML = savedApis.map(api => `
            <div class="saved-api-item">
                <div class="saved-api-info">
                    <span class="saved-api-name">${escapeHtml(api.name)}</span>
                    ${api.isDefault ? '<span style="color:var(--success);font-size:10px;">Default</span>' : ''}
                    ${(api.keys ?? []).map(hint => `<span class="saved-api-key">${escapeHtml(hint.label)} <code>${escapeHtml(hint.value)}</code></span>`).join('')}
                </div>
                <div class="saved-api-actions">
                    <button class="btn btn-sm btn-secondary" data-action="loadApi" data-id="${escapeHtml(api.id)}">Load</button>
                    <button class="btn btn-sm btn-ghost" data-action="deleteApi" data-id="${escapeHtml(api.id)}">Delete</button>
                </div>
            </div>
        `).join('');

        // Wire delegated clicks
        listEl.querySelectorAll('[data-action]').forEach(btn => {
            btn.addEventListener('click', () => {
                const action = btn.getAttribute('data-action');
                const id = btn.getAttribute('data-id') ?? '';
                if (action === 'loadApi') {
                    send({ command: 'loadApiConfig', apiId: id });
                    showStatus('Loading configuration…', 'info');
                    const modal = getEl('savedApisModal');
                    if (modal) modal.style.display = 'none';
                } else if (action === 'deleteApi') {
                    send({ command: 'deleteApiConfig', apiId: id });
                }
            });
        });
    }
    const modal = getEl('savedApisModal');
    if (modal) modal.style.display = 'flex';
}

function escapeHtml(str: string): string {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Cloud Auth Section State ─────────────────────────────────
function showCloudLoading(): void {
    const load = getEl('cloud-loading'); const out = getEl('cloud-out'); const inn = getEl('cloud-in');
    if (load) load.style.display = 'flex';
    if (out) out.style.display = 'none';
    if (inn) inn.style.display = 'none';
}

function showCloudOut(): void {
    const load = getEl('cloud-loading'); const inn = getEl('cloud-in'); const out = getEl('cloud-out');
    if (load) load.style.display = 'none';
    if (inn) inn.style.display = 'none';
    if (out) out.style.display = 'block';
    // Reset error + form
    const err = getEl('cloud-auth-error'); if (err) { err.style.display = 'none'; err.textContent = ''; }
    const form = getEl('api-key-form'); if (form) form.style.display = 'none';
    const inp = getEl<HTMLInputElement>('cloud-api-key-input'); if (inp) inp.value = '';
}

function showCloudIn(data: { name?: string; email?: string; tier?: string; posts_used?: number; post_quota?: number; images_used?: number; image_quota?: number; provider?: string }): void {
    const keyInput = getEl<HTMLInputElement>('cloud-api-key-input');
    if (keyInput) keyInput.value = '';
    const load = getEl('cloud-loading'); const out = getEl('cloud-out'); const inn = getEl('cloud-in');
    if (load) load.style.display = 'none';
    if (out) out.style.display = 'none';
    if (inn) inn.style.display = 'block';
    // Populate
    const nameEl = getEl('cloud-display-name'); if (nameEl) nameEl.textContent = data.name || 'DotSuite User';
    const emailEl = getEl('cloud-display-email'); if (emailEl) emailEl.textContent = data.email || '';
    const tierEl = getEl('cloud-display-tier');
    if (tierEl) { const t = (data.tier || 'free').toLowerCase(); tierEl.textContent = t.charAt(0).toUpperCase() + t.slice(1); tierEl.setAttribute('data-tier', t); }
    const avatarEl = getEl('cloud-avatar');
    if (avatarEl) { if (data.provider === 'github') avatarEl.textContent = '🐙'; else if (data.provider === 'google') avatarEl.textContent = '🔵'; else avatarEl.textContent = '✉️'; }
    const fmtQuota = (used: number | undefined, quota: number | undefined) => { const q = Number(quota || 0); const u = Number(used || 0); return q >= 4294967295 ? `${u} / ∞` : `${u} / ${q}`; };
    const postsEl = getEl('cloud-posts-stat'); if (postsEl) postsEl.textContent = `${fmtQuota(data.posts_used, data.post_quota)} posts`;
    const imagesEl = getEl('cloud-images-stat'); if (imagesEl) imagesEl.textContent = `${fmtQuota(data.images_used, data.image_quota)} images`;
}

// ── Auth Server Health Check ────────────────────────────────
let authServerHealthy = true;

async function checkAuthServerHealth(): Promise<void> {
    try {
        const response = await fetch(`${DOTSUITE_CONNECT_URL}/health`, {
            method: 'GET',
            signal: AbortSignal.timeout(5000), // 5 second timeout
        });
        authServerHealthy = response.ok;
    } catch (error) {
        console.warn('[Server Health] Auth server is down or unreachable:', error instanceof Error ? error.message : String(error));
        authServerHealthy = false;
    }
    setOAuthButtonsState();
}

function setOAuthButtonsState(): void {
    // YouTube signs in with Google directly, so it works while dotsuite.dev is down.
    const oauthBtns = document.querySelectorAll<HTMLButtonElement>('[id^="oauthConnect_"]:not([data-direct])');
    const serverStatusMsg = 'Server Under Maintenance - OAuth temporarily unavailable';

    oauthBtns.forEach(btn => {
        if (!authServerHealthy) {
            btn.disabled = true;
            btn.title = serverStatusMsg;
            btn.style.opacity = '0.5';
            btn.style.cursor = 'not-allowed';
            btn.classList.add('oauth-disabled');
        } else {
            btn.disabled = false;
            btn.title = '';
            btn.style.opacity = '1';
            btn.style.cursor = 'pointer';
            btn.classList.remove('oauth-disabled');
        }
    });
}

// ── Event Listeners ──────────────────────────────────────────
function initEventListeners(): void {

    // ① Auto-Save on Blur (replacing old data-save buttons)
    const blurAutoSaves: Record<string, string> = {
        linkedinToken: 'linkedin',
        telegramBot: 'telegram',
        telegramChat: 'telegram',
        xAccessToken: 'x',
        xAccessSecret: 'x',
        discordWebhook: 'discord',
        blueskyIdentifier: 'bluesky',
        blueskyPassword: 'bluesky',
        mastodonInstance: 'mastodon',
        mastodonToken: 'mastodon',
        devtoApiKey: 'devto'
    };

    Object.entries(blurAutoSaves).forEach(([inputId, platform]) => {
        const input = getEl<HTMLInputElement>(inputId);
        if (input) {
            input.addEventListener('blur', () => {
                const saver = platformSavers[platform];
                if (saver && input.value.trim()) {
                    saver();
                    Object.keys(blurAutoSaves).filter(id => blurAutoSaves[id] === platform).forEach(id => {
                        const field = getEl<HTMLInputElement>(id);
                        if (field?.value.trim()) justSaved.add(id);
                        if (field) field.value = '';
                    });
                }
            });
            // Enter saves too, so a pasted key doesn't wait for the field to lose focus.
            input.addEventListener('keydown', event => {
                if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
            });
        }
    });

    getEl<HTMLInputElement>('githubToken')?.addEventListener('blur', () => {
        const input = getEl<HTMLInputElement>('githubToken');
        if (input?.value.trim()) {
            send({ command: 'setGitHubToken', token: input.value.trim() });
            input.value = '';
        }
    });

    // ② OAuth connect (id pattern: oauthConnect_<platform>)
    document.querySelectorAll<HTMLElement>('[id^="oauthConnect_"]').forEach(btn => {
        btn.addEventListener('click', () => {
            if (!authServerHealthy && !btn.hasAttribute('data-direct')) {
                showStatus('Server under maintenance. OAuth temporarily unavailable.', 'error');
                return;
            }
            const platform = btn.getAttribute('data-platform');
            if (platform) openOAuth(platform);
        });
    });

    getEl('youtubeClientFile')?.addEventListener('click', () => send({ command: 'openOAuth', platform: 'youtube', ownClient: true }));

    // ③ OAuth disconnect
    document.querySelectorAll<HTMLElement>('[id^="oauthDisconnect_"]').forEach(btn => {
        btn.addEventListener('click', () => {
            const platform = btn.getAttribute('data-platform');
            if (platform) disconnectOAuth(platform);
        });
    });

    // ③-B OAuth Refresh
    document.querySelectorAll<HTMLElement>('[id^="oauthRefresh_"]').forEach(btn => {
        btn.addEventListener('click', () => {
            const platform = btn.getAttribute('data-platform');
            if (platform) {
                send({ command: 'forceRefresh', platform });
                showStatus(`Refreshing ${platform} connection…`, 'info');
            }
        });
    });

    // ④ OAuth advanced toggle (show/hide manual token input)
    document.querySelectorAll<HTMLElement>('[id^="oauthAdvancedToggle_"]').forEach(toggle => {
        toggle.addEventListener('click', () => {
            const platform = toggle.id.replace('oauthAdvancedToggle_', '');
            const content = getEl(`oauthAdvancedContent_${platform}`);
            const icon = toggle.querySelector<HTMLElement>('.toggle-icon');
            if (!content) return;
            const opening = content.style.display === 'none' || content.style.display === '';
            content.style.display = opening ? 'block' : 'none';
            if (icon) icon.textContent = opening ? '⌃' : '⌄';
        });
    });

    // ⑤ "✨ Create Post" button on each card → open full webview
    document.querySelectorAll<HTMLElement>('.create-post-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const platform = btn.getAttribute('data-platform') ?? '';
            send({ command: 'openFullWebview', action: 'createPost', platform });
            showStatus(`Opening post editor…`, 'info');
        });
    });

    // ⑥ "📚 Saved APIs" per platform
    document.querySelectorAll<HTMLElement>('.saved-apis-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const platform = btn.getAttribute('data-platform') ?? '';
            if (platform) openSavedApisModal(platform);
        });
    });

    // ⑦ Saved APIs modal — close
    getEl('closeSavedApisModal')?.addEventListener('click', () => {
        const modal = getEl('savedApisModal');
        if (modal) modal.style.display = 'none';
    });

    // ⑧ Add New API config button (renders inline form in modal body)
    getEl('addNewApiSetBtn')?.addEventListener('click', () => {
        const body = document.querySelector<HTMLElement>('#savedApisModal .modal-body');
        if (!body) return;
        if (body.querySelector('#inlineApiForm')) return;
        const fields = SET_FIELDS[_currentSavedApisPlatform] ?? [];
        const form = document.createElement('div');
        form.id = 'inlineApiForm';
        form.style.cssText = 'margin-top:12px;padding-top:12px;border-top:1px solid var(--border-color);';
        form.innerHTML = `
            <div class="input-group">
                <label for="apiSetName">Name for this set</label>
                <input type="text" id="apiSetName" maxlength="40" autocomplete="off" spellcheck="false" placeholder="Personal, Work…">
                <p class="saved-apis-intro" style="margin:6px 0 0;">Who this set belongs to. Every field below is needed, because Load switches to all of them.</p>
            </div>
            ${fields.map(field => `
            <div class="input-group">
                <label for="set-${field.key}">${field.label}</label>
                <input type="${field.secret ? 'password' : 'text'}" id="set-${field.key}" data-set-key="${field.key}" autocomplete="off" spellcheck="false" required placeholder="${field.label}">
            </div>`).join('')}
            <div style="display:flex;gap:8px;margin-top:8px;">
                <button class="primary-btn" id="saveApiSetBtn" style="font-size:12px;padding:7px 14px;">💾 Save</button>
                <button class="secondary-btn" id="cancelApiEditBtn" style="font-size:12px;padding:7px 12px;">Cancel</button>
            </div>
        `;
        body.appendChild(form);
        form.querySelector('#saveApiSetBtn')?.addEventListener('click', () => {
            const name = (document.getElementById('apiSetName') as HTMLInputElement)?.value?.trim();
            if (!name) { showStatus('Please enter a name', 'error'); return; }
            if (name.length >= 20 && !/\s/.test(name) && /[A-Za-z]/.test(name) && /\d/.test(name)) {
                showStatus('That name looks like a key. Name the set something like Personal or Work; the keys are saved with it.', 'error');
                return;
            }
            // The extension confirms or explains the failure (for example, no saved key to store yet).
            // Load activates every field of a set, so each one the platform needs is required.
            const inputs = [...form.querySelectorAll<HTMLInputElement>('[data-set-key]')];
            const missing = inputs.find(input => !input.value.trim());
            if (missing) { showStatus(`Enter the ${missing.labels?.[0]?.textContent ?? 'missing value'}.`, 'error'); missing.focus(); return; }
            const credentials: Record<string, string> = {};
            inputs.forEach(input => { credentials[input.dataset.setKey!] = input.value.trim(); input.value = ''; });
            send({ command: 'saveApiSet', name, platform: _currentSavedApisPlatform, credentials });
            form.remove();
        });
        form.querySelector('#cancelApiEditBtn')?.addEventListener('click', () => form.remove());
    });

    // ⑨ Close any modal on backdrop click
    document.querySelectorAll<HTMLElement>('.modal').forEach(modal => {
        modal.addEventListener('click', e => {
            if (e.target === modal) modal.style.display = 'none';
        });
    });

    // ⑫ Language select
    getEl('languageSelect')?.addEventListener('change', e => {
        const lang = (e.target as HTMLSelectElement).value;
        send({ command: 'changeLanguage', language: lang });
    });


    // ⑭ Quick action buttons (if present in sidebar)
    getEl('openPostBtn')?.addEventListener('click', () => {
        send({ command: 'openFullWebview', action: 'createPost' });
    });
    getEl('openAnalyticsBtn')?.addEventListener('click', () => {
        send({ command: 'openFullWebview', action: 'analytics' });
    });

    // ── Cloud Auth Buttons ───────────────────────────────────────
    getEl('btn-connect-dashboard')?.addEventListener('click', () => {
        send({ command: 'connectToDashboard' });
        showStatus('Opening DotSuite login page…', 'info');
    });

    getEl('btn-toggle-api-key')?.addEventListener('click', () => {
        const form = getEl('api-key-form');
        if (!form) return;
        const visible = form.style.display !== 'none';
        form.style.display = visible ? 'none' : 'block';
        if (!visible) { const inp = getEl<HTMLInputElement>('cloud-api-key-input'); if (inp) inp.focus(); }
    });

    getEl('btn-cancel-apikey')?.addEventListener('click', () => {
        const form = getEl('api-key-form');
        if (form) form.style.display = 'none';
        const inp = getEl<HTMLInputElement>('cloud-api-key-input');
        if (inp) inp.value = '';
    });

    getEl('btn-connect-apikey')?.addEventListener('click', () => {
        const key = (getEl<HTMLInputElement>('cloud-api-key-input')?.value || '').trim();
        if (!key) { showStatus('Please enter your API key', 'error'); return; }
        const btn = getEl<HTMLButtonElement>('btn-connect-apikey');
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Connecting…'; }
        send({ command: 'loginWithApiKey', token: key });
    });

    // Also allow Enter key in api key input
    getEl<HTMLInputElement>('cloud-api-key-input')?.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Enter') getEl<HTMLButtonElement>('btn-connect-apikey')?.click();
    });

    getEl('btn-cloud-disconnect')?.addEventListener('click', () => {
        send({ command: 'logout' });
    });

    // The extension asks for confirmation in a native dialog before deleting anything.
    getEl('btn-clear-all-credentials')?.addEventListener('click', () => {
        send({ command: 'clearAllCredentials' });
    });

    // Check auth server health on startup
    checkAuthServerHealth();

    // Periodically check server health (every 30 seconds)
    setInterval(() => {
        checkAuthServerHealth();
    }, 30000);
}

// ── Message Handler ──────────────────────────────────────────
window.addEventListener('message', (event: MessageEvent) => {
    const msg = event.data as Record<string, any>;
    if (!msg?.command) return;

    switch (msg.command) {

        case 'updateConfiguration': {
            const status = (msg.credentialsSaved || {}) as Record<string, boolean>;
            const fields: Record<string, string> = {
                linkedinToken: 'linkedinToken', telegramBot: 'telegramBot', telegramChat: 'telegramChat',
                xAccessToken: 'xAccessToken', xAccessSecret: 'xAccessSecret', discordWebhook: 'discordWebhook',
                blueskyIdentifier: 'blueskyIdentifier', blueskyPassword: 'blueskyPassword', devtoApiKey: 'devtoApiKey',
                mastodonInstance: 'mastodonInstance', mastodonToken: 'mastodonToken',
                githubToken: 'githubToken',
            };
            Object.entries(fields).forEach(([id, key]) => renderCredentialStatus(id, !!status[key]));
            updateOAuthButtons({ linkedin: status.linkedinToken, x: status.xAccessToken, youtube: status.youtubeAccount, gist: !!msg.githubConnected });

            // Language select sync
            if (msg.language) {
                const sel = getEl<HTMLSelectElement>('languageSelect');
                if (sel) sel.value = msg.language;
            }

            // Translations
            if (msg.translations) applyTranslations(msg.translations);

            // AEGIS 1.4.0: Proactive Refresh Badges & Expiry Dates
            ['linkedin', 'x'].forEach(plt => {
                const soon = msg[`${plt}ShouldRefreshSoon`];
                const expiresAt = msg[`${plt}ExpiresAt`];
                updateAegisStatus(plt, soon, expiresAt);
            });
            break;
        }

        case 'languageChanged':
            if (msg.translations) applyTranslations(msg.translations);
            if (msg.language) {
                const sel = getEl<HTMLSelectElement>('languageSelect');
                if (sel) sel.value = msg.language;
            }
            break;

        case 'status':
            if (msg.type === 'error') justSaved.clear();
            if (msg.status && msg.type) showStatus(msg.status, msg.type);
            if (msg.type === 'error') {
                // error handling
            }
            break;

        case 'updatePost':
            if (msg.post) {
                const blogBodyEl = getEl<HTMLTextAreaElement>('blog-body');
                if (blogBodyEl) blogBodyEl.value = String(msg.post);
                updateBlogPublishButtonsState();
                showStatus('Article body updated', 'success');
            }
            break;

        case 'revealBlogPublisher':
            revealBlogPublisherUi();
            break;

        case 'updateBlogFrontmatter': {
            const fm = msg.frontmatter as {
                title?: string;
                tags?: string[];
                description?: string;
                cover_image?: string;
                canonical_url?: string;
                series?: string;
                published?: boolean;
            };
            if (!fm) break;
            if (fm.title) setInputValue('blog-title', fm.title);
            if (fm.tags?.length) setInputValue('blog-tags', fm.tags.join(', '));
            if (fm.description) {
                const el = getEl<HTMLTextAreaElement>('blog-description');
                if (el) el.value = fm.description;
            }
            if (fm.cover_image) setInputValue('blog-cover-image', fm.cover_image);
            if (fm.canonical_url) setInputValue('blog-canonical-url', fm.canonical_url);
            if (fm.series) setInputValue('blog-series', fm.series);
            if (fm.published !== undefined) {
                const v = fm.published ? 'published' : 'draft';
                const sd = getEl<HTMLSelectElement>('blog-publish-status-devto');
                if (sd) sd.value = v;
            }
            showStatus('Frontmatter loaded', 'success');
            break;
        }

        case 'shareComplete':
            // reset UI handled elsewhere
            break;

        case 'savedApisLoaded':
            if (Array.isArray(msg.savedApis)) renderSavedApis(msg.savedApis);
            break;

        case 'oauthTokenReceived':
            // Called after OAuth callback completes — update UI immediately
            if (msg.platform && msg.connected) {
                updateOAuthButtons({ [msg.platform]: true });
                showStatus(`${msg.platform} connected successfully!`, 'success');
            }
            break;

        case 'gitHubAuthSuccess':
            updateOAuthButtons({ gist: true });
            break;

        // Extension host pushing us to re-fetch profile (e.g. after URI login callback)
        case 'fetchProfile':
            send({ command: 'fetchProfile' });
            break;

        case "SET_PROFILE": {
            const data = msg.data;
            if (!data) break;

            // ✅ Update cloud auth section to logged-in state
            showCloudIn(data);
            break;
        }

        case "loginResult": {
            const btn = getEl<HTMLButtonElement>('btn-connect-apikey');
            if (btn) { btn.disabled = false; btn.textContent = '✓ Connect'; }
            if (!msg.success) {
                const err = getEl('cloud-auth-error');
                if (err) { err.textContent = String(msg.error || 'Connection failed.'); err.style.display = 'block'; }
            }
            break;
        }

        case 'credentialsCleared': {
            document.querySelectorAll<HTMLInputElement>('.platform-card input').forEach(input => { input.value = ''; });
            break;
        }

        case "LOGOUT_SUCCESS": {
            // ✅ Show logged-out state in cloud section
            showCloudOut();
            showStatus("Disconnected from DotSuite Cloud", "success");
            break;
        }

    }
});

/** AEGIS 1.4.0: Visual intelligence for token health */
function updateAegisStatus(platform: string, shouldRefreshSoon: boolean, expiresAt: string | number | undefined): void {
    const badge = getEl(`aegisBadge_${platform}`);
    const text = getEl(`expiryText_${platform}`);
    const refreshBtn = getEl(`oauthRefresh_${platform}`);
    const connectBtn = getEl(`oauthConnect_${platform}`);
    const disconnectBtn = getEl(`oauthDisconnect_${platform}`);

    const isConnected = !!(disconnectBtn && disconnectBtn.style.display !== 'none');

    if (!badge || !text || !refreshBtn || !isConnected) {
        if (badge) badge.style.display = 'none';
        if (refreshBtn) refreshBtn.style.display = 'none';
        return;
    }

    // 1. Refresh Button Visibility
    refreshBtn.style.display = shouldRefreshSoon ? 'inline-block' : 'none';

    // 2. Badge Visibility
    badge.style.display = (shouldRefreshSoon || expiresAt) ? 'inline-flex' : 'none';

    // 3. Expiry Formatting
    if (expiresAt) {
        const date = new Date(Number(expiresAt));
        const dateStr = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
        text.textContent = `Expires on ${dateStr}`;
        badge.title = `Your ${platform} session expires on ${date.toLocaleString()}. Click Refresh to renew early.`;
    } else {
        text.textContent = 'Token health: Stable';
        badge.title = 'Token health: Stable';
    }

    // 4. Highlight badge if soon
    badge.style.borderColor = shouldRefreshSoon ? 'rgba(245, 158, 11, 0.6)' : 'rgba(16, 185, 129, 0.3)';
    badge.style.color = shouldRefreshSoon ? 'var(--warning)' : 'var(--success)';
    const icon = badge.querySelector('.warning-icon');
    if (icon) icon.textContent = shouldRefreshSoon ? '⚠️' : '🛡️';
}

document.addEventListener('DOMContentLoaded', () => {
    try {
        getEl('btn-open-library')?.addEventListener('click', () => send({ command: 'openPublishingLibrary' }));
        initEventListeners();
        send({ command: 'loadConfiguration' });
        // Fetch profile to determine cloud auth state
        send({ command: 'fetchProfile' });
        console.log('[DotShare Sidebar] Initialized');
    } catch (e) {
        console.error('[DotShare Sidebar] Init error:', e);
        showStatus('Failed to initialize sidebar', 'error');
    }
});
