/**
 * DotShare — platform-post.html Script
 * Compiled by esbuild → media/webview/app.js
 *
 * Scope: This file handles ONLY what platform-post.html needs:
 *   - Social Composer (text, media, Reddit options)
 *   - Thread Composer (X / Bluesky)
 *   - Blog Publisher (Dev.to)
 *   - AI Model modal
 *   - Message handler from the extension host
 */

import { ProjectReleaseContext, PostTone, GeneratedPlatformContent, ReleaseGenerationRequest, UserCtaLink, ReleaseCtaLink } from '../../src/types/dotshare-ai';
import { SocialPlatform } from '../../src/types';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { getPreviewWebUrl } from '../../src/utils/preview-links';
import { AI_LINES, AiDisclosure, aiLabelMethod, disclose, isAiDisclosure } from '../../src/platforms/ai-disclosure';

declare const acquireVsCodeApi: () => { postMessage(msg: unknown): void };

interface VsCodeApi { postMessage(msg: unknown): void; }

const vscode: VsCodeApi =
    (typeof window !== 'undefined' && (window as { __vscode?: VsCodeApi }).__vscode) ||
    (typeof globalThis !== 'undefined' && (globalThis as { vscode?: VsCodeApi }).vscode) ||
    acquireVsCodeApi();

// ── Platform data injected by the HTML inline script ─────────────────────────
interface PlatformData {
    platform: string;
    name: string;
    icon: string;
    maxChars: number;
    workspaceType: string;
    supportsThreads: boolean;
    supportsMedia: boolean;
    charCountMethod: string;
}
declare global {
    interface Window {
        __PLATFORM_DATA__?: PlatformData;
        __AUTO_THREAD_PLATFORM__?: string;
        __vscode?: VsCodeApi;
    }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function send(command: string, payload: Record<string, unknown> = {}): void {
    try { vscode.postMessage({ command, ...payload }); }
    catch (e) { console.error(`[DotShare] send '${command}' failed:`, e); }
}
document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-open-library]').forEach(button => button.addEventListener('click', () => send('openPublishingLibrary')));
});

function get<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return document.getElementById(id) as T | null;
}

function showAiQualityWarnings(warnings: string[] = []): void {
    const banner = get('ai-quality-warning');
    if (!banner) return;
    banner.textContent = warnings.join('\n');
    banner.style.display = warnings.length ? 'block' : 'none';
}

function escHtml(s: string): string {
    if (!s) return '';
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

function toast(msg: string, type: 'success' | 'error' | 'warning' | 'info' = 'info', ms = 4000): void {
    const container = get('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    const icons: Record<string, string> = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
    el.innerHTML = `<span>${icons[type]}</span><span>${escHtml(msg)}</span><button class="toast-close">✕</button><div class="toast-progress" style="animation-duration:${ms}ms"></div>`;
    el.querySelector('.toast-close')?.addEventListener('click', () => el.remove());
    container.appendChild(el);
    if (ms > 0) setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 250); }, ms);
}

function setBtnLoading(id: string, loading: boolean): void {
    const btn = get<HTMLButtonElement>(id);
    if (btn) btn.classList.toggle('loading', loading);
}

// ── Image compression ─────────────────────────────────────────────────────────
const readAsBase64 = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',')[1]);
    reader.onerror = () => reject(new Error('The file could not be read'));
    reader.readAsDataURL(blob);
});

/** The smaller of what the platform takes and DotSuite stores (5 MB), so the same file can be posted or scheduled. */
const maxImageBytes = (): number => window.__PLATFORM_DATA__?.platform === 'bluesky' ? 2_000_000 : 5 * 1024 * 1024;

/**
 * Redraws an image, which also drops its hidden details such as the location a phone saves.
 * PNG and WebP stay lossless and transparent; only one that is too large becomes a JPEG, on white.
 */
async function prepareImage(file: File): Promise<{ base64Data: string; size: number; type: string; name: string }> {
    const result = async (blob: Blob, extension: string) => ({
        base64Data: await readAsBase64(blob), size: blob.size, type: blob.type, name: `${file.name.replace(/\.[^/.]+$/, '')}.${extension}`,
    });
    if (file.type === 'image/gif') return result(file, 'gif');
    if (!file.type.startsWith('image/')) throw new Error('Only images can be attached here');

    const img = new Image();
    img.src = URL.createObjectURL(file);
    try { await img.decode(); } catch { throw new Error('The image could not be opened'); } finally { URL.revokeObjectURL(img.src); }
    const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
    const draw = (background?: string): HTMLCanvasElement => {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('No canvas context');
        if (background) { ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height); }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas;
    };
    const encode = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> => new Promise((resolve, reject) =>
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('The image could not be converted')), type, quality));

    if (file.type !== 'image/jpeg') {
        const png = await encode(draw(), 'image/png');
        if (png.size <= maxImageBytes()) return result(png, 'png');
    }
    const canvas = draw('#ffffff');
    for (const quality of [0.9, 0.8, 0.65, 0.5]) {
        const jpeg = await encode(canvas, 'image/jpeg', quality);
        if (jpeg.size <= maxImageBytes()) return result(jpeg, 'jpg');
    }
    throw new Error('The image is too large even after compressing it');
}

// ── Keyboard Shortcuts ────────────────────────────────────────────────────────
window.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter') {
        const shareBtn = get<HTMLButtonElement>('btn-share');
        if (shareBtn && !shareBtn.disabled && !shareBtn.classList.contains('loading')) shareBtn.click();
        const threadBtn = get<HTMLButtonElement>('btn-share-thread');
        if (threadBtn && !threadBtn.disabled && !threadBtn.classList.contains('loading')) threadBtn.click();
    }
    if (e.ctrlKey && e.key === 'l') {
        const readBtn = get<HTMLButtonElement>('btn-read-md-file');
        if (readBtn && !readBtn.disabled) { e.preventDefault(); readBtn.click(); }
    }
});

// ── State ─────────────────────────────────────────────────────────────────────
let activeCommandPlatform: string | null = (typeof window !== 'undefined' && window.__PLATFORM_DATA__?.platform) || null;
let activeMediaPaths: string[] = [];
let globalConnectedPlatforms: string[] = [];

const isCurrentPlatformConnected = () => {
    const p = activeCommandPlatform || window.__PLATFORM_DATA__?.platform;
    if (!p) return true; // generic panel without specific platform
    return globalConnectedPlatforms.includes(p);
};

// ── Max chars fallback map ────────────────────────────────────────────────────
const MAX_CHARS_MAP: Record<string, number> = {
    x: 280, bluesky: 300, mastodon: 500, linkedin: 3000, telegram: 4096,
    discord: 2000, devto: 100000, youtube: 5000,
};

// ── AI disclosure ─────────────────────────────────────────────────────────────
const PLATFORM = window.__PLATFORM_DATA__?.platform || '';
const isYouTube = PLATFORM === 'youtube';
const aiSelect = document.getElementById('ai-disclosure') as HTMLSelectElement | null;
const aiDisclosure = (): AiDisclosure | undefined => isAiDisclosure(aiSelect?.value) ? aiSelect.value : undefined;
/** YouTube limits the description in bytes: an Arabic letter counts as two. */
const textLength = (text: string): number => isYouTube ? new Blob([text]).size : text.length;
/** The post as it will be sent, with the AI line where the platform has no label of its own. */
// A YouTube post always carries a video, so it counts as having one before it is attached.
const outgoing = (parts: Array<{ text: string; media?: string[] }>): Array<{ text: string }> =>
    disclose(PLATFORM, aiDisclosure(), isYouTube ? parts.map(part => ({ ...part, media: ['video'] })) : parts).parts;

function updateAiNote(hasMedia: boolean): void {
    const note = document.getElementById('ai-disclosure-note');
    const type = aiDisclosure();
    if (!note) return;
    note.hidden = !type;
    if (!type) return;
    const name = window.__PLATFORM_DATA__?.name || 'This platform';
    const method = aiLabelMethod(PLATFORM, type, hasMedia || isYouTube);
    note.textContent = method === 'label' ? `${name} will show its own AI label.`
        : method === 'text' ? `“${AI_LINES[type]}” will be added at the end, because ${name} has no AI label for ${type === 'generated' && (PLATFORM === 'x') ? 'posts without media' : 'this'}.`
            : 'Attach the image or video first. A post without media gets no AI note for this choice.';
}

const textarea    = get<HTMLTextAreaElement>('post-text');
const counter     = get('char-counter');
const btnShare    = get<HTMLButtonElement>('btn-share');
const btnGen      = get<HTMLButtonElement>('btn-dotshare-ai') || get<HTMLButtonElement>('btn-generate-ai');
const btnMedia    = get<HTMLButtonElement>('btn-attach-media');
const btnVideo    = get<HTMLButtonElement>('btn-attach-video');
const btnCodeSnap = get<HTMLButtonElement>('btn-codesnap');
const btnSchedule = get<HTMLButtonElement>('btn-schedule');
const fileInput   = get<HTMLInputElement>('media-file-input');

let scheduleMode: 'social' | 'blog' | 'thread' = 'social';

function updateCharCounter(): void {
    if (!textarea || !counter) return;
    updateAiNote(activeMediaPaths.length > 0);
    const len = textLength(outgoing([{ text: textarea.value, media: activeMediaPaths }])[0].text);
    const max = window.__PLATFORM_DATA__?.maxChars || (activeCommandPlatform && MAX_CHARS_MAP[activeCommandPlatform]) || null;
    counter.textContent = max ? `${len}/${max}${isYouTube ? ' bytes' : ''}` : String(len);
    counter.className = 'compose-counter';
    if (max) {
        if (len > max) counter.classList.add('error');
        else if (len > Math.floor(max * 0.8)) counter.classList.add('warn');
    }
}

function updateShareBtn(): void {
    if (!btnShare) return;
    // A YouTube video needs its title, the video and the kids answer; the description is optional.
    const hasText = isYouTube
        ? !!get<HTMLInputElement>('youtube-title')?.value.trim() && activeMediaPaths.length === 1 && !!get<HTMLSelectElement>('youtube-kids')?.value
            && (get<HTMLSelectElement>('youtube-playlist')?.value !== 'new' || !!get<HTMLInputElement>('youtube-new-playlist')?.value.trim())
        : !!textarea?.value.trim();
    const max = window.__PLATFORM_DATA__?.maxChars || (activeCommandPlatform && MAX_CHARS_MAP[activeCommandPlatform]) || null;
    const tooLong = max ? textLength(outgoing([{ text: textarea!.value, media: activeMediaPaths }])[0].text) > max : false;

    const p = activeCommandPlatform || window.__PLATFORM_DATA__?.platform;

    // Share Now: always available via local credentials — only gate on text content.
    btnShare.disabled = !hasText || tooLong || pendingFiles.size > 0 || (isYouTube && makingThumbnail);
    btnShare.textContent = p
        ? `🚀 Share to ${isYouTube ? 'YouTube' : p.charAt(0).toUpperCase() + p.slice(1)}`
        : '🚀 Share Now';

    // Schedule: requires cloud OAuth — disable with hint when not connected.
    if (btnSchedule) {
        const connected = isCurrentPlatformConnected();
        if (p && !connected) {
            btnSchedule.disabled = true;
            btnSchedule.title = 'Connect in Dashboard to enable cloud scheduling';
        } else {
            btnSchedule.disabled = !hasText || tooLong || pendingFiles.size > 0;
            btnSchedule.title = '';
        }
    }
}

textarea?.addEventListener('input', () => { updateCharCounter(); updateShareBtn(); });

const isVideoPath = (path: string): boolean => /\.(mp4|mov|webm)$/i.test(path);
const baseName = (path: string): string => path.split(/[\\/]/).pop() || path;

// ── Attachments ───────────────────────────────────────────────────────────────
const MAX_FILES = 4;
/** Files being prepared or saved, by ID. A post can't be shared until its files have arrived. */
interface PendingFile { name: string; card?: HTMLElement; placeholder?: string; preview?: string }
const pendingFiles = new Map<string, PendingFile>();
/** What to show for each attached file. */
const fileInfo = new Map<string, { name: string; size: number; preview?: string }>();
const isArticle = window.__PLATFORM_DATA__?.workspaceType === 'blogs';
/** The thread post the user last worked in; a CodeSnap goes there. */
let activeThreadCard: HTMLElement | undefined;

const cardPost = (card: HTMLElement) => card.isConnected ? threadPosts[Number(card.dataset.threadIndex)] : undefined;
const attachedPaths = (card?: HTMLElement): string[] => card ? cardPost(card)?.mediaFilePaths ?? [] : activeMediaPaths;
const pendingFor = (card?: HTMLElement): Array<[string, PendingFile]> => [...pendingFiles].filter(([, file]) => file.card === card && !file.placeholder);
const room = (card?: HTMLElement): number => MAX_FILES - attachedPaths(card).length - pendingFor(card).length;

function sizeLabel(bytes: number): string {
    if (!bytes) return '';
    return bytes < 1048576 ? ` (${(bytes / 1024).toFixed(1)} KB)` : ` (${(bytes / 1048576).toFixed(1)} MB)`;
}

function attachmentLabel(card?: HTMLElement): string {
    const paths = attachedPaths(card);
    const pending = pendingFor(card).length;
    const info = fileInfo.get(paths[0]);
    const attached = paths.length === 1
        ? `${isVideoPath(paths[0]) ? '🎬 ' : ''}${info?.name ?? baseName(paths[0])}${sizeLabel(info?.size ?? 0)}`
        : paths.length ? `${paths.length} files attached` : '';
    return [attached, pending ? `⏳ adding ${pending} file${pending > 1 ? 's' : ''}…` : ''].filter(Boolean).join(' · ');
}

function renderAttachments(card?: HTMLElement): void {
    const count = attachedPaths(card).length + pendingFor(card).length;
    if (card) {
        const preview = card.querySelector<HTMLElement>('.thread-media-preview');
        const name = card.querySelector<HTMLElement>('.thread-media-name');
        if (preview) preview.style.display = count ? 'flex' : 'none';
        if (name) name.textContent = attachmentLabel(card);
        updateThreadShareBtn();
        return;
    }
    const preview = get('media-preview');
    if (preview) preview.style.display = count ? 'block' : 'none';
    const label = get('media-count-info');
    if (label) label.textContent = attachmentLabel();
    updateCharCounter(); // An AI note can depend on the media.
    if (isYouTube) refreshVideoFormat();
    updateShareBtn();
    const grid = get('main-media-grid');
    if (!grid) return;
    grid.innerHTML = '';
    grid.dataset.count = String(count);
    const tile = (name: string, icon: string, image: string | undefined, remove: () => void): void => {
        const item = document.createElement('div');
        item.className = 'media-item';
        item.innerHTML = `${image
            ? `<img src="${escHtml(image)}" class="media-thumb" alt="${escHtml(name)}" />`
            : `<div class="media-thumb media-thumb-file" title="${escHtml(name)}">${icon}<span>${escHtml(name)}</span></div>`
        }<button class="media-item-remove" title="Remove">✕</button>`;
        item.querySelector('.media-item-remove')?.addEventListener('click', () => { remove(); renderAttachments(); });
        grid.appendChild(item);
    };
    activeMediaPaths.forEach((path, index) => {
        const info = fileInfo.get(path);
        // The page can't load files from this computer, so one without a preview shows by name.
        tile(info?.name ?? baseName(path), isVideoPath(path) ? '🎬' : '🖼️', info?.preview ?? (/^https:/i.test(path) ? path : undefined),
            () => activeMediaPaths.splice(index, 1));
    });
    for (const [id, file] of pendingFor()) tile(file.name, '⏳', undefined, () => pendingFiles.delete(id));
}

/** Adds a file that is ready to post, to a thread post or to the single post. */
function addAttachment(path: string, info: { name: string; size: number; preview?: string }, card?: HTMLElement): void {
    if (card && !cardPost(card)) return;
    if (room(card) <= 0) { toast(`⚠️ A post takes up to ${MAX_FILES} files.`, 'warning'); renderAttachments(card); return; }
    fileInfo.set(path, info);
    attachedPaths(card).push(path);
    renderAttachments(card);
}

/** Prepares images and hands them to the extension, which answers `fileUploaded` or `uploadFailed`. */
async function attachImages(files: File[], card?: HTMLElement): Promise<void> {
    const accepted = files.slice(0, Math.max(0, room(card)));
    if (accepted.length < files.length) toast(`⚠️ A post takes up to ${MAX_FILES} files. Extra files skipped.`, 'warning', 5000);
    await Promise.all(accepted.map(async file => {
        const id = crypto.randomUUID();
        pendingFiles.set(id, { name: file.name, card });
        renderAttachments(card);
        await sendImage(id, file);
    }));
}

async function sendImage(id: string, file: File, extra: Record<string, unknown> = {}): Promise<void> {
    try {
        const { base64Data, size, type, name } = await prepareImage(file);
        const pending = pendingFiles.get(id);
        if (!pending) return; // Removed meanwhile.
        pending.preview = `data:${type};base64,${base64Data}`;
        send('uploadFile', { file: { name, size, type, base64Data }, uploadId: id, ...extra });
    } catch (error) {
        toast(`${file.name}: ${error instanceof Error ? error.message : String(error)}`, 'error');
        dropPending(id);
    }
}

/** Forgets a file that couldn't be added, wherever it was shown. */
function dropPending(id: string): void {
    const file = pendingFiles.get(id);
    if (!file) return;
    pendingFiles.delete(id);
    if (file.placeholder === THUMBNAIL) setYouTubeThumbnail();
    else if (file.placeholder === COVER) { const btn = get('btn-upload-cover'); if (btn) btn.textContent = '📤 Upload'; }
    else if (file.placeholder) replaceInArticle(`\n${file.placeholder}\n`, '');
    else renderAttachments(file.card);
}

// ── Images in an article ──────────────────────────────────────────────────────
const COVER = 'COVER_IMAGE';

/** Swaps text in the article; returns where it was, or -1 when the user has removed it. */
function replaceInArticle(find: string, replacement: string): number {
    const editor = get<HTMLTextAreaElement>('blog-body');
    const at = editor ? editor.value.indexOf(find) : -1;
    if (!editor || at < 0) return -1;
    const moved = (position: number): number => position <= at ? position : Math.max(at, position + replacement.length - find.length);
    const [start, end] = [moved(editor.selectionStart), moved(editor.selectionEnd)];
    editor.value = editor.value.slice(0, at) + replacement + editor.value.slice(at + find.length);
    editor.setSelectionRange(start, end); // Setting the text moves the cursor to the end.
    editor.dispatchEvent(new Event('input'));
    return at;
}

/** Marks where an image will go, so the user can keep typing while it uploads. */
function placeInArticle(name: string): string {
    const id = crypto.randomUUID();
    const placeholder = `![Uploading ${name} ⏳](#${id.slice(0, 8)})`;
    const editor = get<HTMLTextAreaElement>('blog-body');
    if (editor) {
        // At the cursor, or after the image it is in: the last one added has its description selected.
        let start = editor.selectionEnd;
        for (const image of editor.value.matchAll(/!\[[^\]]*\]\([^)]*\)/g)) {
            const end = image.index + image[0].length;
            if (image.index < start && start < end) start = end;
        }
        const text = `\n${placeholder}\n`;
        editor.value = editor.value.slice(0, start) + text + editor.value.slice(start);
        editor.selectionStart = editor.selectionEnd = start + text.length;
        editor.dispatchEvent(new Event('input'));
    }
    pendingFiles.set(id, { name, placeholder });
    return id;
}

/** Puts the uploaded image where its placeholder is; selects its description unless the user is typing elsewhere. */
function finishInArticle(placeholder: string, url: string): void {
    const description = 'Image description';
    const editor = get<HTMLTextAreaElement>('blog-body');
    const image = `![${description}](${url})`;
    const at = replaceInArticle(placeholder, image);
    if (at < 0 || !editor) return;
    if (editor.selectionStart !== at + image.length + 1) { toast('Image uploaded!', 'success'); return; }
    editor.focus();
    editor.setSelectionRange(at + 2, at + 2 + description.length);
    toast('Image uploaded! Type a description for SEO 🔍', 'success', 5000);
}

// ── Drag & Drop ───────────────────────────────────────────────────────────────
/** Images dropped on an article go into its text; on a post they are attached to it. */
function enableDragAndDrop(editor: HTMLTextAreaElement | null) {
    if (!editor) return;
    const stop = (e: DragEvent, active: boolean): void => {
        e.preventDefault();
        e.stopPropagation();
        editor.classList.toggle('drag-active', active);
    };
    editor.addEventListener('dragover', e => stop(e, true));
    editor.addEventListener('dragleave', e => stop(e, false));
    editor.addEventListener('drop', e => {
        stop(e, false);
        const dropped = Array.from(e.dataTransfer?.files ?? []);
        const images = dropped.filter(file => file.type.startsWith('image/'));
        if (images.length < dropped.length) toast('Only images can be dropped here. Use 🎬 to add videos.', 'warning');
        if (!images.length) return;
        if (editor.id !== 'blog-body') { void attachImages(images); return; }
        for (const file of images) void sendImage(placeInArticle(file.name), file, { toCloud: true });
    });
}

// Activate Drag & Drop on both editors + fire webviewReady handshake.
// webviewReady tells the extension that this Composer is mounted and ready
// to receive a pending CodeSnap image (the event-driven alternative to setTimeout).
// Single onReady() guard prevents double-attach when readyState is already 'complete'.
function onReady(): void {
    enableDragAndDrop(get<HTMLTextAreaElement>('post-text'));
    enableDragAndDrop(get<HTMLTextAreaElement>('blog-body'));
    // Signal readiness to the extension host
    send('webviewReady');
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady, { once: true });
} else {
    onReady();
}

// Attach media button
btnMedia?.addEventListener('click', () => { if (fileInput) fileInput.click(); });
// Videos are picked by VS Code and stay on this computer; only the platform receives them.
btnVideo?.addEventListener('click', () => send('selectVideo'));

// ── 📸 CodeSnap button (Pull Flow) ───────────────────────────────────────────
// Opens CodeSnap panel from inside the Composer. The rendered image will be
// auto-attached when the user clicks Share in the CodeSnap panel.
btnCodeSnap?.addEventListener('click', () => {
    send('triggerCodeSnap');
});

fileInput?.addEventListener('change', () => {
    void attachImages(Array.from(fileInput.files ?? []));
    fileInput.value = ''; // So the same file can be picked again.
});

get('btn-remove-all-media')?.addEventListener('click', () => {
    activeMediaPaths = [];
    for (const [id] of pendingFor()) pendingFiles.delete(id);
    renderAttachments();
});

// ── YouTube fields ────────────────────────────────────────────────────────────
interface YouTubeForm { title: string; tags: string[]; privacy: string; madeForKids?: boolean; thumbnail?: string; playlistId?: string; newPlaylist?: string }
const NEW_PLAYLIST = 'new';
const THUMBNAIL = 'YOUTUBE_THUMBNAIL';
let youTubeThumbnail: string | undefined;
let thumbnailVertical = false;
let makingThumbnail = false;
/** What the attached file is, as the extension read it. */
interface VideoFormat { kind?: 'short' | 'video'; width?: number; height?: number; seconds?: number; missing?: boolean }
let videoFormat: VideoFormat | undefined;
let inspectedVideo: string | undefined;
let thumbnailSize: { width: number; height: number } | undefined;
const isShort = (): boolean => videoFormat?.kind === 'short';

/** Asks what the attached video is whenever it changes: picked, removed, or from a draft. */
function refreshVideoFormat(): void {
    const video = activeMediaPaths.find(isVideoPath);
    if (video === inspectedVideo) return;
    inspectedVideo = video; videoFormat = undefined;
    if (video) send('inspectVideo', { mediaPath: video });
    renderVideoFormat();
}
function renderVideoFormat(): void {
    const { kind, width = 0, height = 0, seconds, missing } = videoFormat || {};
    const text = (id: string, value: string): void => { const el = get(id); if (el) el.textContent = value; };
    const card = get('youtube-format'), shape = get('youtube-shape');
    if (card) card.dataset.kind = kind || 'none';
    if (shape) shape.style.aspectRatio = width ? `${width} / ${height}` : '16 / 9';
    const length = seconds === undefined ? '' : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
    text('youtube-format-title', !inspectedVideo ? 'Short or video?' : !videoFormat ? 'Checking the video…' : missing ? 'The video file is gone' : kind === 'short' ? '📱 This will be a Short' : kind ? '🎬 This will be a regular video' : 'Short or video? Check in YouTube');
    text('youtube-format-details', [inspectedVideo && (fileInfo.get(inspectedVideo)?.name ?? baseName(inspectedVideo)), width && `${width}×${height}`, width && (width > height ? 'horizontal' : width === height ? 'square' : 'vertical'), length].filter(Boolean).join(' · '));
    const rule = 'YouTube decides from the file: vertical or square, up to 3 minutes, becomes a Short. Anything else is a regular video.';
    text('youtube-format-note', !videoFormat ? rule : missing ? 'Choose it again.'
        : kind === 'short' ? `Want a regular video instead? Export it horizontal, such as 1920×1080.${(seconds || 0) > 60 ? ' YouTube blocks Shorts over 1 minute that contain copyrighted music.' : ''}`
        : !kind ? `DotShare couldn't read ${width ? 'its length' : 'its size'}. ${rule}`
        : width > height ? `Want a Short instead? Export it vertical, such as 1080×1920${(seconds || 0) > 180 ? ', and cut it to 3 minutes or less' : ''}.`
        : 'It has a Short\'s shape, but it is longer than 3 minutes. Cut it to 3 minutes or less to make it a Short.');
    text('youtube-choose-video', inspectedVideo ? 'Change video' : '🎬 Choose video');
    renderThumbnailHint();
}
function renderThumbnailHint(): void {
    const hint = get('youtube-thumbnail-hint');
    if (!hint) return;
    const vertical = isShort() && videoFormat!.height! > videoFormat!.width!;
    const fits = !thumbnailSize || !videoFormat?.kind || (thumbnailSize.height > thumbnailSize.width) === vertical;
    hint.textContent = fits ? `Best size: ${vertical ? '1080×1920 (vertical)' : '1280×720 or larger (horizontal)'}, JPEG or PNG.${isShort() ? ' For a Short, DotShare sends it after YouTube has processed the video, which can take a few minutes.' : ''}`
        : `⚠️ This image is ${vertical ? 'horizontal, but the Short is vertical' : 'vertical, but the video is horizontal'}. YouTube may crop it or add bars. Best size: ${vertical ? '1080×1920' : '1280×720'}.`;
}
const showEl = (id: string, visible: boolean): void => { const el = get(id); if (el) el.style.display = visible ? '' : 'none'; };
function youTubeFields(): YouTubeForm | undefined {
    if (!isYouTube) return undefined;
    const kids = get<HTMLSelectElement>('youtube-kids')?.value;
    return {
        title: get<HTMLInputElement>('youtube-title')?.value.trim() || '',
        tags: (get<HTMLInputElement>('youtube-tags')?.value || '').split(',').map(tag => tag.trim()).filter(Boolean),
        privacy: get<HTMLSelectElement>('youtube-privacy')?.value || 'private',
        ...(kids && { madeForKids: kids === 'yes' }),
        ...(youTubeThumbnail && { thumbnail: youTubeThumbnail }),
        ...youTubePlaylistChoice(),
    };
}
function youTubePlaylistChoice(): { playlistId?: string; newPlaylist?: string } {
    const chosen = get<HTMLSelectElement>('youtube-playlist')?.value;
    if (chosen !== NEW_PLAYLIST) return chosen ? { playlistId: chosen } : {};
    const title = get<HTMLInputElement>('youtube-new-playlist')?.value.trim();
    return title ? { newPlaylist: title } : {};
}
/** Selects a playlist, keeping a saved one that isn't in the list yet. */
function choosePlaylist(id: string, newTitle = ''): void {
    const select = get<HTMLSelectElement>('youtube-playlist');
    if (!select) return;
    if (newTitle && !select.querySelector(`option[value="${NEW_PLAYLIST}"]`)) select.add(new Option('New playlist…', NEW_PLAYLIST));
    if (id && ![...select.options].some(option => option.value === id)) select.add(new Option(`Saved playlist (${id})`, id));
    select.value = newTitle ? NEW_PLAYLIST : id;
    const input = get<HTMLInputElement>('youtube-new-playlist'); if (input) input.value = newTitle;
    showEl('youtube-new-playlist', select.value === NEW_PLAYLIST);
}
function renderPlaylists(allowed: boolean, playlists: Array<{ id: string; title: string; privacy: string; videos: number }>, error?: string): void {
    const select = get<HTMLSelectElement>('youtube-playlist');
    if (!select) return;
    const chosen = youTubePlaylistChoice();
    select.replaceChildren(new Option('None', ''), ...playlists.map(list => new Option(`${list.title} (${list.privacy}, ${list.videos} video${list.videos === 1 ? '' : 's'})`, list.id)), ...(allowed ? [new Option('New playlist…', NEW_PLAYLIST)] : []));
    choosePlaylist(chosen.playlistId || '', chosen.newPlaylist);
    showEl('youtube-allow-playlists', !allowed);
    const note = get('youtube-playlist-note');
    if (note) note.textContent = error || (allowed ? '' : 'Playlists need a wider Google permission, "Manage your YouTube account". DotShare uses it only to list your playlists, create one when you ask, and add your videos.');
    showEl('youtube-playlist-note', !!note?.textContent);
}
/** `preview` is a data URL; a thumbnail from a saved draft has only its file name. */
function setYouTubeThumbnail(path?: string, name = '', preview?: string): void {
    youTubeThumbnail = path;
    const image = get<HTMLImageElement>('youtube-thumbnail-image');
    thumbnailSize = undefined;
    if (image) {
        image.onload = () => { thumbnailSize = { width: image.naturalWidth, height: image.naturalHeight }; renderThumbnailHint(); };
        if (preview) image.src = preview; else image.removeAttribute('src');
    }
    renderThumbnailHint();
    showEl('youtube-thumbnail-image', !!preview);
    const label = get('youtube-thumbnail-name'); if (label) label.textContent = name;
    showEl('youtube-thumbnail-preview', !!name);
    showEl('youtube-thumbnail-remove', !!name);
    updateShareBtn();
}
function attachYouTubeThumbnail(file: File): void {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { toast('A thumbnail must be a JPEG, PNG or WebP image.', 'warning'); return; }
    for (const [id, pending] of pendingFiles) if (pending.placeholder === THUMBNAIL) pendingFiles.delete(id);
    const id = crypto.randomUUID();
    pendingFiles.set(id, { name: file.name, placeholder: THUMBNAIL });
    setYouTubeThumbnail(undefined, `⏳ adding ${file.name}…`);
    void sendImage(id, file);
}
/** Cuts a generated image to 16:9 (9:16 for a Short) around its centre; some models only make 3:2. */
async function cropToThumbnail(base64: string, type: string, vertical: boolean): Promise<File> {
    const img = new Image();
    img.src = `data:${type};base64,${base64}`;
    await img.decode();
    const ratio = vertical ? 9 / 16 : 16 / 9;
    const width = Math.min(img.width, img.height * ratio), height = width / ratio;
    const canvas = document.createElement('canvas');
    const long = Math.min(1920, Math.max(1280, Math.round(Math.max(width, height)))), short = Math.round(long * 9 / 16);
    canvas.width = vertical ? short : long; canvas.height = vertical ? long : short;
    canvas.getContext('2d')!.drawImage(img, (img.width - width) / 2, (img.height - height) / 2, width, height, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.95));
    if (!blob) throw new Error('The image could not be converted');
    return new File([blob], 'ai-thumbnail.jpg', { type: 'image/jpeg' });
}
function setMakingThumbnail(making: boolean, status = ''): void {
    makingThumbnail = making;
    const button = get<HTMLButtonElement>('youtube-ai-generate');
    if (button) { button.disabled = making || !get<HTMLSelectElement>('youtube-ai-model')?.value; button.textContent = making ? '⏳ Generating…' : '✨ Generate'; }
    const line = get('youtube-ai-status'); if (line) line.textContent = status;
    updateShareBtn();
}
/** Generating again replaces the AI's own text, never something the user typed. */
function fillFromAi(id: string, value?: string): void {
    const input = get<HTMLInputElement>(id);
    if (!input || !value || (input.value.trim() && input.value !== input.dataset.fromAi)) return;
    input.value = value;
    input.dataset.fromAi = value;
}
function fillYouTubeFields(fields?: Partial<YouTubeForm>): void {
    const set = (id: string, value: string): void => { const input = get<HTMLInputElement | HTMLSelectElement>(id); if (input) input.value = value; };
    set('youtube-title', fields?.title || ''); set('youtube-tags', fields?.tags?.join(', ') || '');
    set('youtube-privacy', fields?.privacy || 'private');
    set('youtube-kids', fields?.madeForKids === undefined ? '' : fields.madeForKids ? 'yes' : 'no');
    set('youtube-ai-idea', ''); set('youtube-ai-text', '');
    setMakingThumbnail(false); // A thumbnail still being made was for the previous video.
    choosePlaylist(fields?.playlistId || '', fields?.newPlaylist);
    setYouTubeThumbnail(fields?.thumbnail, fields?.thumbnail && baseName(fields.thumbnail));
}
if (isYouTube) {
    const card = get('youtube-fields'); if (card) card.hidden = false;
    for (const button of [btnMedia, btnVideo, btnCodeSnap, btnSchedule]) if (button) button.style.display = 'none';
    if (textarea) textarea.placeholder = 'Video description (optional)…';
    ['youtube-title', 'youtube-kids', 'youtube-new-playlist'].forEach(id => get(id)?.addEventListener('input', updateShareBtn));
    const picker = get<HTMLInputElement>('youtube-thumbnail-file');
    get('youtube-thumbnail-pick')?.addEventListener('click', () => picker?.click());
    picker?.addEventListener('change', () => { if (picker.files?.[0]) attachYouTubeThumbnail(picker.files[0]); picker.value = ''; });
    get('youtube-thumbnail-remove')?.addEventListener('click', () => {
        for (const [id, pending] of pendingFiles) if (pending.placeholder === THUMBNAIL) pendingFiles.delete(id);
        setYouTubeThumbnail();
    });
    get('youtube-thumbnail-ai')?.addEventListener('click', () => {
        const open = get('youtube-ai-panel')?.style.display === 'none';
        showEl('youtube-ai-panel', open);
        get('youtube-thumbnail-ai')?.setAttribute('aria-expanded', String(open));
        if (open) send('loadImageModels');
    });
    get('youtube-ai-keys')?.addEventListener('click', openModelModal);
    get('youtube-ai-model')?.addEventListener('change', event => {
        const button = get<HTMLButtonElement>('youtube-ai-generate');
        if (button && !makingThumbnail) button.disabled = !(event.target as HTMLSelectElement).value;
    });
    get('youtube-ai-generate')?.addEventListener('click', () => {
        const value = (id: string): string => get<HTMLInputElement>(id)?.value.trim() || '';
        if (!value('youtube-title') && !value('youtube-ai-idea')) { toast('Write the video\'s title or what the thumbnail should show first.', 'warning'); return; }
        const [provider, ...model] = value('youtube-ai-model').split('/');
        thumbnailVertical = isShort() && videoFormat!.height! > videoFormat!.width!;
        setMakingThumbnail(true, `Making a ${thumbnailVertical ? 'vertical' : 'horizontal'} thumbnail. This can take up to a minute.`);
        send('generateThumbnail', { provider, model: model.join('/'), title: value('youtube-title'), description: textarea?.value.trim(), idea: value('youtube-ai-idea'), text: value('youtube-ai-text'), vertical: thumbnailVertical });
    });
    get('youtube-playlist')?.addEventListener('change', event => { showEl('youtube-new-playlist', (event.target as HTMLSelectElement).value === NEW_PLAYLIST); updateShareBtn(); });
    get('youtube-allow-playlists')?.addEventListener('click', () => send('openOAuth', { platform: 'youtube', playlists: true }));
    get('youtube-choose-video')?.addEventListener('click', () => { send('selectVideo'); });
    renderVideoFormat();
    send('loadYouTubePlaylists');
}
if (PLATFORM && PLATFORM !== 'gist') { const card = get('ai-disclosure-card'); if (card) card.hidden = false; }
aiSelect?.addEventListener('change', refreshAiDisclosure);
function refreshAiDisclosure(): void {
    if (window.__PLATFORM_DATA__?.workspaceType === 'threads') {
        threadPosts.forEach((_, index) => updateThreadCharCounter(index)); updateThreadShareBtn();
    } else if (isArticle) updateAiNote(false);
    else { updateCharCounter(); updateShareBtn(); }
}

// ── Share Button ──────────────────────────────────────────────────────────────
btnShare?.addEventListener('click', () => {
    const text = textarea?.value.trim();
    if (!text && !isYouTube) { toast('Write something first', 'warning'); return; }
    setComposerLocked(true);
    btnShare.classList.add('loading');
    btnShare.disabled = true;
    btnShare.textContent = '⏳ Sharing…';
    const platforms = activeCommandPlatform ? [activeCommandPlatform] : [];
    const payload: Record<string, unknown> = { post: text, platforms, mediaFilePaths: activeMediaPaths, aiDisclosure: aiDisclosure(), youtube: youTubeFields() };

    send('share', payload);
});

// ── Schedule Button ───────────────────────────────────────────
function openScheduleModal(mode: 'social' | 'blog' | 'thread') {
    const modal = get('scheduleModal');
    if (!modal) return;
    
    scheduleMode = mode;

    // Update modal title
    const titleEl = modal.querySelector<HTMLElement>('.modal-header h3');
    if (titleEl) {
        titleEl.innerHTML = mode === 'blog'
            ? '<span class="header-icon">📅</span> Schedule Article'
            : mode === 'thread'
            ? '<span class="header-icon">📅</span> Schedule Thread'
            : '<span class="header-icon">📅</span> Schedule Post';
    }
    
    // Set default time to +1 hour
    const dateInput = get<HTMLInputElement>('scheduleDate');
    if (dateInput) {
        const now = new Date();
        now.setHours(now.getHours() + 1);
        now.setMinutes(0);
        // Format to YYYY-MM-DDTHH:mm
        const localISO = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
        dateInput.value = localISO;
    }
    
    modal.style.display = 'flex';
}

btnSchedule?.addEventListener('click', () => openScheduleModal('social'));
get('btn-schedule-blog')?.addEventListener('click', () => openScheduleModal('blog'));

get('closeScheduleModal')?.addEventListener('click', () => {
    const modal = get('scheduleModal');
    if (modal) modal.style.display = 'none';
});

get('cancelScheduleBtn')?.addEventListener('click', () => {
    const modal = get('scheduleModal');
    if (modal) modal.style.display = 'none';
});

get('confirmScheduleBtn')?.addEventListener('click', () => {
    // Get content from the right source based on schedule mode
    const activeText = scheduleMode === 'blog'
        ? getBlogBodyText()
        : textarea?.value.trim();

    if (!activeText) {
        toast(
            scheduleMode === 'blog'
                ? 'No article content. Read a Markdown file first.'
                : 'Write something first.',
            'warning'
        );
        return;
    }
    
    const dateInput = get<HTMLInputElement>('scheduleDate');
    const rawTime = dateInput?.value;
    const scheduledTime = rawTime ? new Date(rawTime).toISOString() : null;
    
    if (!scheduledTime) {
        toast('Please select a date and time.', 'warning');
        return;
    }

    const scheduleDate = new Date(scheduledTime);
    if (scheduleDate <= new Date()) {
        toast('Scheduled time must be in the future.', 'warning');
        return;
    }

    setComposerLocked(true);
    const modal = get('scheduleModal');
    if (modal) modal.style.display = 'none';
    
    if (scheduleMode === 'social') {
        const currentPlat = activeCommandPlatform || window.__PLATFORM_DATA__?.platform;
        const platforms = currentPlat ? [currentPlat] : [];
        
        if (platforms.length === 0) {
            toast('No platform selected for scheduling.', 'error');
            setComposerLocked(false);
            return;
        }

        send('schedulePost', {
            postText: activeText,
            platforms,
            scheduledTime: scheduledTime,
            mediaFilePaths: activeMediaPaths,
            aiDisclosure: aiDisclosure()
        });
    } else if (scheduleMode === 'thread') {
        const valid = threadPosts.filter(p => p.text.trim() || p.mediaFilePaths.length > 0);
        if (!valid.length) {
            toast('Thread is empty.', 'warning');
            setComposerLocked(false);
            return;
        }
        send('scheduleThread', {
            platform: activeCommandPlatform || (window as { __AUTO_THREAD_PLATFORM__?: string }).__AUTO_THREAD_PLATFORM__,
            posts: valid.map(p => ({ text: p.text, mediaFilePaths: p.mediaFilePaths })),
            scheduledTime: scheduledTime
        });
    } else if (scheduleMode === 'blog') {
        const platform = getSingleBlogPlatform();
        if (!platform) {
            toast('No blog platform selected.', 'warning');
            setComposerLocked(false);
            return;
        }

        send('scheduleBlog', {
            platform,
            post: activeText,
            title: get<HTMLInputElement>('blog-title')?.value.trim(),
            tags: get<HTMLInputElement>('blog-tags')?.value.trim().split(',').map(t => t.trim()).filter(Boolean),
            description: get<HTMLTextAreaElement>('blog-description')?.value.trim(),
            coverImage: get<HTMLInputElement>('blog-cover-image')?.value.trim(),
            canonicalUrl: get<HTMLInputElement>('blog-canonical-url')?.value.trim(),
            series: get<HTMLInputElement>('blog-series')?.value.trim(),
            scheduledTime: scheduledTime
        });
    }
    
    toast('Scheduling post...', 'info');
});

// ── DotShare AI Copilot Controller ───────────────────────────────────────────
let cachedReleaseContext: ProjectReleaseContext | null = null;
let releaseContextRequestId = 0;
let releaseContextLoading = false;
let releaseContextAvailable = false;

function refreshReleaseContext(): void {
    releaseContextLoading = true;
    releaseContextAvailable = false;
    const button = get<HTMLButtonElement>('btn-ai-modal-generate');
    if (button) { button.disabled = true; button.textContent = 'Reading release…'; }
    send('extractReleaseContext', {
        requestId: ++releaseContextRequestId,
        scope: get<HTMLSelectElement>('ai-release-scope')?.value || 'release',
        releaseTag: get<HTMLSelectElement>('ai-release-tag')?.value || undefined
    });
}

get('ai-release-scope')?.addEventListener('change', () => {
    const tag = get<HTMLSelectElement>('ai-release-tag');
    if (tag) tag.disabled = get<HTMLSelectElement>('ai-release-scope')?.value === 'working_tree';
    refreshReleaseContext();
});
get('ai-release-tag')?.addEventListener('change', refreshReleaseContext);
let lastGeneratedTone: PostTone | undefined;

function getSelectedAiModelCredentials(): { provider: string; apiKey?: string; model: string } | undefined {
    const activeTab = document.querySelector<HTMLElement>('.tab-btn.active[data-provider]');
    const activeProvider = activeTab?.getAttribute('data-provider') || 'gemini';
    const panel = get(`${activeProvider}Panel`) || document.querySelector('.provider-panel.active') || document.querySelector('.provider-panel');
    if (!panel) return undefined;
    const provider = panel.id.replace('Panel', '');
    const keyInput = panel.querySelector<HTMLInputElement>('input[type="password"]');
    const modelSel = panel.querySelector<HTMLSelectElement>('select');
    if (!modelSel?.value) {
        return undefined;
    }
    return {
        provider,
        model: modelSel.value,
        apiKey: keyInput?.value.trim() || undefined
    };
}

let savedUserCtaLinks: UserCtaLink[] = [];
const selectedSavedCtaLinkIds = new Set<string>();

function updateCtaActiveCount(): void {
    const countBadge = get('ai-cta-active-count');
    if (!countBadge) return;

    let activeCount = 0;
    const repoChecked = get<HTMLInputElement>('ai-cta-repo-check')?.checked;
    const repoUrl = cachedReleaseContext?.repoUrl;
    if (repoChecked && repoUrl) {
        activeCount++;
    }

    activeCount += selectedSavedCtaLinkIds.size;

    countBadge.textContent = `${activeCount} active`;
    countBadge.className = activeCount > 0 ? 'ai-badge ready' : 'ai-badge ai-badge-optional';
}

function renderSavedCtaLinks(): void {
    const list = get('ai-cta-saved-list');
    if (!list) return;

    list.innerHTML = '';
    if (savedUserCtaLinks.length === 0) {
        list.innerHTML = '<div style="font-size:11px;color:var(--vscode-descriptionForeground);padding:4px 0;">No saved links yet. Click "➕ Add Link" to save your personal/community URLs.</div>';
        return;
    }

    savedUserCtaLinks.forEach(link => {
        const card = document.createElement('label');
        card.className = 'ai-source-card';
        card.style.display = 'flex';
        card.style.alignItems = 'center';
        card.style.justifyContent = 'space-between';
        card.style.gap = '8px';

        const safeEmoji = escHtml(link.emoji || '🔗');
        const safeLabel = escHtml(link.label);
        const safeUrl = escHtml(link.url);

        card.innerHTML = `
            <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:0;">
                <input type="checkbox" class="ai-cta-saved-checkbox" />
                <div class="ai-source-info" style="min-width:0;">
                    <span class="ai-source-label">${safeEmoji} ${safeLabel}</span>
                    <span class="ai-source-desc" style="word-break:break-all;">${safeUrl}</span>
                </div>
            </div>
            <div style="display:flex;align-items:center;gap:4px;">
                <button type="button" class="cta-action-btn btn-edit-cta" title="Edit link">✏️</button>
                <button type="button" class="cta-action-btn btn-delete-cta" title="Delete link">🗑️</button>
            </div>
        `;

        const chk = card.querySelector<HTMLInputElement>('input[type="checkbox"]');
        if (chk) {
            chk.checked = selectedSavedCtaLinkIds.has(link.id);
            card.classList.toggle('active', chk.checked);

            chk.addEventListener('change', () => {
                if (chk.checked) {
                    selectedSavedCtaLinkIds.add(link.id);
                } else {
                    selectedSavedCtaLinkIds.delete(link.id);
                }
                card.classList.toggle('active', chk.checked);
                updateCtaActiveCount();
            });
        }

        // Edit button
        card.querySelector<HTMLButtonElement>('.btn-edit-cta')?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openCtaAddForm(link);
        });

        // Delete button
        card.querySelector<HTMLButtonElement>('.btn-delete-cta')?.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            deleteCtaLink(link.id);
        });

        list.appendChild(card);
    });
}

function openCtaAddForm(existing?: UserCtaLink): void {
    const form = get('ai-cta-add-form');
    if (!form) return;

    const idInput = get<HTMLInputElement>('ai-edit-cta-id');
    const emojiInput = get<HTMLInputElement>('ai-new-cta-emoji');
    const labelInput = get<HTMLInputElement>('ai-new-cta-label');
    const urlInput = get<HTMLInputElement>('ai-new-cta-url');
    const saveBtn = get<HTMLButtonElement>('btn-save-new-cta');

    if (idInput) idInput.value = existing?.id || '';
    if (emojiInput) emojiInput.value = existing?.emoji || '';
    if (labelInput) labelInput.value = existing?.label || '';
    if (urlInput) urlInput.value = existing?.url || '';
    if (saveBtn) saveBtn.textContent = existing ? 'Update Link' : 'Save Link';

    form.style.display = 'block';
    labelInput?.focus();
}

function closeCtaAddForm(): void {
    const form = get('ai-cta-add-form');
    if (form) form.style.display = 'none';
}

function deleteCtaLink(id: string): void {
    selectedSavedCtaLinkIds.delete(id);
    savedUserCtaLinks = savedUserCtaLinks.filter(l => l.id !== id);
    send('saveUserCtaLinks', { links: savedUserCtaLinks });
    renderSavedCtaLinks();
    updateCtaActiveCount();
    toast('Link deleted', 'info');
}

let lastRepoCtaUrl: string | undefined;

function updateAiContextBadges(ctx: ProjectReleaseContext): void {
    const changelogBadge = get('ai-changelog-badge');
    const gitBadge = get('ai-git-badge');
    const gitDesc = get('ai-git-desc');
    const gitWarning = get('ai-git-warning');

    if (changelogBadge) {
        changelogBadge.textContent = ctx.version ? `v${ctx.version} ✅` : (ctx.changelogNotes?.length ? `${ctx.changelogNotes.length} notes ✅` : 'Found ✅');
        changelogBadge.classList.add('ready');
    }

    const workingTree = ctx.scope === 'working_tree';
    const boundary = `${ctx.gitBaseTag || 'Initial tree / previous commit'} → ${ctx.targetLabel || 'HEAD'}`;
    if (gitBadge) {
        gitBadge.textContent = workingTree ? 'Uncommitted changes' : `${boundary} (${ctx.gitCommitCount || 0} commits)`;
        gitBadge.classList.toggle('ready', !workingTree);
        gitBadge.classList.toggle('warning', workingTree);
        gitBadge.title = boundary;
    }
    if (gitDesc) gitDesc.textContent = workingTree ? 'Tracked local changes since HEAD' : 'Files and code from the selected committed version';
    if (gitWarning) {
        const messages = ctx.contextWarnings || [];
        gitWarning.style.display = messages.length ? 'block' : 'none';
        gitWarning.textContent = messages.join(' ');
    }
    const tagSelect = get<HTMLSelectElement>('ai-release-tag');
    if (tagSelect) {
        const selected = tagSelect.value;
        tagSelect.replaceChildren();
        const current = document.createElement('option');
        current.value = ''; current.textContent = 'Latest tagged release / HEAD'; tagSelect.appendChild(current);
        const head = document.createElement('option');
        head.value = 'HEAD'; head.textContent = 'Current committed work (HEAD)'; tagSelect.appendChild(head);
        for (const tag of ctx.availableTags || []) {
            const option = document.createElement('option'); option.value = tag; option.textContent = tag; tagSelect.appendChild(option);
        }
        tagSelect.value = selected;
        tagSelect.disabled = workingTree;
    }

    // Repository CTA auto-detection
    const repoContainer = get('ai-cta-repo-container');
    const repoUrlEl = get('ai-cta-repo-url');
    const repoCheck = get<HTMLInputElement>('ai-cta-repo-check');
    const repoCard = get('card-cta-repo');

    const repoChanged = lastRepoCtaUrl !== ctx.repoUrl;

    if (ctx.repoUrl) {
        if (repoContainer) repoContainer.style.display = 'block';
        if (repoUrlEl) repoUrlEl.textContent = ctx.repoUrl;

        if (repoCheck && repoChanged) {
            repoCheck.checked = true;
        }

        if (repoCard) {
            repoCard.classList.toggle('active', !!repoCheck?.checked);
        }

        lastRepoCtaUrl = ctx.repoUrl;
    } else {
        if (repoContainer) repoContainer.style.display = 'none';
        if (repoCheck) repoCheck.checked = false;
        if (repoCard) repoCard.classList.remove('active');

        lastRepoCtaUrl = undefined;
    }

    updateCtaActiveCount();
}

function openDotShareAiModal(): void {
    const modal = get('dotshareAiModal');
    if (!modal) return;

    const plat = activeCommandPlatform || window.__PLATFORM_DATA__?.platform || 'x';
    const isThreadsWs = window.__PLATFORM_DATA__?.workspaceType === 'threads';
    const isBlogWs = window.__PLATFORM_DATA__?.workspaceType === 'blogs' || plat === 'devto';
    const isTwitterOrBluesky = ['x', 'bluesky'].includes(plat);

    // Thread option visibility & state
    const threadOptWrap = get('ai-opt-thread-wrap');
    const threadOptInput = get<HTMLInputElement>('ai-opt-thread');
    if (threadOptWrap && threadOptInput) {
        if (!isBlogWs && (isThreadsWs || isTwitterOrBluesky)) {
            threadOptWrap.style.display = 'flex';
            threadOptInput.checked = isThreadsWs;
        } else {
            threadOptWrap.style.display = 'none';
            threadOptInput.checked = false;
        }
    }

    // Default tone: use lastGeneratedTone if user changed tone, else platform default
    const defaultTone = (isBlogWs || lastGeneratedTone !== 'full_markdown_article' ? lastGeneratedTone : undefined) || (isBlogWs ? 'full_markdown_article' : plat === 'linkedin' ? 'professional' : 'casual_build_in_public');
    document.querySelectorAll<HTMLElement>('.ai-tone-pill').forEach(pill => {
        const toneVal = pill.getAttribute('data-tone');
        const radio = pill.querySelector<HTMLInputElement>('input[type="radio"]');
        const isMatch = toneVal === defaultTone;
        // An article only fits the Dev.to page.
        if (toneVal === 'full_markdown_article') pill.style.display = isBlogWs ? '' : 'none';
        pill.classList.toggle('active', isMatch);
        if (radio) radio.checked = isMatch;
    });

    // Show cached data immediately for zero-latency UI
    if (cachedReleaseContext) {
        updateAiContextBadges(cachedReleaseContext);
    } else {
        const changelogBadge = get('ai-changelog-badge');
        const gitBadge = get('ai-git-badge');
        const gitWarning = get('ai-git-warning');
        if (changelogBadge) {
            changelogBadge.textContent = 'Detecting…';
            changelogBadge.classList.remove('ready');
        }
        if (gitBadge) {
            gitBadge.textContent = 'Detecting…';
            gitBadge.classList.remove('ready', 'warning');
        }
        if (gitWarning) {
            gitWarning.style.display = 'none';
        }
    }

    // Always refresh current project context in background so repoUrl reflects current Git remote
    refreshReleaseContext();

    modal.style.display = 'flex';
}

function resetDotShareAiModalBtn(): void {
    const aiGenBtn = get<HTMLButtonElement>('btn-ai-modal-generate');
    if (aiGenBtn) {
        aiGenBtn.disabled = releaseContextLoading || !releaseContextAvailable;
        aiGenBtn.textContent = releaseContextLoading ? 'Reading release…' : releaseContextAvailable ? '✨ Generate with DotShare AI' : 'Release unavailable';
    }
}

/** The attached files, for new AI text that fills `count` posts. */
function keptMedia(count: number): string[][] {
    const media = threadPosts.map(post => [...post.mediaFilePaths]);
    return [...media.slice(0, count - 1), media.slice(count - 1).flat()];
}

function populateThreadFromParts(parts: string[], media: string[][] = []): void {
    if (!threadContainer || !parts.length) return;
    
    // Clear existing posts
    threadContainer.innerHTML = '';
    threadPosts.length = 0;
    pendingFiles.clear();

    const max = window.__PLATFORM_DATA__?.maxChars || 280;

    parts.forEach((partText, index) => {
        threadPosts.push({ text: partText, mediaFilePaths: [...(media[index] ?? [])] });
        const div = document.createElement('div');
        div.innerHTML = `<div class="thread-post" data-thread-index="${index}"><div class="thread-post-header"><span class="thread-post-label">Post ${index + 1}</span><span class="thread-char-counter" data-thread-counter="${index}">${partText.length} / ${max}</span><button class="btn btn-ghost btn-sm btn-remove-thread-post" data-remove-index="${index}">✕</button></div><textarea class="thread-textarea" data-thread-textarea="${index}" placeholder="What's on your mind?" rows="3">${escHtml(partText)}</textarea><div class="thread-post-actions"><button class="btn btn-ghost btn-sm thread-media-btn" data-thread-media="${index}">📎 Media</button><button class="btn btn-ghost btn-sm thread-video-btn" data-thread-video="${index}" title="Attach a video from this computer">🎬 Video</button><input type="file" class="thread-file-input" data-thread-file="${index}" accept="image/jpeg,image/png,image/gif,image/webp" style="display:none;" multiple /><div class="thread-media-preview" data-thread-preview="${index}" style="display:none;"><span class="thread-media-name"></span><button class="btn btn-ghost btn-sm thread-remove-media" data-thread-remove="${index}">✕</button></div></div></div>`.trim();
        const first = div.firstChild;
        if (first) {
            threadContainer.appendChild(first);
            wireThreadPostEvents(index);
            updateThreadCharCounter(index);
            renderAttachments(first as HTMLElement);
        }
    });

    reIndexThreads();
    updateThreadShareBtn();
}

// Wire modal open triggers
btnGen?.addEventListener('click', openDotShareAiModal);
get('btn-dotshare-ai-threads')?.addEventListener('click', openDotShareAiModal);
get('btn-quick-change-tone')?.addEventListener('click', openDotShareAiModal);
get('btn-dotshare-ai-blog')?.addEventListener('click', openDotShareAiModal);

// Close modal triggers
get('closeDotShareAiModal')?.addEventListener('click', () => {
    resetDotShareAiModalBtn();
    const m = get('dotshareAiModal');
    if (m) m.style.display = 'none';
});
get('cancelDotShareAiBtn')?.addEventListener('click', () => {
    resetDotShareAiModalBtn();
    const m = get('dotshareAiModal');
    if (m) m.style.display = 'none';
});

// Custom angle checkbox toggle
get<HTMLInputElement>('ai-src-custom')?.addEventListener('change', (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    const card = get('card-src-custom');
    if (card) card.classList.toggle('active', checked);
    const container = get('ai-custom-prompt-container');
    if (container) container.style.display = checked ? 'block' : 'none';
});

// Source cards toggle
['changelog', 'git', 'editor'].forEach(srcKey => {
    get<HTMLInputElement>(`ai-src-${srcKey}`)?.addEventListener('change', (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        const card = get(`card-src-${srcKey}`);
        if (card) card.classList.toggle('active', checked);
    });
});

// CTA collapsible section toggle
get('ai-cta-toggle-header')?.addEventListener('click', () => {
    const content = get('ai-cta-content');
    const icon = get('ai-cta-toggle-icon');
    if (content) {
        const isHidden = content.style.display === 'none' || !content.style.display;
        content.style.display = isHidden ? 'block' : 'none';
        if (icon) icon.style.transform = isHidden ? 'rotate(90deg)' : 'rotate(0deg)';
    }
});

// Repository CTA checkbox toggle
get<HTMLInputElement>('ai-cta-repo-check')?.addEventListener('change', (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    const card = get('card-cta-repo');
    if (card) card.classList.toggle('active', checked);
    updateCtaActiveCount();
});

// CTA Add Form buttons
get('btn-add-cta-link')?.addEventListener('click', () => openCtaAddForm());
get('btn-cancel-add-cta')?.addEventListener('click', closeCtaAddForm);
get('btn-save-new-cta')?.addEventListener('click', () => {
    const idInput = get<HTMLInputElement>('ai-edit-cta-id');
    const emojiInput = get<HTMLInputElement>('ai-new-cta-emoji');
    const labelInput = get<HTMLInputElement>('ai-new-cta-label');
    const urlInput = get<HTMLInputElement>('ai-new-cta-url');

    const label = labelInput?.value.trim() || '';
    const url = urlInput?.value.trim() || '';
    const emoji = emojiInput?.value.trim() || '🔗';
    const editId = idInput?.value;

    if (!label) {
        toast('⚠️ Please enter a label for the link.', 'warning');
        return;
    }
    const lower = url.toLowerCase();
    if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
        toast('⚠️ Please enter a valid URL starting with http:// or https://', 'warning');
        return;
    }

    const duplicate = savedUserCtaLinks.some(link => link.url === url && link.id !== editId);
    if (duplicate) {
        toast('⚠️ This URL is already saved.', 'warning');
        return;
    }

    if (editId) {
        const idx = savedUserCtaLinks.findIndex(l => l.id === editId);
        if (idx !== -1) {
            savedUserCtaLinks[idx] = { id: editId, label, url, emoji };
        }
    } else {
        savedUserCtaLinks.push({
            id: 'cta_' + Date.now(),
            label,
            url,
            emoji
        });
    }

    send('saveUserCtaLinks', { links: savedUserCtaLinks });
    closeCtaAddForm();
    renderSavedCtaLinks();
    updateCtaActiveCount();
    toast('✅ CTA link saved!', 'success');
});

// Tone pills selection
document.querySelectorAll<HTMLElement>('.ai-tone-pill').forEach(pill => {
    pill.addEventListener('click', () => {
        document.querySelectorAll('.ai-tone-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        const radio = pill.querySelector<HTMLInputElement>('input[type="radio"]');
        if (radio) radio.checked = true;
    });
});

// Generate post button in modal
get('btn-ai-modal-generate')?.addEventListener('click', () => {
    if (releaseContextLoading || !releaseContextAvailable) return;
    const creds = getSelectedAiModelCredentials();

    const useChangelog = get<HTMLInputElement>('ai-src-changelog')?.checked ?? true;
    const useGit = get<HTMLInputElement>('ai-src-git')?.checked ?? true;
    const useCustom = get<HTMLInputElement>('ai-src-custom')?.checked ?? false;
    const useEditor = get<HTMLInputElement>('ai-src-editor')?.checked ?? false;
    const customPromptVal = get<HTMLTextAreaElement>('ai-custom-prompt')?.value.trim();

    if (!useChangelog && !useGit && !useEditor && (!useCustom || !customPromptVal)) {
        toast('⚠️ Please select at least one context source or provide a custom topic.', 'warning');
        return;
    }

    const selectedToneRadio = document.querySelector<HTMLInputElement>('input[name="ai-tone"]:checked');
    const selectedTone = (selectedToneRadio?.value as PostTone) || 'professional';
    lastGeneratedTone = selectedTone;

    const selectedLanguage = (get<HTMLSelectElement>('ai-language-select')?.value as 'en' | 'ar') || 'en';
    const includeHashtags = get<HTMLInputElement>('ai-opt-hashtags')?.checked ?? true;
    const threadMode = get<HTMLInputElement>('ai-opt-thread')?.checked ?? false;
    const targetPlatform = (activeCommandPlatform || window.__PLATFORM_DATA__?.platform || 'x') as SocialPlatform;

    // Collect selected CTA Links (Repository + Saved Links)
    const selectedCtaLinks: ReleaseCtaLink[] = [];
    const repoChecked = get<HTMLInputElement>('ai-cta-repo-check')?.checked;
    if (repoChecked && cachedReleaseContext?.repoUrl) {
        selectedCtaLinks.push({
            id: 'current-repository',
            label: 'Repository',
            url: cachedReleaseContext.repoUrl,
            emoji: '⭐',
            source: 'repository'
        });
    }
    savedUserCtaLinks.forEach(link => {
        if (selectedSavedCtaLinkIds.has(link.id)) {
            selectedCtaLinks.push({
                id: link.id,
                label: link.label,
                url: link.url,
                emoji: link.emoji,
                source: 'saved'
            });
        }
    });

    // Filter context selectively from cache while preserving all enriched fields
    const filteredContext: ProjectReleaseContext = {
        ...(cachedReleaseContext || { projectName: 'Project', recentCommits: [] }),
        version: useChangelog ? cachedReleaseContext?.version : undefined,
        changelogNotes: useChangelog ? cachedReleaseContext?.changelogNotes : [],
        latestCommit: useGit ? cachedReleaseContext?.latestCommit : undefined,
        recentCommits: useGit ? cachedReleaseContext?.recentCommits : [],
        gitDiffSummary: useGit ? cachedReleaseContext?.gitDiffSummary : undefined,
        gitBaseTag: useGit ? cachedReleaseContext?.gitBaseTag : undefined,
        gitDirty: useGit ? cachedReleaseContext?.gitDirty : undefined,
        gitCommitCount: useGit ? cachedReleaseContext?.gitCommitCount : undefined,
        relevantCodeSnippets: useGit ? cachedReleaseContext?.relevantCodeSnippets : undefined,
        dependencyChanges: useGit ? cachedReleaseContext?.dependencyChanges : undefined,
        relevantCommits: useGit ? cachedReleaseContext?.relevantCommits : undefined,
        matchingDocNotes: cachedReleaseContext?.matchingDocNotes,
        activeEditorContext: useEditor ? cachedReleaseContext?.activeEditorContext : undefined
    };

    const request: ReleaseGenerationRequest = {
        context: filteredContext,
        targetPlatforms: [targetPlatform],
        tone: selectedTone,
        language: selectedLanguage,
        includeHashtags,
        includeCodeSnippets: get<HTMLInputElement>('ai-opt-code')?.checked ?? true,
        scope: get<HTMLSelectElement>('ai-release-scope')?.value === 'working_tree' ? 'working_tree' : 'release',
        releaseTag: get<HTMLSelectElement>('ai-release-scope')?.value === 'working_tree' ? undefined : get<HTMLSelectElement>('ai-release-tag')?.value || undefined,
        sources: ['readme', ...(useChangelog ? ['changelog', 'docs_search'] as const : []), ...(useGit ? ['git_commits', 'git_diff', 'dependencies'] as const : []), ...(useEditor ? ['active_editor'] as const : [])],
        threadMode,
        customPrompt: useCustom ? customPromptVal : undefined,
        topicQuery: useCustom ? customPromptVal : undefined,
        includeActiveEditor: useEditor,
        ctaLinks: selectedCtaLinks.length > 0 ? selectedCtaLinks : undefined
    };

    const genBtn = get<HTMLButtonElement>('btn-ai-modal-generate');
    if (genBtn) {
        genBtn.disabled = true;
        genBtn.textContent = '⏳ Generating with DotShare AI…';
    }

    send('generateReleasePost', {
        request,
        selectedModel: creds
    });

    toast('✨ DotShare AI is crafting your post…', 'info', 5000);
});

// ── Composer Lock ─────────────────────────────────────────────────────────────
function setComposerLocked(locked: boolean): void {
    if (textarea) textarea.disabled = locked;
    if (btnMedia) btnMedia.disabled = locked;
    if (btnVideo) btnVideo.disabled = locked;
    if (fileInput) fileInput.disabled = locked;
    if (aiSelect) aiSelect.disabled = locked;
    document.querySelectorAll<HTMLButtonElement>('#youtube-fields button').forEach(button => { if (button.id !== 'youtube-ai-generate') button.disabled = locked; });
    ['youtube-title', 'youtube-tags', 'youtube-privacy', 'youtube-kids', 'youtube-playlist', 'youtube-new-playlist'].forEach(id => { const el = get<HTMLInputElement | HTMLSelectElement>(id); if (el) el.disabled = locked; });
    if (btnAddThread) btnAddThread.disabled = locked;
    document.querySelectorAll<HTMLTextAreaElement>('.thread-textarea').forEach(ta => ta.disabled = locked);
    document.querySelectorAll<HTMLButtonElement>('.thread-media-btn, .thread-video-btn, .thread-remove-media, .btn-remove-thread-post').forEach(b => b.disabled = locked);
    document.querySelectorAll<HTMLInputElement>('.thread-file-input').forEach(i => i.disabled = locked);
    const blogBody = get<HTMLTextAreaElement>('blog-body');
    if (blogBody) blogBody.disabled = locked;
    ['blog-title', 'blog-tags', 'blog-description', 'blog-cover-image', 'blog-canonical-url', 'blog-series'].forEach(id => {
        const el = get<HTMLInputElement | HTMLTextAreaElement>(id);
        if (el) el.disabled = locked;
    });
}

function resetAllComposers(): void {
    if (textarea) { textarea.value = ''; updateCharCounter(); updateShareBtn(); }
    ['blog-body', 'blog-title', 'blog-tags', 'blog-description', 'blog-cover-image', 'blog-canonical-url', 'blog-series', 'redditSubreddit', 'redditTitle'].forEach(id => { const el = get<HTMLInputElement | HTMLTextAreaElement>(id); if (el) el.value = ''; });
    activeMediaPaths = [];
    pendingFiles.clear();
    fileInfo.clear();
    if (aiSelect) aiSelect.value = '';
    fillYouTubeFields();
    renderAttachments();
    setComposerLocked(false);
    setBtnLoading('btn-share', false);
    setBtnLoading('btn-generate-ai', false);
    setBtnLoading('btn-read-md-file', false);
    const tBtn = get<HTMLButtonElement>('btn-share-thread');
    if (tBtn) { tBtn.classList.remove('loading'); }
    resetBlogPublishUi();
    // Reset thread composer
    if (threadContainer) {
        threadContainer.innerHTML = '';
        threadPosts.length = 0;
        threadPosts.push({ text: '', mediaFilePaths: [] });
        const maxChars = window.__PLATFORM_DATA__?.maxChars || 280;
        const div = document.createElement('div');
        div.innerHTML = `<div class="thread-post" data-thread-index="0"><div class="thread-post-header"><span class="thread-post-label">Post 1</span><span class="thread-char-counter" data-thread-counter="0">0 / ${maxChars}</span><button class="btn btn-ghost btn-sm btn-remove-thread-post" data-remove-index="0">✕</button></div><textarea class="thread-textarea" data-thread-textarea="0" placeholder="What's on your mind?" rows="3"></textarea><div class="thread-post-actions"><button class="btn btn-ghost btn-sm thread-media-btn" data-thread-media="0">📎 Media</button><button class="btn btn-ghost btn-sm thread-video-btn" data-thread-video="0" title="Attach a video from this computer">🎬 Video</button><input type="file" class="thread-file-input" data-thread-file="0" accept="image/jpeg,image/png,image/gif,image/webp" style="display:none;" multiple /><div class="thread-media-preview" data-thread-preview="0" style="display:none;"><span class="thread-media-name"></span><button class="btn btn-ghost btn-sm thread-remove-media" data-thread-remove="0">✕</button></div></div></div>`.trim();
        const first = div.firstChild;
        if (first) threadContainer.appendChild(first);
        wireThreadPostEvents(0);
    }
    updateThreadShareBtn();
}

// ── Blog Publisher ────────────────────────────────────────────────────────────

function updateBlogStats(): void {
    const text = get<HTMLTextAreaElement>('blog-body')?.value || '';
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = text.length;
    const readTime = Math.max(1, Math.ceil(words / 200));

    const wordEl = get('blog-word-count');
    const charEl = get('blog-char-count');
    const timeEl = get('blog-reading-time');

    if (wordEl) wordEl.textContent = `${words.toLocaleString()} words`;
    if (charEl) charEl.textContent = `${chars.toLocaleString()} characters`;
    if (timeEl) timeEl.textContent = `${readTime} min read`;
}

function updateBlogRenderedPreview(): void {
    const previewEl = get('blog-rendered-preview');
    if (!previewEl) return;
    const markdownText = get<HTMLTextAreaElement>('blog-body')?.value.trim() || '';
    try {
        const article = document.createElement('article');
        article.className = 'blog-preview-article';
        const header = document.createElement('header');
        header.className = 'blog-preview-header';
        const title = get<HTMLInputElement>('blog-title')?.value.trim() || '';
        if (title) {
            const heading = document.createElement('h1');
            heading.className = 'blog-preview-title';
            heading.dir = 'auto';
            heading.textContent = title;
            header.appendChild(heading);
        }
        const description = get<HTMLTextAreaElement>('blog-description')?.value.trim();
        if (description) {
            const summary = document.createElement('p');
            summary.className = 'blog-preview-description';
            summary.dir = 'auto';
            summary.textContent = description;
            header.appendChild(summary);
        }
        const tags = get<HTMLInputElement>('blog-tags')?.value.split(',').map(tag => tag.trim().replace(/^#+/, '')).filter(Boolean) || [];
        if (tags.length) {
            const list = document.createElement('div');
            list.className = 'blog-preview-tags';
            list.setAttribute('aria-label', 'Article tags');
            for (const tag of [...new Set(tags)]) {
                const badge = document.createElement('span');
                badge.className = 'blog-preview-tag';
                badge.textContent = `#${tag}`;
                list.appendChild(badge);
            }
            header.appendChild(list);
        }
        if (header.childElementCount) article.appendChild(header);
        const body = document.createElement('div');
        body.className = 'blog-preview-body';
        body.dir = 'auto';
        if (markdownText) {
            body.innerHTML = DOMPurify.sanitize(marked.parse(markdownText) as string);
            // Imported Markdown may repeat the metadata title as its opening H1.
            const first = body.firstElementChild;
            if (title && first?.tagName === 'H1' && first.textContent?.trim() === title) first.remove();
            for (const anchor of body.querySelectorAll<HTMLAnchorElement>('a')) {
                const href = anchor.getAttribute('href') || '';
                anchor.removeAttribute('target');
                if (!href.startsWith('#') && !getPreviewWebUrl(href)) {
                    anchor.removeAttribute('href');
                    anchor.setAttribute('aria-disabled', 'true');
                }
            }
        } else {
            body.className += ' blog-preview-empty';
            body.textContent = 'No article content to preview yet. Read a Markdown file or generate an article with DotShare AI.';
        }
        article.appendChild(body);
        previewEl.replaceChildren(article);
    } catch {
        previewEl.innerHTML = `<div style="color:var(--vscode-errorForeground);padding:10px;">Failed to render Markdown preview</div>`;
    }
}

function openBlogPreviewLink(event: MouseEvent): void {
    if (event.type === 'auxclick' && event.button !== 1) return;
    const anchor = event.target instanceof Element ? event.target.closest('a') : null;
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.getAttribute('href') || '';
    if (href.startsWith('#')) {
        try {
            const id = decodeURIComponent(href.slice(1));
            const target = [...(get('blog-rendered-preview')?.querySelectorAll<HTMLElement>('[id]') || [])].find(element => element.id === id);
            target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
        } catch { /* Ignore malformed anchors. */ }
        return;
    }
    const url = getPreviewWebUrl(href);
    if (url) send('openArticlePreviewLink', { url });
}

get('blog-rendered-preview')?.addEventListener('click', openBlogPreviewLink);
get('blog-rendered-preview')?.addEventListener('auxclick', openBlogPreviewLink);

['blog-title', 'blog-description', 'blog-tags'].forEach(id => {
    get(id)?.addEventListener('input', updateBlogRenderedPreview);
});

function revealBlogPublisherUi(): void {
    const preview = get('blog-preview');
    if (preview) preview.style.display = 'block';
    const card = get('blog-platforms-card');
    const actions = get('blog-actions');
    if (card) card.style.display = 'block';
    if (actions) actions.style.display = 'flex';
    updateBlogStats();
    updateBlogRenderedPreview();
    updateBlogPublishButtonsState();
}

function getBlogBodyText(): string {
    return get<HTMLTextAreaElement>('blog-body')?.value.trim() || get<HTMLTextAreaElement>('post-text')?.value.trim() || '';
}

function getSingleBlogPlatform(): 'devto' | null {
    const v = get<HTMLInputElement>('blog-single-platform')?.value?.trim();
    return v === 'devto' ? v : null;
}

function updateBlogPublishButtonsState(): void {
    const has = getBlogBodyText().length > 0;
    (['btn-publish-blog-devto', 'btn-publish-blog', 'btn-schedule-blog'] as const).forEach(id => {
        const b = get<HTMLButtonElement>(id);
        if (b) {
            if (!b.getAttribute('data-original-label')) {
                const initialText = b.textContent?.trim();
                if (initialText) b.setAttribute('data-original-label', initialText);
            }
            const platform = id.includes('devto') ? 'devto'
                           : (getSingleBlogPlatform() || '');

            const originalLabel = b.getAttribute('data-original-label');
            const defaultLabel = platform === 'devto' ? '🚀 Publish to Dev.to'
                               : (platform ? `🚀 Publish to ${platform}` : '🚀 Publish Article');
            const targetLabel = originalLabel || defaultLabel;

            if (platform && !globalConnectedPlatforms.includes(platform)) {
                // For schedule buttons, we strictly require Cloud OAuth.
                if (id.includes('schedule')) {
                    b.disabled = true;
                    b.title = '🔗 Connect in Dashboard to enable cloud scheduling';
                } else {
                    // For regular publish buttons, we allow local tokens.
                    b.disabled = !has;
                    b.textContent = targetLabel;
                }
            } else {
                b.disabled = !has;
                if (id.includes('schedule')) {
                    b.title = '';
                } else {
                    b.textContent = targetLabel;
                }
            }
        }
    });
}

function resetBlogPublishUi(): void {
    const bDev = get<HTMLButtonElement>('btn-publish-blog-devto');
    if (bDev) { setBtnLoading('btn-publish-blog-devto', false); }
    updateBlogPublishButtonsState();
}

function sendBlogShare(platform: 'devto', publishStatus: string): void {
    const body = getBlogBodyText();
    if (!body) { toast('No article body to publish. Read a Markdown file first.', 'warning'); return; }
    if (pendingFiles.size) { toast('An image is still uploading. Publish when it is done.', 'warning'); return; }
    send('shareBlog', {
        platforms: [platform], post: body,
        title: get<HTMLInputElement>('blog-title')?.value.trim(),
        tags: get<HTMLInputElement>('blog-tags')?.value.trim().split(',').map(t => t.trim()).filter(Boolean),
        description: get<HTMLTextAreaElement>('blog-description')?.value.trim(),
        coverImage: get<HTMLInputElement>('blog-cover-image')?.value.trim() || undefined,
        canonicalUrl: get<HTMLInputElement>('blog-canonical-url')?.value.trim() || undefined,
        series: get<HTMLInputElement>('blog-series')?.value.trim() || undefined,
        publishStatus, published: publishStatus === 'published', aiDisclosure: aiDisclosure(),
    });
    toast('Publishing article…', 'info');
}

function wireBlogPublishButton(btn: HTMLButtonElement | null, platform: 'devto', getStatus: () => string): void {
    if (!btn) return;
    btn.addEventListener('click', () => {
        try {
            btn.disabled = true; btn.textContent = '⏳ Publishing…';
            sendBlogShare(platform, getStatus() || 'draft');
        } catch {
            toast('Failed to publish article', 'error');
            resetBlogPublishUi();
        }
    });
}

get('btn-read-md-file')?.addEventListener('click', () => {
    get<HTMLButtonElement>('btn-read-md-file')?.classList.add('loading');
    send('readMarkdownFile');
    toast('Reading current file…', 'info', 2000);
});

get('btn-reset-blog-md')?.addEventListener('click', () => {
    send('resetBlogMarkdown');
    toast('Resetting to boilerplate…', 'info');
});

get<HTMLTextAreaElement>('blog-body')?.addEventListener('input', () => {
    updateBlogStats();
    updateBlogPublishButtonsState();
    const prev = get('blog-rendered-preview');
    if (prev && prev.style.display !== 'none') {
        updateBlogRenderedPreview();
    }
});

// Blog Mode Switcher (Raw Markdown vs Live Rendered Preview)
get('tab-blog-raw')?.addEventListener('click', () => {
    get('tab-blog-raw')?.classList.add('active');
    get('tab-blog-preview')?.classList.remove('active');
    const body = get('blog-body');
    const prev = get('blog-rendered-preview');
    if (body) body.style.display = 'block';
    if (prev) prev.style.display = 'none';
});

get('tab-blog-preview')?.addEventListener('click', () => {
    get('tab-blog-preview')?.classList.add('active');
    get('tab-blog-raw')?.classList.remove('active');
    const body = get('blog-body');
    const prev = get('blog-rendered-preview');
    if (body) body.style.display = 'none';
    if (prev) {
        prev.style.display = 'block';
        updateBlogRenderedPreview();
    }
});

wireBlogPublishButton(get<HTMLButtonElement>('btn-publish-blog-devto'), 'devto', () => get<HTMLSelectElement>('blog-publish-status-devto')?.value || 'draft');

const singlePlat = getSingleBlogPlatform();
if (singlePlat) wireBlogPublishButton(get<HTMLButtonElement>('btn-publish-blog'), singlePlat, () => get<HTMLSelectElement>('blog-publish-status')?.value || 'draft');

// Cover Image Upload
get('btn-upload-cover')?.addEventListener('click', () => {
    get<HTMLInputElement>('cover-file-input')?.click();
});
get<HTMLInputElement>('cover-file-input')?.addEventListener('change', (e) => {
    const fileInp = e.target as HTMLInputElement;
    const file = fileInp.files?.[0];
    if (!file) return;
    const btn = get<HTMLButtonElement>('btn-upload-cover');
    if (btn) btn.textContent = '⏳';
    const id = crypto.randomUUID();
    pendingFiles.set(id, { name: file.name, placeholder: COVER });
    void sendImage(id, file, { toCloud: true });
    fileInp.value = '';
});

// Save Draft (Article)
get('btn-save-draft-blog-devto')?.addEventListener('click', () => {
    const body = getBlogBodyText();
    if (!body) { toast('Draft cannot be empty.', 'warning'); return; }
    const title = get<HTMLInputElement>('blog-title')?.value.trim() || 'Untitled Article';
    send('saveLocalDraft', {
        draftId: activeDraftId,
        draft: {
            type: 'article',
            title,
            platforms: ['devto'],
            data: {
                title,
                bodyMarkdown: body,
                tags: get<HTMLInputElement>('blog-tags')?.value.trim().split(',').map(t => t.trim()).filter(Boolean),
                description: get<HTMLTextAreaElement>('blog-description')?.value.trim(),
                coverImage: get<HTMLInputElement>('blog-cover-image')?.value.trim(),
                canonicalUrl: get<HTMLInputElement>('blog-canonical-url')?.value.trim(),
                status: 'draft',
                aiDisclosure: aiDisclosure()
            }
        }
    });
    toast(activeDraftId ? 'Draft updated!' : 'Draft saved!', 'success');
});

// ── Thread Composer ───────────────────────────────────────────────────────────
const threadContainer = get('thread-posts');
const btnAddThread   = get<HTMLButtonElement>('btn-add-thread-post');
const btnShareThread = get<HTMLButtonElement>('btn-share-thread');

const threadPosts: Array<{ text: string; mediaFilePaths: string[] }> = [
    { text: '', mediaFilePaths: [] }
];

/** The thread as it will be sent; the AI line goes on the last part. */
const threadOutgoing = (): Array<{ text: string }> => outgoing(threadPosts.map(post => ({ text: post.text, media: post.mediaFilePaths })));

function updateThreadCharCounter(index: number): void {
    const el = document.querySelector<HTMLElement>(`[data-thread-counter="${index}"]`);
    const ta = document.querySelector<HTMLTextAreaElement>(`[data-thread-textarea="${index}"]`);
    if (!el || !ta) return;
    const len = (threadOutgoing()[index]?.text ?? ta.value).length;
    const max = window.__PLATFORM_DATA__?.maxChars || 280;
    el.textContent = `${len} / ${max}`;
    el.classList.remove('warn', 'error');
    if (len > max) el.classList.add('error');
    else if (len > Math.floor(max * 0.8)) el.classList.add('warn');
}

function updateThreadShareBtn(): void {
    if (!btnShareThread) return;
    const max = window.__PLATFORM_DATA__?.maxChars || 280;
    const hasContent = threadPosts.some(p => p.text.trim() || p.mediaFilePaths.length > 0);
    const tooLong = threadOutgoing().some(p => p.text.length > max);
    updateAiNote(threadPosts.some(p => p.mediaFilePaths.length > 0));
    
    const p = activeCommandPlatform || (window as { __AUTO_THREAD_PLATFORM__?: string }).__AUTO_THREAD_PLATFORM__;
    const connected = !p || globalConnectedPlatforms.includes(p);
    
    // Share Thread: always available via local credentials
    btnShareThread.disabled = !hasContent || tooLong || pendingFiles.size > 0;
    btnShareThread.textContent = '🚀 Share Thread';

    // Schedule Thread: requires cloud OAuth
    const btnSchedThread = get<HTMLButtonElement>('btn-schedule-thread');
    if (btnSchedThread) {
        if (!connected) {
            btnSchedThread.disabled = true;
            btnSchedThread.title = '🔗 Connect in Dashboard to enable cloud scheduling';
        } else {
            btnSchedThread.disabled = !hasContent || tooLong || pendingFiles.size > 0;
            btnSchedThread.title = '';
        }
    }
}

function reIndexThreads(): void {
    document.querySelectorAll<HTMLElement>('.thread-post').forEach((p, i) => {
        p.setAttribute('data-thread-index', String(i));
        const label = p.querySelector('.thread-post-label');
        if (label) label.textContent = `Post ${i + 1}`;
        p.querySelector('.thread-textarea')?.setAttribute('data-thread-textarea', String(i));
        p.querySelector('.thread-char-counter')?.setAttribute('data-thread-counter', String(i));
        p.querySelector('.btn-remove-thread-post')?.setAttribute('data-remove-index', String(i));
        p.querySelector('.thread-media-btn')?.setAttribute('data-thread-media', String(i));
        p.querySelector('.thread-video-btn')?.setAttribute('data-thread-video', String(i));
        p.querySelector('.thread-file-input')?.setAttribute('data-thread-file', String(i));
        p.querySelector('.thread-media-preview')?.setAttribute('data-thread-preview', String(i));
        p.querySelector('.thread-remove-media')?.setAttribute('data-thread-remove', String(i));
    });
}

function wireThreadPostEvents(index: number): void {
    const ta        = document.querySelector<HTMLTextAreaElement>(`[data-thread-textarea="${index}"]`);
    const mediaBtn  = document.querySelector<HTMLButtonElement>(`[data-thread-media="${index}"]`);
    const fileInp   = document.querySelector<HTMLInputElement>(`[data-thread-file="${index}"]`);
    const remMedia  = document.querySelector<HTMLButtonElement>(`[data-thread-remove="${index}"]`);
    const remPost   = document.querySelector<HTMLButtonElement>(`[data-remove-index="${index}"]`);

    const videoBtn  = document.querySelector<HTMLButtonElement>(`[data-thread-video="${index}"]`);
    // Removing an earlier post moves this one, so its position is read when something happens.
    const card      = ta?.closest<HTMLElement>('.thread-post');
    const at        = (): number => Number(card?.dataset.threadIndex ?? index);

    card?.addEventListener('focusin', () => { activeThreadCard = card; });
    ta?.addEventListener('input', () => { if (threadPosts[at()]) threadPosts[at()].text = ta.value; updateThreadCharCounter(at()); updateThreadShareBtn(); });
    mediaBtn?.addEventListener('click', () => fileInp?.click());
    videoBtn?.addEventListener('click', () => send('selectVideo', { threadIndex: at() }));

    fileInp?.addEventListener('change', () => {
        if (card) void attachImages(Array.from(fileInp.files ?? []), card);
        fileInp.value = ''; // So the same file can be picked again.
    });

    remMedia?.addEventListener('click', () => {
        if (!card) return;
        attachedPaths(card).length = 0;
        for (const [id] of pendingFor(card)) pendingFiles.delete(id);
        renderAttachments(card);
    });

    remPost?.addEventListener('click', () => {
        threadPosts.splice(at(), 1);
        for (const [id] of pendingFor(card ?? undefined)) pendingFiles.delete(id);
        card?.remove();
        reIndexThreads();
        updateThreadShareBtn();
    });
}

// Wire first thread post
wireThreadPostEvents(0);

btnAddThread?.addEventListener('click', () => {
    const index = threadPosts.length;
    threadPosts.push({ text: '', mediaFilePaths: [] });
    const max = window.__PLATFORM_DATA__?.maxChars || 280;
    const div = document.createElement('div');
    div.innerHTML = `<div class="thread-post" data-thread-index="${index}"><div class="thread-post-header"><span class="thread-post-label">Post ${index + 1}</span><span class="thread-char-counter" data-thread-counter="${index}">0 / ${max}</span><button class="btn btn-ghost btn-sm btn-remove-thread-post" data-remove-index="${index}">✕</button></div><textarea class="thread-textarea" data-thread-textarea="${index}" placeholder="What's on your mind?" rows="3"></textarea><div class="thread-post-actions"><button class="btn btn-ghost btn-sm thread-media-btn" data-thread-media="${index}">📎 Media</button><button class="btn btn-ghost btn-sm thread-video-btn" data-thread-video="${index}" title="Attach a video from this computer">🎬 Video</button><input type="file" class="thread-file-input" data-thread-file="${index}" accept="image/jpeg,image/png,image/gif,image/webp" style="display:none;" multiple /><div class="thread-media-preview" data-thread-preview="${index}" style="display:none;"><span class="thread-media-name"></span><button class="btn btn-ghost btn-sm thread-remove-media" data-thread-remove="${index}">✕</button></div></div></div>`.trim();
    const first = div.firstChild;
    if (first && threadContainer) { threadContainer.appendChild(first); wireThreadPostEvents(index); reIndexThreads(); }
});

btnShareThread?.addEventListener('click', () => {
    const valid = threadPosts.filter(p => p.text.trim() || p.mediaFilePaths.length > 0);
    if (!valid.length) { toast('Thread is empty', 'warning'); return; }
    setComposerLocked(true);
    if (btnShareThread) { btnShareThread.classList.add('loading'); btnShareThread.disabled = true; btnShareThread.textContent = '⏳ Sharing Thread…'; }
    send('shareThread', {
        platform: activeCommandPlatform || (window as { __AUTO_THREAD_PLATFORM__?: string }).__AUTO_THREAD_PLATFORM__,
        posts: valid.map(p => ({ text: p.text, mediaFilePaths: p.mediaFilePaths })),
        aiDisclosure: aiDisclosure()
    });
});

get('btn-schedule-thread')?.addEventListener('click', () => openScheduleModal('thread'));

// ── AI Model Modal ────────────────────────────────────────────────────────────
const aiKeySaved: Record<string, boolean> = {};
const aiModelRequests: Record<string, number> = {};
function requestAiModels(provider: string, apiKey = ''): void {
    const requestId = (aiModelRequests[provider] || 0) + 1;
    aiModelRequests[provider] = requestId;
    send('fetchAiModels', { provider, apiKey, requestId });
}

interface ModelChoice { value: string; text: string }
const modelChoices = new Map<HTMLSelectElement, ModelChoice[]>();
/** Fills a model list, with a search box above it when the list is long. */
function showModels(select: HTMLSelectElement, choices: ModelChoice[], wanted: string): void {
    modelChoices.set(select, choices);
    let search = get<HTMLInputElement>(`${select.id}Search`);
    if (!search && choices.length > 25) {
        search = document.createElement('input');
        search.type = 'search'; search.id = `${select.id}Search`; search.className = 'model-search'; search.dir = 'auto';
        search.setAttribute('aria-label', 'Search models');
        search.addEventListener('input', () => { filterModels(select, select.value); select.dispatchEvent(new Event('change')); });
        select.before(search);
    }
    if (search) {
        search.style.display = choices.length > 25 ? '' : 'none';
        search.placeholder = `Search ${choices.length} models`;
        if (choices.length <= 25) search.value = '';
    }
    filterModels(select, wanted);
}
function filterModels(select: HTMLSelectElement, wanted: string): void {
    const words = (get<HTMLInputElement>(`${select.id}Search`)?.value || '').toLowerCase().split(/\s+/).filter(Boolean);
    const all = modelChoices.get(select) || [], found = all.filter(({ text }) => words.every(word => text.toLowerCase().includes(word)));
    select.replaceChildren(...found.map(({ value, text }) => new Option(text, value)));
    if (found.some(({ value }) => value === wanted)) select.value = wanted;
    else if (all.length && !found.length) select.add(new Option('No model matches your search', ''));
}

function renderAiKeyStatus(provider: string, saved: boolean): void {
    aiKeySaved[provider] = saved;
    const panel = get(`${provider}Panel`);
    const badge = get(`${provider}KeyBadge`);
    const input = panel?.querySelector<HTMLInputElement>('input[type="password"]');
    const group = input?.closest<HTMLElement>('.input-group');
    if (badge) {
        badge.className = `key-status-badge ${saved ? 'saved' : 'missing'}`;
        badge.textContent = saved ? '🔒 Key Saved & Active' : '⚠️ Not Configured';
    }
    if (input && group) {
        if (!input.value.trim()) {
            group.style.display = saved ? 'none' : '';
            input.placeholder = 'Enter a new API key';
        }
        let change = get(`${provider}ReplaceKey`);
        if (!change) {
            change = document.createElement('button');
            change.id = `${provider}ReplaceKey`;
            change.className = 'credential-change-btn';
            change.setAttribute('type', 'button');
            change.textContent = 'Change saved key';
            group.before(change);
            change.addEventListener('click', () => {
                group.style.display = '';
                input.value = '';
                input.placeholder = 'Enter a replacement API key';
                input.focus();
                change!.style.display = 'none';
            });
        }
        change.style.display = saved && !input.value.trim() ? '' : 'none';
    }
}

function discardAiKeyReplacements(): void {
    if (apiKeyDebounceTimer) clearTimeout(apiKeyDebounceTimer);
    Object.entries(aiKeySaved).forEach(([provider, saved]) => {
        const input = get(`${provider}Panel`)?.querySelector<HTMLInputElement>('input[type="password"]');
        if (input) input.value = '';
        aiModelRequests[provider] = (aiModelRequests[provider] || 0) + 1;
        renderAiKeyStatus(provider, saved);
    });
}

function loadModelsForActiveProvider(): void {
    const activeTab = document.querySelector<HTMLElement>('.tab-btn.active[data-provider]');
    const provider = activeTab?.getAttribute('data-provider');
    if (!provider) return;
    const panel = get(`${provider}Panel`);
    if (!panel) return;
    const keyInput = panel.querySelector<HTMLInputElement>('input[type="password"]');
    const select = panel.querySelector<HTMLSelectElement>('select');
    if (select) {
        select.disabled = true;
        select.innerHTML = '<option value="" selected disabled>Loading available models...</option>';
    }
    // Empty key is intentional: backend falls back to stored SecretStorage key
    requestAiModels(provider, keyInput?.value.trim() || '');
}

function openModelModal(): void {
    const modal = get('modelModal');
    if (!modal) return;
    modal.style.display = 'flex';
    loadModelsForActiveProvider();
}

get('btn-ai-model')?.addEventListener('click', openModelModal);
get('btn-ai-keys-config')?.addEventListener('click', openModelModal);

document.querySelectorAll<HTMLElement>('[id^="closeModal"], [id^="close-modal-btn"]').forEach(btn => {
    btn.addEventListener('click', () => { const m = btn.closest('.modal') as HTMLElement | null; if (m) { m.style.display = 'none'; if (m.id === 'modelModal') discardAiKeyReplacements(); } });
});

get('applyModelBtn')?.addEventListener('click', () => {
    const panel = document.querySelector('.provider-panel.active');
    if (!panel) return;
    const provider = panel.id.replace('Panel', '');
    const keyInput = panel.querySelector<HTMLInputElement>('input[type="password"]');
    const modelSel = panel.querySelector<HTMLSelectElement>('select');
    if (keyInput && modelSel) {
        if (!modelSel.value) {
            toast('Please select an AI model.', 'warning');
            return;
        }
        send('applyModelSelection', { provider, model: modelSel.value, apiKey: keyInput.value.trim() });
        // Close, clear the typed replacement and show saved status after the host confirms storage.
    }
});

let apiKeyDebounceTimer: ReturnType<typeof setTimeout> | undefined;

document.querySelectorAll<HTMLElement>('.tab-btn[data-provider]').forEach(tab => {
    tab.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn[data-provider]').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.provider-panel').forEach(p => p.classList.remove('active'));
        tab.classList.add('active');
        const provider = tab.getAttribute('data-provider') ?? '';
        const panel = get(provider + 'Panel');
        if (panel) {
            panel.classList.add('active');
            const keyInput = panel.querySelector<HTMLInputElement>('input[type="password"]');
            requestAiModels(provider, keyInput?.value.trim() || '');
        }
    });
});

document.querySelectorAll<HTMLInputElement>('.provider-panel input[type="password"]').forEach(keyInput => {
    keyInput.addEventListener('input', () => {
        const panel = keyInput.closest('.provider-panel');
        if (!panel) return;
        const provider = panel.id.replace('Panel', '');
        const select = panel.querySelector<HTMLSelectElement>('select');
        if (select) {
            select.innerHTML = '';
            const opt = document.createElement('option');
            opt.value = '';
            opt.disabled = true;
            opt.selected = true;
            opt.textContent = keyInput.value.trim() ? 'Loading live models from provider...' : `Enter your ${provider} API key to load models`;
            select.appendChild(opt);
            select.disabled = true;
        }

        if (apiKeyDebounceTimer) {
            clearTimeout(apiKeyDebounceTimer);
        }
        apiKeyDebounceTimer = setTimeout(() => {
            requestAiModels(provider, keyInput.value.trim());
        }, 400);
    });
});

// Close modals on backdrop click
document.querySelectorAll<HTMLElement>('.modal').forEach(modal => {
    modal.addEventListener('click', (e) => { if (e.target === modal) { modal.style.display = 'none'; if (modal.id === 'modelModal') discardAiKeyReplacements(); } });
});


// ── Message Handler ───────────────────────────────────────────────────────────
window.addEventListener('message', (event: MessageEvent) => {
    try {
        const msg = event.data as Record<string, unknown>;
        if (!msg?.command) return;

        switch (msg.command) {
            case 'LOGOUT_SUCCESS': {
                // Clear connected platforms list
                globalConnectedPlatforms = [];
                
                // Force UI to update button states (disabling cloud schedule buttons)
                updateShareBtn();
                updateBlogPublishButtonsState();
                updateThreadShareBtn();
                
                toast('Logged out successfully', 'info');
                break;
            }

            case 'navigate': {
                // platform-post panels receive navigate to set the active platform
                if ((msg.options as { platform?: string })?.platform) {
                    activeCommandPlatform = String((msg.options as { platform?: string }).platform);

                    setBtnLoading('btn-share', false);
                    setBtnLoading('btn-read-md-file', false);
                    setBtnLoading('btn-generate-ai', false);
                } else {
                    activeCommandPlatform = null;
                }
                updateShareBtn();
                updateThreadShareBtn();
                updateBlogPublishButtonsState();
                break;
            }

            case 'credentialsCleared': {
                document.querySelectorAll<HTMLInputElement>('.provider-panel input[type="password"]').forEach(input => { input.value = ''; });
                Object.keys(aiKeySaved).forEach(provider => {
                    aiModelRequests[provider] = (aiModelRequests[provider] || 0) + 1;
                    renderAiKeyStatus(provider, false);
                    const select = get<HTMLSelectElement>(`${provider}Model`);
                    if (select) {
                        select.disabled = true;
                        select.innerHTML = '<option value="" disabled selected>Enter API key to load models...</option>';
                    }
                });
                break;
            }
            case 'updateConfiguration': {
                const keys = (msg.aiKeysSaved || {}) as Record<string, boolean>;
                Object.entries(keys).forEach(([provider, saved]) => {
                    renderAiKeyStatus(provider, saved);
                });
                break;
            }
            case 'aiModelSelectionApplied': {
                const provider = String(msg.provider);
                const input = get(`${provider}Panel`)?.querySelector<HTMLInputElement>('input[type="password"]');
                if (input) input.value = '';
                aiModelRequests[provider] = (aiModelRequests[provider] || 0) + 1;
                renderAiKeyStatus(provider, true);
                toast('AI model applied!', 'success');
                if (isYouTube && get('youtube-ai-panel')?.style.display !== 'none') send('loadImageModels');
                const modal = get('modelModal');
                if (modal) modal.style.display = 'none';
                break;
            }

            case 'aiModelsLoaded': {
                const provider = msg.provider as string;
                const models = (msg.models as string[]) || [];
                if (msg.requestId !== undefined && msg.requestId !== aiModelRequests[provider]) break;
                renderAiKeyStatus(provider, !!msg.hasSavedKey);
                if (provider) {
                    const select = get<HTMLSelectElement>(`${provider}Model`);

                    if (select) {
                        const wanted = select.value || String(msg.selected || '');
                        select.innerHTML = '';
                        showModels(select, models.map(model => ({ value: model, text: model })), wanted);
                        if (models.length > 0) {
                            select.disabled = false;
                        } else {
                            select.disabled = true;
                            const opt = document.createElement('option');
                            opt.value = '';
                            opt.disabled = true;
                            opt.selected = true;
                            const providerLabels: Record<string, string> = {
                                gemini: 'Google Gemini',
                                openai: 'OpenAI ChatGPT',
                                claude: 'Anthropic Claude',
                                xai: 'xAI Grok',
                                deepseek: 'DeepSeek',
                                openrouter: 'OpenRouter'
                            };
                            opt.textContent = msg.hadKey
                                ? `Could not load models. Check your ${providerLabels[provider] || provider} API key and connection`
                                : `Enter your ${providerLabels[provider] || provider} API key to load models`;
                            select.appendChild(opt);

                        }
                    }
                }
                break;
            }

            case 'userCtaLinksLoaded':
            case 'userCtaLinksUpdated': {
                savedUserCtaLinks = (msg.links as UserCtaLink[]) || [];
                const validIds = new Set(savedUserCtaLinks.map(link => link.id));
                for (const selectedId of selectedSavedCtaLinkIds) {
                    if (!validIds.has(selectedId)) {
                        selectedSavedCtaLinkIds.delete(selectedId);
                    }
                }
                renderSavedCtaLinks();
                updateCtaActiveCount();
                break;
            }

            case 'releaseContextExtracted': {
                if (msg.requestId !== releaseContextRequestId) break;
                releaseContextLoading = false;
                releaseContextAvailable = !!msg.context;
                resetDotShareAiModalBtn();
                if (msg.context) {
                    cachedReleaseContext = msg.context as ProjectReleaseContext;
                    updateAiContextBadges(cachedReleaseContext);
                }
                break;
            }

            case 'releaseContextExtractionFailed': {
                if (msg.requestId !== releaseContextRequestId) break;
                releaseContextLoading = false;
                cachedReleaseContext = null;
                releaseContextAvailable = false;
                const button = get<HTMLButtonElement>('btn-ai-modal-generate');
                if (button) { button.disabled = true; button.textContent = 'Release unavailable'; }
                break;
            }

            case 'releasePostGenerated': {
                resetDotShareAiModalBtn();

                const modal = get('dotshareAiModal');
                if (modal) modal.style.display = 'none';

                const result = msg.result as GeneratedPlatformContent;
                if (!result) break;
                showAiQualityWarnings(result.qualityWarnings);
                if (result.qualityWarnings?.length) toast(result.qualityWarnings.join(' '), 'warning', 12000);

                const isThreadsWorkspace = window.__PLATFORM_DATA__?.workspaceType === 'threads';
                const isBlogWorkspace = window.__PLATFORM_DATA__?.workspaceType === 'blogs' || result.platform === 'devto';

                if (isBlogWorkspace) {
                    const blogBody = get<HTMLTextAreaElement>('blog-body');
                    if (blogBody) {
                        let cleanBody = result.rawContent || '';
                        if (result.frontmatter?.title) {
                            cleanBody = cleanBody.replace(/^#\s+[^\r\n]+(?:\r?\n)+/, '').trim();
                        }
                        blogBody.value = cleanBody;
                        blogBody.dispatchEvent(new Event('input'));
                    }
                    if (result.frontmatter) {
                        const eTitle = get<HTMLInputElement>('blog-title');
                        if (eTitle && result.frontmatter.title) eTitle.value = result.frontmatter.title;
                        const eTags = get<HTMLInputElement>('blog-tags');
                        if (eTags && result.frontmatter.tags) {
                            eTags.value = Array.isArray(result.frontmatter.tags) ? result.frontmatter.tags.join(', ') : String(result.frontmatter.tags);
                        }
                        const eDesc = get<HTMLTextAreaElement>('blog-description');
                        if (eDesc && result.frontmatter.description) eDesc.value = result.frontmatter.description;
                        const eUrl = get<HTMLInputElement>('blog-canonical-url');
                        if (eUrl) eUrl.value = '';
                        if (result.frontmatter.published !== undefined) {
                            const v = result.frontmatter.published ? 'published' : 'draft';
                            [get<HTMLSelectElement>('blog-publish-status-devto'), get<HTMLSelectElement>('blog-publish-status')].forEach(s => { if (s) s.value = v; });
                        }
                    }
                    revealBlogPublisherUi();
                    updateBlogRenderedPreview();
                    updateBlogStats();
                    updateBlogPublishButtonsState();
                } else if (result.isThread && result.threadParts && result.threadParts.length > 0) {
                    populateThreadFromParts(result.threadParts, keptMedia(result.threadParts.length));
                } else if (isThreadsWorkspace) {
                    // Single post on threads workspace (e.g. single tweet on X) -> populate as single post in thread composer
                    populateThreadFromParts([result.rawContent], keptMedia(1));
                } else if (textarea) {
                    textarea.value = result.rawContent;
                    if (isYouTube) {
                        fillFromAi('youtube-title', result.frontmatter?.title);
                        fillFromAi('youtube-tags', result.frontmatter?.tags?.join(', '));
                    }
                    textarea.dispatchEvent(new Event('input'));
                    updateCharCounter();
                    updateShareBtn();
                }

                // Show tone bar
                const toneBar = get('ai-tone-bar');
                const toneLabel = get('ai-tone-label');
                if (toneBar && toneLabel) {
                    const toneNameMap: Record<string, string> = {
                        professional: 'Professional',
                        casual_build_in_public: 'Build in Public',
                        technical_deep_dive: 'Technical',
                        tldr_bulletin: 'TL;DR',
                        full_markdown_article: 'Full Article (Dev.to)'
                    };
                    toneLabel.textContent = `✨ ${toneNameMap[lastGeneratedTone || ''] || 'AI'}`;
                    toneBar.style.display = 'inline-flex';
                }

                if (isBlogWorkspace) {
                    toast(`✨ DotShare AI generated your Dev.to article with metadata (${result.charCount} chars)!`, 'success');
                } else {
                    toast(`✨ DotShare AI generated post (${result.charCount} chars)!`, 'success');
                }
                break;
            }

            case 'updatePost':
                showAiQualityWarnings();
                if (msg.post && textarea) { textarea.value = String(msg.post); updateCharCounter(); updateShareBtn(); }
                if (msg.post) {
                    const b = get<HTMLTextAreaElement>('blog-body');
                    if (b) {
                        b.value = String(msg.post);
                        updateBlogStats();
                        updateBlogRenderedPreview();
                    }
                }
                updateBlogPublishButtonsState();
                setBtnLoading('btn-dotshare-ai', false);
                setBtnLoading('btn-generate-ai', false);
                setBtnLoading('btn-share', false);
                if (btnGen) { btnGen.disabled = false; btnGen.textContent = '✨ DotShare AI'; }
                updateShareBtn();
                toast('Post updated!', 'success');
                break;

            case 'injectText':
                if (msg.text) {
                    const appendText = `\n${msg.text}\n`;
                    if (window.__PLATFORM_DATA__?.workspaceType === 'blogs') {
                        const b = get<HTMLTextAreaElement>('blog-body');
                        if (b) {
                            const insertIndex = b.selectionStart !== undefined ? b.selectionStart : b.value.length;
                            b.value = b.value.slice(0, insertIndex) + appendText + b.value.slice(insertIndex);
                            b.dispatchEvent(new Event('input'));
                        }
                    } else {
                        if (textarea) {
                            const insertIndex = textarea.selectionStart !== undefined ? textarea.selectionStart : textarea.value.length;
                            textarea.value = textarea.value.slice(0, insertIndex) + appendText + textarea.value.slice(insertIndex);
                            textarea.dispatchEvent(new Event('input'));
                        }
                    }
                    toast('Link injected!', 'success');
                }
                break;

            case 'revealBlogPublisher':
                revealBlogPublisherUi();
                break;

            case 'updateBlogFrontmatter': {
                interface BlogFrontmatter {
                    title?: string;
                    tags?: string[];
                    description?: string;
                    cover_image?: string;
                    canonical_url?: string;
                    series?: string;
                    published?: boolean;
                }
                const fm = msg.frontmatter as BlogFrontmatter;
                if (!fm) break;
                const eTitle = get<HTMLInputElement>('blog-title'); if (eTitle) eTitle.value = fm.title || '';
                const eTags = get<HTMLInputElement>('blog-tags'); if (eTags) eTags.value = fm.tags?.length ? fm.tags.join(', ') : '';
                const eDesc = get<HTMLTextAreaElement>('blog-description'); if (eDesc) eDesc.value = fm.description || '';
                const eCover = get<HTMLInputElement>('blog-cover-image'); if (eCover) eCover.value = fm.cover_image || '';
                const eUrl = get<HTMLInputElement>('blog-canonical-url'); if (eUrl) eUrl.value = fm.canonical_url || '';
                const eSeries = get<HTMLInputElement>('blog-series'); if (eSeries) eSeries.value = fm.series || '';
                if (fm.published !== undefined) {
                    const v = fm.published ? 'published' : 'draft';
                    [get<HTMLSelectElement>('blog-publish-status-devto'), get<HTMLSelectElement>('blog-publish-status')].forEach(s => { if (s) s.value = v; });
                }
                updateBlogRenderedPreview();
                toast('Frontmatter loaded!', 'success');
                break;
            }

            case 'articlePreviewLinkResult':
                if (msg.opened !== true) toast('VS Code did not open this link.', 'warning');
                break;

            case 'status':
                toast(String(msg.status || ''), (msg.type as 'success' | 'error' | 'warning' | 'info') || 'info');
                if (msg.type === 'error' || msg.unlock) {
                    setComposerLocked(false);
                    ['btn-share', 'btn-publish-blog', 'btn-publish-blog-devto', 'btn-read-md-file', 'btn-dotshare-ai', 'btn-generate-ai'].forEach(id => setBtnLoading(id, false));
                    const tBtn = get<HTMLButtonElement>('btn-share-thread');
                    if (tBtn) { tBtn.classList.remove('loading'); tBtn.disabled = false; tBtn.textContent = '🚀 Share Thread'; }
                    updateShareBtn();
                    updateThreadShareBtn();
                    resetBlogPublishUi();
                    resetDotShareAiModalBtn();

                    if (String(msg.status || '').includes('API Key is required')) {
                        openModelModal();
                    }
                } else {
                    // success / info / warning — only reset utility buttons
                    setBtnLoading('btn-read-md-file', false);
                    setBtnLoading('btn-dotshare-ai', false);
                    setBtnLoading('btn-generate-ai', false);
                }
                break;

            case 'shareComplete':
                resetAllComposers();
                activeDraftId = undefined;
                break;

            case 'blogShareComplete': {
                // Only reset publish buttons — preserve article content so user can see what they published
                resetBlogPublishUi();
                setComposerLocked(false);
                setBtnLoading('btn-read-md-file', false);
                const platform = String(msg.platform || '');
                const url = msg.url ? String(msg.url) : '';
                const platformLabel = platform === 'devto' ? 'Dev.to' : platform;
                const successMsg = url
                    ? `Successfully published to ${platformLabel}! 🎉 ${url}`
                    : `Successfully published to ${platformLabel}! 🎉`;
                toast(successMsg, 'success', 8000);
                break;
            }

            case 'fileUploaded': {
                const id = String(msg.uploadId || '');
                const file = pendingFiles.get(id);
                if (!file || !msg.mediaPath) break; // Removed while it was being added.
                pendingFiles.delete(id);
                const path = String(msg.mediaPath);
                if (file.placeholder === THUMBNAIL) {
                    setYouTubeThumbnail(path, file.name, file.preview);
                } else if (file.placeholder === COVER) {
                    const coverInput = get<HTMLInputElement>('blog-cover-image');
                    if (coverInput) { coverInput.value = path; coverInput.dispatchEvent(new Event('input')); }
                    const btn = get<HTMLButtonElement>('btn-upload-cover');
                    if (btn) btn.textContent = '📤 Upload';
                    toast('Cover image uploaded successfully!', 'success');
                } else if (file.placeholder) {
                    finishInArticle(file.placeholder, path);
                } else {
                    addAttachment(path, { name: file.name, size: Number(msg.fileSize || 0), preview: file.preview }, file.card);
                }
                break;
            }

            case 'uploadFailed':
                dropPending(String(msg.uploadId || ''));
                break;

            case 'videoInspected':
                if (msg.mediaPath !== inspectedVideo) break; // Another video was chosen meanwhile.
                videoFormat = msg as VideoFormat;
                renderVideoFormat();
                break;

            case 'youtubePlaylists':
                renderPlaylists(!!msg.allowed, (msg.playlists as Parameters<typeof renderPlaylists>[1]) || [], msg.error ? String(msg.error) : undefined);
                break;

            case 'imageModelsLoaded': {
                const select = get<HTMLSelectElement>('youtube-ai-model');
                if (!select) break;
                const models = (msg.models as Array<{ provider: string; model: string }>) || [];
                const previous = select.value || String(msg.selected || '');
                const companies: Record<string, string> = { gemini: 'Google', openai: 'OpenAI', openrouter: 'OpenRouter' };
                showModels(select, models.map(({ provider, model }) => ({ value: `${provider}/${model}`, text: `${model} (${companies[provider] || provider})` })), previous);
                if (!models.length) select.add(new Option('No image model available', ''));
                select.disabled = !models.length;
                if (!makingThumbnail) setMakingThumbnail(false, models.length ? '' : !msg.hasKey ? 'Add a Gemini, OpenAI or OpenRouter key to make thumbnails here. Other AI providers don\'t make images in DotShare yet.'
                    : ((msg.errors as string[]) || []).join(' ') || 'Your AI keys have no image model.');
                break;
            }

            case 'thumbnailGenerated':
                if (!makingThumbnail) break; // The composer was cleared meanwhile.
                void cropToThumbnail(String(msg.base64), String(msg.type), thumbnailVertical).then(file => { if (!makingThumbnail) return; setMakingThumbnail(false, typeof msg.cost === 'number' && msg.cost > 0 ? `This image cost about $${msg.cost < 0.01 ? msg.cost.toFixed(4) : msg.cost.toFixed(2)}.` : ''); attachYouTubeThumbnail(file); },
                    () => setMakingThumbnail(false, 'The generated image could not be opened. Try again.'));
                break;

            case 'thumbnailFailed':
                if (makingThumbnail) setMakingThumbnail(false, String(msg.error || 'The thumbnail could not be made.'));
                break;

            case 'videoSelected': {
                const path = String(msg.mediaPath || '');
                if (!path) break;
                const card = msg.threadIndex === undefined ? undefined
                    : document.querySelector<HTMLElement>(`.thread-post[data-thread-index="${Number(msg.threadIndex)}"]`);
                // A YouTube post has one video, so a new one takes its place.
                if (isYouTube) activeMediaPaths = [];
                if (card !== null) addAttachment(path, { name: String(msg.fileName || baseName(path)), size: Number(msg.fileSize || 0) }, card);
                break;
            }

            // Files already on this computer, such as a CodeSnap.
            case 'mediaAttached': {
                const files = (msg.mediaFiles as Array<{ mediaPath: string; fileName: string; fileSize?: number }> | undefined) ?? [];
                const isThread = window.__PLATFORM_DATA__?.workspaceType === 'threads';
                const card = !isThread ? undefined
                    : activeThreadCard?.isConnected ? activeThreadCard : document.querySelector<HTMLElement>('.thread-post');
                for (const file of files) {
                    // An article needs a link, so its image is uploaded first.
                    if (isArticle) send('uploadLocalImage', { mediaPath: file.mediaPath, uploadId: placeInArticle(file.fileName || 'CodeSnap') });
                    else if (card !== null) addAttachment(file.mediaPath, { name: file.fileName, size: file.fileSize ?? 0 }, card);
                }
                if (files.length && !isArticle) toast('📸 CodeSnap attached!', 'success');
                break;
            }

            case 'mediaRemoved':
                activeMediaPaths = [];
                renderAttachments();
                break;

            case 'draftSaved':
                // Saving again updates this draft instead of adding another.
                activeDraftId = String(msg.draftId || '') || undefined;
                break;

            case 'draftsLoaded': {
                const loadingEl = get('drafts-loading');
                if (loadingEl) loadingEl.style.display = 'none';
                renderDrafts((msg.drafts as DraftItem[]) ?? [], 'drafts-list', 'drafts-empty');
                break;
            }

            case 'remoteDraftsLoaded': {
                const remoteList = get('remote-drafts-list');
                if (remoteList) remoteList.style.display = 'flex';
                const remoteDrafts = (msg.drafts as DraftItem[]) ?? [];
                renderDrafts(remoteDrafts, 'remote-drafts-list');
                toast(`Fetched ${remoteDrafts.length} remote drafts`, 'success');
                break;
            }

            case 'draftLoaded': {
                const d = msg.draft as DraftItem | undefined;
                if (d) {
                    if (aiSelect) aiSelect.value = isAiDisclosure(d.data.aiDisclosure) ? d.data.aiDisclosure : '';
                    if (isYouTube) fillYouTubeFields(d.data.youtube);
                    if (window.__PLATFORM_DATA__?.platform === 'gist') {
                        const gistFileNameInput = get<HTMLInputElement>('gistFileName');
                        const gistDescriptionInput = get<HTMLInputElement>('gistDescription');
                        const gistCodeInput = get<HTMLTextAreaElement>('gistCode');
                        
                        const gistData = d.data as { bodyMarkdown?: string; description?: string; visibility?: string };
                        
                        if (gistFileNameInput && d.title) gistFileNameInput.value = d.title;
                        if (gistCodeInput) gistCodeInput.value = gistData.bodyMarkdown ?? '';
                        if (gistDescriptionInput) gistDescriptionInput.value = gistData.description ?? '';
                        
                        if (gistData.visibility) {
                            const rb = document.querySelector(`input[name="gistVisibility"][value="${gistData.visibility}"]`) as HTMLInputElement;
                            if (rb) rb.checked = true;
                        }
                        toast('Gist Draft loaded', 'info');
                        
                        // Switch to compose view
                        const composeBtn = document.querySelector('.inner-sidebar .tab-btn[data-target="view-compose"]') as HTMLButtonElement;
                        if (composeBtn) composeBtn.click();
                        
                    } else if (d.type === 'article') {
                        const body = get<HTMLTextAreaElement>('blog-body');
                        const title = get<HTMLInputElement>('blog-title');
                        const tags = get<HTMLInputElement>('blog-tags');
                        const desc = get<HTMLTextAreaElement>('blog-description');
                        const cover = get<HTMLInputElement>('blog-cover-image');
                        const canUrl = get<HTMLInputElement>('blog-canonical-url');
                        
                        if (body) body.value = d.data.bodyMarkdown ?? d.data.text ?? '';
                        if (title && d.title) title.value = d.title;
                        const articleData = d.data as { tags?: string[]; description?: string; coverImage?: string; canonicalUrl?: string };
                        if (tags && articleData.tags) tags.value = (articleData.tags).join(', ');
                        if (desc && articleData.description) desc.value = articleData.description;
                        if (cover && articleData.coverImage) cover.value = articleData.coverImage;
                        if (canUrl && articleData.canonicalUrl) canUrl.value = articleData.canonicalUrl;
                        
                        revealBlogPublisherUi();
                        updateBlogPublishButtonsState();
                        toast('Draft loaded into article composer', 'info');
                        
                        const composeBtn = document.querySelector('.inner-sidebar .tab-btn[data-target="view-compose"]') as HTMLButtonElement;
                        if (composeBtn) composeBtn.click();
                    } else {
                        const text = d.data.text ?? '';
                        if (window.__PLATFORM_DATA__?.workspaceType === 'threads') {
                            // Older drafts hold only the joined text.
                            const posts = d.data.posts ?? text.split(THREAD_SEPARATOR).map((part, i) => ({ text: part, media: i ? [] : d.data.media }));
                            populateThreadFromParts(posts.map(post => post.text), posts.map(post => post.media ?? []));
                        } else {
                            if (textarea) textarea.value = text;
                            pendingFiles.clear();
                            activeMediaPaths = [...(d.data.media ?? [])];
                            updateCharCounter();
                            renderAttachments();
                        }
                        document.querySelector<HTMLButtonElement>('.inner-sidebar .tab-btn[data-target="view-compose"]')?.click();
                        refreshAiDisclosure();
                        toast('Draft loaded', 'info');
                    }
                }
                break;
            }

            case 'updateScheduledPosts': {
                console.log('[DotShare] Received scheduled posts:', msg.scheduledPosts);
                renderScheduledPosts((msg.scheduledPosts as ScheduledPost[]) ?? []);
                break;
            }

            case 'SET_PROFILE':
                console.log('[DotShare] Profile loaded:', msg.data);
                // Profile data can be used for other UI enhancements if needed
                break;

            case 'SET_CONNECTIONS': {
                // Platforms the user has connected via OAuth in the dashboard.
                // Any platform NOT in this list gets the schedule button disabled
                // with a hint to connect from the dashboard.
                const connected = (msg.platforms as string[]) ?? [];
                applyConnectionState(connected);
                break;
            }
        }
    } catch (e) {
        console.error('[DotShare] Message handler error:', e);
    }
});

// ── Render Drafts ────────────────────────────────────────────
interface DraftItem {
    id: string;
    type: 'social' | 'article';
    title?: string;
    timestamp: string;
    platforms: string[];
    isRemote?: boolean;
    remoteId?: string;
    data: { bodyMarkdown?: string; text?: string; status?: string; media?: string[]; posts?: Array<{ text: string; media?: string[] }>; aiDisclosure?: string; youtube?: Partial<YouTubeForm> };
}

const THREAD_SEPARATOR = '\n\n---\n\n';

// Track which draft is currently loaded so re-saving updates instead of duplicating
let activeDraftId: string | undefined;

function escapeHtml(unsafe: string): string {
    if (!unsafe) return '';
    return unsafe
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

function renderDrafts(drafts: DraftItem[], containerId: string, emptyId?: string): void {
    const list = get(containerId);
    if (!list) return;

    // Filter drafts for current platform
    const platformDef = window.__PLATFORM_DATA__;
    const currentPlatform = platformDef ? platformDef.platform : '';
    
    // Only show drafts that include the current platform, or have no platforms (generic local draft)
    const filteredDrafts = drafts.filter(d => 
        !d.platforms || d.platforms.length === 0 || d.platforms.includes(currentPlatform)
    );

    if (!filteredDrafts || filteredDrafts.length === 0) {
        list.style.display = 'none';
        if (emptyId) {
            const empty = get(emptyId);
            if (empty) empty.style.display = 'block';
        }
        return;
    }

    if (emptyId) {
        const empty = get(emptyId);
        if (empty) empty.style.display = 'none';
    }

    list.style.display = 'flex';
    list.innerHTML = filteredDrafts.map(d => {
        const date = new Date(d.timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
        const title = escapeHtml(d.title || (d.data?.text ?? d.data?.bodyMarkdown ?? 'Untitled').substring(0, 50));
        const platforms = d.platforms?.join(', ') || 'local';
        const typeClass = d.type === 'article' ? 'article' : '';
        const isActive = d.id === activeDraftId;
        const badge = `<span class="draft-badge ${typeClass}">${escapeHtml(d.type)}</span>${d.isRemote ? '<span class="draft-badge remote">remote</span>' : ''}${isActive ? '<span class="draft-badge" style="background:var(--accent-primary,#6c63ff);color:#fff">active</span>' : ''}`;

        return `
            <div class="draft-card${isActive ? ' draft-card--active' : ''}" data-draft-id="${escapeHtml(d.id)}" data-type="${escapeHtml(d.type)}" data-remote="${!!d.isRemote}" data-remote-id="${escapeHtml(d.remoteId ?? '')}">
                <div class="draft-card-title">${title}</div>
                <div class="draft-card-meta">${badge} ${escapeHtml(platforms)} · ${date}</div>
                <div class="draft-card-actions">
                    <button class="btn btn-secondary btn-sm" data-action="edit-draft" data-id="${escapeHtml(d.id)}">✏️ Load</button>
                    ${!d.isRemote ? `<button class="btn btn-ghost btn-sm" data-action="delete-draft" data-id="${escapeHtml(d.id)}">🗑 Delete</button>` : ''}
                </div>
            </div>
        `;
    }).join('');

    // Wire actions
    list.querySelectorAll<HTMLElement>('[data-action]').forEach(btn => {
        btn.addEventListener('click', () => {
            const action = btn.getAttribute('data-action');
            const id = btn.getAttribute('data-id') ?? '';
            
            if (action === 'edit-draft') {
                activeDraftId = id;
                send('loadLocalDraft', { draftId: id });
            } else if (action === 'delete-draft') {
                if (activeDraftId === id) activeDraftId = undefined;
                send('deleteLocalDraft', { draftId: id });
                // Optimistically remove from UI
                const card = btn.closest<HTMLElement>('[data-draft-id]');
                if (card) card.remove();
            }
        });
    });
}

// ── Render Scheduled Posts ────────────────────────────────────
interface ScheduledPost {
    id: string;
    scheduled_at: string;
    text_preview: string;
    platforms: string[];
    status: string;
    tier: 'free' | 'pro' | 'max';
}

function getTierInterval(tier: string): number {
    switch (tier.toLowerCase()) {
        case 'free': return 60;
        case 'pro': return 5;
        case 'max': return 0;
        default: return 60;
    }
}

function calculateApproxTime(scheduledAt: string, tier: string): Date {
    const date = new Date(scheduledAt);
    const interval = getTierInterval(tier);
    if (interval === 0) return date;

    const ms = date.getTime();
    const intervalMs = interval * 60 * 1000;
    
    // The scheduler runs hourly (Free) or every 5 minutes (Pro).
    // So if scheduled for 10:05, it will run at the next interval point.
    return new Date(Math.ceil(ms / intervalMs) * intervalMs);
}

function renderScheduledPosts(posts: ScheduledPost[]): void {
    console.log('[DotShare] Rendering scheduled posts, count:', posts.length);
    const container = get('scheduled-posts-container');
    if (!container) {
        console.error('[DotShare] scheduled-posts-container not found!');
        return;
    }

    if (!posts || posts.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">📅</div>
                <div style="font-weight:600;margin-bottom:8px;">No scheduled posts</div>
                <p style="font-size:12px;color:var(--vscode-descriptionForeground);">Schedule a post to see it here.</p>
            </div>`;
        return;
    }

    container.innerHTML = posts.map(p => {
        const intendedDate = new Date(p.scheduled_at);
        const approxDate = calculateApproxTime(p.scheduled_at, p.tier);
        
        const dateStr = intendedDate.toLocaleString(undefined, { 
            month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' 
        });
        const approxStr = approxDate.toLocaleTimeString(undefined, {
            hour: '2-digit', minute: '2-digit'
        });

        const text = escapeHtml(p.text_preview);
        const platforms = escapeHtml(p.platforms.join(', '));
        const isMax = p.tier.toLowerCase() === 'max';
        const safeScheduledAt = escapeHtml(p.scheduled_at);
        const safeStatus = escapeHtml(p.status);
        const safeTier = escapeHtml(p.tier);
        const safeId = escapeHtml(p.id);
        
        return `
            <div class="draft-card scheduled-card" style="margin-bottom: 12px; position: relative;" 
                 data-time="${safeScheduledAt}" data-approx="${approxDate.toISOString()}">
                <div class="draft-card-title">${text}</div>
                <div class="draft-card-meta">
                    <span class="draft-badge" style="background:var(--vscode-charts-orange)">${safeStatus}</span>
                    <span class="draft-badge" style="background:var(--vscode-badge-background); color:var(--vscode-badge-foreground)">${safeTier}</span>
                    ${platforms}
                </div>
                <div style="font-size: 11px; margin-top: 8px; color: var(--vscode-descriptionForeground); display: flex; flex-direction: column; gap: 2px;">
                    <div>📅 Intended: ${dateStr}</div>
                    <div style="font-weight: 600; color: var(--vscode-foreground);">
                        🚀 Approx. Execution: ${isMax ? 'Exact Time' : approxStr}
                    </div>
                    <div class="countdown-timer" style="margin-top: 4px; font-weight: bold; color: var(--vscode-charts-blue);">
                        Calculating...
                    </div>
                </div>
                <div class="draft-card-actions" style="margin-top: 12px;">
                    <button class="btn btn-ghost btn-sm" data-action="cancel-scheduled" data-id="${safeId}">🗑 Cancel</button>
                </div>
            </div>
        `;
    }).join('');

    // Wire cancel buttons
    container.querySelectorAll<HTMLButtonElement>('[data-action="cancel-scheduled"]').forEach(btn => {
        btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-id');
            if (id) send('cancelScheduledPost', { scheduledPostId: id });
        });
    });

    // Initial update
    updateScheduledCountdowns();
}

let lastAutoRefresh = 0;

function updateScheduledCountdowns() {
    const cards = document.querySelectorAll<HTMLElement>('.scheduled-card');
    let needsRefresh = false;

    cards.forEach(card => {
        const approxStr = card.getAttribute('data-approx');
        if (!approxStr) return;

        const target = new Date(approxStr);
        const diff = target.getTime() - Date.now();
        const countdownEl = card.querySelector<HTMLElement>('.countdown-timer');
        if (!countdownEl) return;

        if (diff <= 0) {
            countdownEl.textContent = '⏱️ Processing by Server...';
            countdownEl.style.color = 'var(--vscode-charts-green)';
            needsRefresh = true;
        } else {
            const hours = Math.floor(diff / 3600000);
            const mins = Math.floor((diff % 3600000) / 60000);
            const secs = Math.floor((diff % 60000) / 1000);
            
            let timeStr = '';
            if (hours > 0) timeStr += `${hours}h `;
            timeStr += `${mins}m ${secs}s`;
            
            countdownEl.textContent = `⏳ Execution in: ${timeStr}`;
        }
    });

    // Auto-refresh the list every 15 seconds if there is a post currently processing
    if (needsRefresh && (Date.now() - lastAutoRefresh > 15000)) {
        lastAutoRefresh = Date.now();
        send('loadScheduledPosts');
    }
}

// Start the countdown loop
setInterval(updateScheduledCountdowns, 1000);


// ── Init ──────────────────────────────────────────────────────────────────────
try {
    send('loadConfiguration');
    
    // Sidebar Tab Navigation
    document.querySelectorAll<HTMLButtonElement>('.inner-sidebar .tab-btn[data-target]').forEach(btn => {
        btn.addEventListener('click', () => {
            const targetId = btn.getAttribute('data-target');
            if (!targetId) return;

            // Update buttons
            document.querySelectorAll('.inner-sidebar .tab-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            // Update views
            document.querySelectorAll('.tab-view').forEach(view => {
                (view as HTMLElement).style.display = 'none';
                view.classList.remove('active-view');
            });

            const targetView = get(targetId);
            if (targetView) {
                targetView.style.display = 'block';
                targetView.classList.add('active-view');
            }

            // Optional: Auto-refresh data when switching tabs
            if (targetId === 'view-drafts') {
                send('listLocalDrafts');
            } else if (targetId === 'view-scheduled') {
                send('loadScheduledPosts');
            }
        });
    });

    // Wire refresh schedule button
    get('btn-refresh-schedule')?.addEventListener('click', () => {
        send('loadScheduledPosts');
        toast('Refreshing scheduled posts...', 'info');
    });

    document.querySelector('.nav-bottom .tab-btn')?.addEventListener('click', () => send('openSettings'));
    
    // Wire Fetch Remote Drafts button
    const fetchRemoteBtn = get<HTMLButtonElement>('btn-fetch-remote-drafts');
    if (fetchRemoteBtn) {
        fetchRemoteBtn.addEventListener('click', () => {
            if (window.__PLATFORM_DATA__?.platform === 'devto') send('fetchDevToDrafts');
            // Support for other platforms later
            fetchRemoteBtn.classList.add('loading');
            fetchRemoteBtn.disabled = true;
            setTimeout(() => {
                fetchRemoteBtn.classList.remove('loading');
                fetchRemoteBtn.disabled = false;
            }, 3000);
        });
    }

    // Show remote container only for DevTo currently
    if (window.__PLATFORM_DATA__?.platform === 'devto') {
        const remoteContainer = get('remote-drafts-container');
        if (remoteContainer) remoteContainer.style.display = 'block';
    }

    // Hide loading, show empty initially
    const loadingEl = get('drafts-loading');
    if (loadingEl) loadingEl.style.display = 'none';
    const emptyEl = get('drafts-empty');
    if (emptyEl) emptyEl.style.display = 'block';

    // Wire up Save Draft buttons
    document.querySelectorAll('.btn-save-draft').forEach(btn => {
        btn.addEventListener('click', () => {
            const platformTarget = window.__PLATFORM_DATA__?.platform;
            if (!platformTarget) return;

            // Gather data based on workspace
            let text: string;
            let type: 'social' | 'article' = 'social';
            
            if (window.__PLATFORM_DATA__?.workspaceType === 'blogs') {
                text = get<HTMLTextAreaElement>('blog-body')?.value || '';
                type = 'article';
            } else if (window.__PLATFORM_DATA__?.workspaceType === 'threads') {
                // Combine thread parts
                text = threadPosts.map(p => p.text).join(THREAD_SEPARATOR);
            } else {
                text = get<HTMLTextAreaElement>('post-text')?.value || '';
            }

            const youtube = youTubeFields();
            if (!text.trim() && !youtube?.title) {
                toast('Cannot save an empty draft', 'warning');
                return;
            }
            if (pendingFiles.size) { toast('A file is still being added. Save when it is done.', 'warning'); return; }

            btn.classList.add('loading');
            (btn as HTMLButtonElement).disabled = true;

            let titleMatch = (youtube?.title || text).substring(0, 50).replace(/\n/g, ' ');
            if (titleMatch.length === 50) titleMatch += '...';

            const draftData: {
                text: string;
                bodyMarkdown?: string;
                media?: string[];
                posts?: Array<{ text: string; media: string[] }>;
                tags?: string[];
                description?: string;
                coverImage?: string;
                canonicalUrl?: string;
                status?: string;
                series?: string;
                aiDisclosure?: string;
                youtube?: YouTubeForm;
            } = {
                text,
                aiDisclosure: aiDisclosure(),
                youtube,
                bodyMarkdown: type === 'article' ? text : undefined
            };

            if (window.__PLATFORM_DATA__?.workspaceType === 'threads') {
                draftData.posts = threadPosts.map(post => ({ text: post.text, media: [...post.mediaFilePaths] }));
            } else if (type === 'social') {
                draftData.media = [...activeMediaPaths];
            }

            if (type === 'article') {
                const rawTags = get<HTMLInputElement>('blog-tags')?.value;
                draftData.tags = rawTags ? rawTags.split(',').map(t => t.trim()).filter(Boolean) : undefined;
                draftData.description = get<HTMLTextAreaElement>('blog-description')?.value;
                draftData.coverImage = get<HTMLInputElement>('blog-cover-image')?.value;
                draftData.canonicalUrl = get<HTMLInputElement>('blog-canonical-url')?.value;
                const statusSelect = get<HTMLSelectElement>(`blog-publish-status-${platformTarget}`) || get<HTMLSelectElement>('blog-publish-status');
                draftData.status = statusSelect?.value || 'draft';
                draftData.series = get<HTMLInputElement>('blog-series')?.value;
            }

            send('saveLocalDraft', {
                draftId: activeDraftId,
                draft: {
                    type,
                    title: type === 'article' ? (get<HTMLInputElement>('blog-title')?.value || titleMatch) : titleMatch,
                    platforms: [platformTarget],
                    data: draftData
                }
            });

            toast(activeDraftId ? 'Draft updated!' : 'Draft saved!', 'success');
            setTimeout(() => {
                btn.classList.remove('loading');
                (btn as HTMLButtonElement).disabled = false;
                send('listLocalDrafts');
            }, 800);
        });
    });

    // Fetch initial drafts
    send('listLocalDrafts');

    // Fetch which platforms the user has connected via OAuth.
    // The response triggers SET_CONNECTIONS → applyConnectionState().
    send('loadOAuthConnections');

    // Fetch saved user CTA links
    send('loadUserCtaLinks');

    updateShareBtn();
    console.log('[DotShare platform-post] Initialized');
} catch (e) {
    console.error('[DotShare platform-post] Init error:', e);
    toast('Failed to initialize', 'error');
}

// ── OAuth Connection State ────────────────────────────────────────────────────
//
// Called whenever the backend sends SET_CONNECTIONS.
// Disables the "☁️ Schedule" button for platforms not yet connected via OAuth,
// and adds a tooltip so the user knows what to do.

function applyConnectionState(connectedPlatforms: string[]): void {
    globalConnectedPlatforms = connectedPlatforms;
    updateShareBtn();
    updateBlogPublishButtonsState();
    updateThreadShareBtn();
}
