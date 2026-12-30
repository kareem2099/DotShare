import * as vscode from 'vscode';
import { PostData, GenerateContentOptions } from '../types';
import { HashtagService } from '../services/HashtagService';
import { buildProjectContext } from '../utils/contextBuilder';
import { Logger } from '../utils/Logger';
import { AI_TIMEOUT_MS, GenerationError, requireGeneratedText } from './GenerationError';
import { checkOpenRouterKey, openRouter } from './openrouter-api';

interface Completion { choices?: { finish_reason?: string; message?: { content?: string | null }; error?: { message?: string } }[] }

async function complete(apiKey: string, model: string, prompt: string, maxTokens: number): Promise<string> {
    const data = await openRouter<Completion>('chat/completions', apiKey, AI_TIMEOUT_MS, { model, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens });
    const choice = data.choices?.[0];
    if (choice?.error) throw new GenerationError(`OpenRouter: ${choice.error.message || 'the model stopped with an error.'}`);
    if (choice?.finish_reason === 'length') throw new GenerationError('OpenRouter stopped before the text was complete.', true);
    if (choice?.finish_reason && choice.finish_reason !== 'stop') throw new GenerationError('OpenRouter did not complete the text.');
    return requireGeneratedText(choice?.message?.content);
}

export async function generatePost(apiKey: string, model: string): Promise<PostData | null> {
    if (!model) throw new Error('OpenRouter model is required.');
    const context = await buildProjectContext();
    if (!context) return null;
    try {
        // Many of these models think first, and that counts towards the limit.
        let text = await complete(apiKey, model, context.contextPrompt, 2000);
        context.hashtagContext.postContent = text;
        const platform = vscode.workspace.getConfiguration('dotshare').get<string>('defaultPlatform', 'twitter');
        if (HashtagService.supportsHashtags(platform)) {
            const hashtags = await HashtagService.generateHashtags(context.hashtagContext, platform, 5);
            text = `${text}\n\n${HashtagService.formatHashtags(hashtags)}`.trim();
        }
        return { text, media: undefined };
    } catch (error: unknown) {
        vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
        throw error;
    }
}

export async function generateCustomContent(apiKey: string, prompt: string, options?: GenerateContentOptions): Promise<string> {
    if (!options?.model) throw new Error('OpenRouter model is required.');
    try { return await complete(apiKey, options.model, prompt, options.maxTokens || 2000); }
    catch (error: unknown) {
        Logger.error('OpenRouter generateCustomContent error', error instanceof Error ? error.message : String(error));
        throw error;
    }
}

const ROUTERS = ['openrouter/auto', 'openrouter/free'];

/** The two general routers first, then every text model by name. */
export async function getAvailableModels(apiKey: string): Promise<string[]> {
    if (!apiKey) return [];
    try {
        const [data] = await Promise.all([
            openRouter<{ data?: { id: string; architecture?: { output_modalities?: string[] } }[] }>('models', apiKey, 30_000),
            checkOpenRouterKey(apiKey),
        ]);
        const names = (data.data || []).filter(model => model.architecture?.output_modalities?.includes('text')).map(model => model.id);
        // "~" names are aliases of models already listed. Other variants, such as ":batch", are not for a single quick answer.
        return [...ROUTERS.filter(name => names.includes(name)), ...names.filter(name => !/^(~|openrouter\/)|:(?!free$)/.test(name)).sort()];
    } catch (error: unknown) {
        Logger.error('OpenRouter fetch models error', error instanceof Error ? error.message : String(error));
        return [];
    }
}
