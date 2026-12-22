import { getPlatformHost, PublicationObserver, PublicationReceipt } from './runtime';
import { POST_TIMEOUT_MS, uploadTimeout, failure, markNotSent } from './delivery';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import FormData from 'form-data';
import { PostData } from '../types';
import { Logger } from '../utils/Logger';
import { videoDimensions } from './media';

// Check if we're running in VS Code environment


export async function shareToTelegram(post: PostData, botToken?: string, chatId?: string, callbacks?: {
    onSuccess?: (message: string) => void;
    onError?: (message: string) => void;
    onOpenLink?: (url: string) => void;
}, scheduleDate?: Date, onPublished?: PublicationObserver): Promise<PublicationReceipt | undefined> {
    const vscode = getPlatformHost();
    let firstReceipt: PublicationReceipt | undefined;

    if (!botToken || !chatId) {
        const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(vscode?.workspace.workspaceFolders?.[0]?.uri.fsPath || '')}`;

        if (!vscode && callbacks?.onOpenLink) {
            callbacks.onOpenLink(shareUrl);
        } else if (vscode) {
            vscode.env.openExternal(vscode.Uri.parse(shareUrl));
            vscode.window.showInformationMessage('Opened Telegram share. Copy the generated post: ' + post.text);
        }

        if (callbacks?.onSuccess) {
            callbacks.onSuccess('Telegram share link prepared. Copy the generated post: ' + post.text);
        }
        return;
    }

    try {
        if (scheduleDate) throw markNotSent(new Error('Use DotSuite cloud scheduling; Telegram bots cannot schedule messages directly.'));
        Logger.info('[DotShare] Starting Telegram share...');
        Logger.info(`[DotShare] Chat ID: ${chatId}`);
        Logger.info(`[DotShare] Post text: ${post.text.substring(0, 50)}...`);

        // Handle media if present
        if (post.media && post.media.length > 0) {
            Logger.info(`[DotShare] Media files: ${post.media.length}`);

            firstReceipt = await sendMedia(botToken, chatId, post.text, post.media);
            onPublished?.(firstReceipt);
        } else {
            // Text-only post
            firstReceipt = await sendTextMessage(botToken, chatId, post.text);
            onPublished?.(firstReceipt);
        }

        const successMessage = 'Posted to Telegram successfully! 🦅🔥';
        Logger.info('[DotShare] Success: Post completed');
        if (callbacks?.onSuccess) {
            callbacks.onSuccess(successMessage);
        } else if (vscode) {
            vscode.window.showInformationMessage(successMessage);
        }
        return firstReceipt;
    } catch (error: unknown) {
        let errorDetail = 'Unknown error';

        if (axios.isAxiosError(error)) {
            // Safe access to axios error properties
            const telegramError = error.response?.data as { description?: string };
            errorDetail = telegramError?.description || error.message;
        } else if (error instanceof Error) {
            errorDetail = error.message;
        }

        const errorMessage = `Failed to post to Telegram: ${errorDetail}`;
        Logger.error('[DotShare] Error:', errorDetail);

        if (callbacks?.onError) {
            callbacks.onError(errorMessage);
        } else if (vscode) {
            vscode.window.showErrorMessage(errorMessage);
        }
        throw failure(errorMessage, error);
    }
}

/** Sends one file, or 2–10 as a single album, with the text as the caption: everything is posted, or nothing is. */
async function sendMedia(botToken: string, chatId: string, text: string, files: string[]): Promise<PublicationReceipt> {
    const form = new FormData();
    form.append('chat_id', chatId);
    let bytes = 0;
    const items = files.map((file, index) => {
        if (!fs.existsSync(file)) throw markNotSent(new Error(`Telegram media file not found: ${path.basename(file)}`));
        const content = fs.readFileSync(file);
        bytes += content.length;
        const extension = path.extname(file).toLowerCase();
        const type = ['.mp4', '.mov'].includes(extension) ? 'video' : extension === '.gif' ? 'animation' : 'photo';
        const field = files.length > 1 ? `file${index}` : type;
        form.append(field, content, path.basename(file));
        const options = {
            // Without its size, some Telegram apps show a video as a square until it is played.
            ...(type === 'video' && { supports_streaming: true, ...videoDimensions(file) }),
            ...(index === 0 && text && { caption: text }),
        };
        return { type, field, options };
    });
    let method = 'sendMediaGroup';
    if (items.length > 1) form.append('media', JSON.stringify(items.map(({ type, field, options }) => ({ type, media: `attach://${field}`, ...options }))));
    else {
        const { type, options } = items[0];
        method = `send${type[0].toUpperCase()}${type.slice(1)}`;
        for (const [name, value] of Object.entries(options)) form.append(name, String(value));
    }
    Logger.info(`[DotShare] ${method}: ${files.length} file(s)`);
    const response = await axios.post(`https://api.telegram.org/bot${botToken}/${method}`, form, { headers: form.getHeaders(), timeout: uploadTimeout(bytes) });
    // Telegram answers ok:false without sending the message.
    if (!response.data.ok) throw markNotSent(new Error(`Telegram API error: ${response.data.description}`));
    const result = response.data.result;
    return telegramReceipt(chatId, (Array.isArray(result) ? result[0] : result)?.message_id);
}

// Helper function to send text messages
async function sendTextMessage(botToken: string, chatId: string, text: string): Promise<PublicationReceipt> {
    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;

    Logger.info('[DotShare] Sending text message');

    const payload = { chat_id: chatId, text };

    const response = await axios.post(url, payload, { timeout: POST_TIMEOUT_MS });

    if (!response.data.ok) {
        throw markNotSent(new Error(`Telegram API error: ${response.data.description}`));
    }

    Logger.info(`[DotShare] Text sent successfully: ${response.data.result.message_id}`);
    return telegramReceipt(chatId, response.data.result?.message_id);
}

function telegramReceipt(chatId: string, messageId: unknown): PublicationReceipt {
    if (typeof messageId !== 'number' && typeof messageId !== 'string') throw new Error('Telegram returned no message ID; check the chat before retrying.');
    const id = String(messageId);
    const url = chatId.startsWith('@') ? `https://t.me/${chatId.slice(1)}/${id}`
        : chatId.startsWith('-100') ? `https://t.me/c/${chatId.slice(4)}/${id}` : undefined;
    return { id, ...(url && { url }) };
}
