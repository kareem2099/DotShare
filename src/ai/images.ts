import { GoogleGenAI } from '@google/genai';
import OpenAI from 'openai';

/** Makes YouTube thumbnails with the user's own AI key. */
export const IMAGE_PROVIDERS = ['gemini', 'openai'] as const;
export type ImageProvider = typeof IMAGE_PROVIDERS[number];
export const isImageProvider = (value: unknown): value is ImageProvider => IMAGE_PROVIDERS.includes(value as ImageProvider);
export interface GeneratedImage { base64: string; type: string }

const TIMEOUT = 180_000;

/** Image models this key can use, newest first. */
export async function getImageModels(provider: ImageProvider, apiKey: string): Promise<string[]> {
    let names: string[];
    if (provider === 'gemini') {
        const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': apiKey }, signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(response.status === 400 || response.status === 403 ? 'Google didn\'t accept the Gemini API key.' : `Google returned an error (${response.status}).`);
        const data = await response.json() as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
        names = (data.models || []).filter(model => model.supportedGenerationMethods?.includes('generateContent')).map(model => model.name.replace('models/', ''))
            .filter(name => /^gemini-.*(image|nano-banana)/.test(name));
    } else {
        try {
            const models = await new OpenAI({ apiKey, timeout: 30_000, maxRetries: 1 }).models.list();
            names = models.data.map(model => model.id).filter(id => id.startsWith('gpt-image-') && !/\d{4}-\d{2}-\d{2}$/.test(id));
        } catch (error) { throw new Error(explain(error, provider)); }
    }
    return names.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
}

/** `vertical`: 9:16, for a Short. */
export interface ThumbnailIdea { vertical?: boolean; title: string; description?: string; idea?: string; text?: string }

export function thumbnailPrompt({ title, description, idea, text, vertical }: ThumbnailIdea): string {
    return [
        vertical ? 'Design a thumbnail for a YouTube Short, vertical 9:16.' : 'Design a YouTube video thumbnail, landscape 16:9.',
        title && `The video's title: ${title}`,
        description && `What the video is about: ${description.slice(0, 1000)}`,
        idea && `What the thumbnail should show: ${idea}`,
        text ? `Write exactly this text on it, large, bold and spelled exactly as given: "${text}". No other text.` : 'Put no text on it.',
        'One clear subject, strong contrast, and readable at a very small size. Keep important parts away from the edges' + (vertical ? '.' : ' and the bottom right corner, where YouTube shows the length.'),
        'No YouTube interface, no watermarks, and no logos or real people unless they are asked for above.',
    ].filter(Boolean).join('\n');
}

/** One image. Never retried automatically, because each one costs the user money. */
export async function generateThumbnail(provider: ImageProvider, apiKey: string, model: string, idea: ThumbnailIdea): Promise<GeneratedImage> {
    const prompt = thumbnailPrompt(idea);
    try {
        if (provider === 'gemini') {
            const response = await new GoogleGenAI({ apiKey, httpOptions: { timeout: TIMEOUT } }).models.generateContent({
                model, contents: prompt, config: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: idea.vertical ? '9:16' : '16:9' } },
            });
            const image = response.candidates?.[0]?.content?.parts?.find(part => !part.thought && part.inlineData?.data)?.inlineData;
            if (!image?.data) throw new Error('The model returned no image. It may have declined the request; try describing it differently.');
            return { base64: image.data, type: image.mimeType || 'image/png' };
        }
        // The first generation has no 16:9 size; the composer crops the image.
        const short = /^gpt-image-1(\D|$)/.test(model) ? 1024 : 864;
        const response = await new OpenAI({ apiKey, timeout: TIMEOUT, maxRetries: 0 }).images.generate({
            model, prompt, size: idea.vertical ? `${short}x1536` : `1536x${short}`, quality: 'medium', output_format: 'jpeg',
        });
        const data = response.data?.[0]?.b64_json;
        if (!data) throw new Error('The model returned no image. Try describing it differently.');
        return { base64: data, type: 'image/jpeg' };
    } catch (error) { throw new Error(explain(error, provider)); }
}

function explain(error: unknown, provider: ImageProvider): string {
    const { status, code } = (error || {}) as { status?: number; code?: string | null };
    const message = error instanceof Error ? error.message : String(error);
    if (provider === 'gemini') {
        if (status === 429) return 'Google refused the image: the limit of this Gemini key is used up. The free tier doesn\'t include images, so the key\'s project needs billing turned on in Google AI Studio.';
        if (status === 401 || status === 403 || /API key not valid/i.test(message)) return 'Google didn\'t accept the Gemini API key.';
    } else {
        if (status === 401) return 'OpenAI didn\'t accept the API key.';
        if (code === 'insufficient_quota' || code === 'billing_hard_limit_reached') return 'Your OpenAI account has no credit left for this image.';
        if (status === 403 && /verif/i.test(message)) return 'OpenAI asks you to verify your organization before using this image model: https://platform.openai.com/settings/organization/general';
        if (code === 'moderation_blocked') return 'OpenAI declined this image. Try describing it differently.';
    }
    if (/timed? ?out|aborted/i.test(message)) return 'The image took too long. Try again.';
    return message;
}
