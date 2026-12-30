import * as vscode from 'vscode';
import { formatXCharge, isXViaDotSuite, publishXViaDotSuite } from '../services/XViaDotSuite';
import * as fs from 'fs';
import * as path from 'path';
import { HistoryService } from '../services/HistoryService';
import { AnalyticsService } from '../services/AnalyticsService';
import { MediaService } from '../services/MediaService';
import { PostData, SocialPlatform } from '../types';

import { Logger } from '../utils/Logger';
import { PLATFORM_CONFIGS } from '../platforms/platform-config';
import { CredentialSyncResult, MASTODON_CONSENT_KEY, SchedulerClient } from '../services/SchedulerClient';
import { DotShareAuth } from '../services/DotShareAuth';
import { AI_PROVIDERS } from '../security/credentials';
import { rememberSecret, redactSensitiveText } from '../security/redaction';


// Imports for posting functions
import { generatePost as generateGeminiPost, generateCustomContent as generateGeminiCustom, getAvailableModels as getGeminiModels } from '../ai/gemini';
import { generatePost as generateOpenAIPost, generateCustomContent as generateOpenAICustom, getAvailableModels as getOpenAIModels } from '../ai/openai';
import { generatePost as generateXAIPost, generateCustomContent as generateXAICustom, getAvailableModels as getXAIModels } from '../ai/xai';
import { generatePost as generateClaudePost, generateCustomContent as generateClaudeCustom, getAvailableModels as getClaudeModels } from '../ai/claude';
import { generatePost as generateDeepSeekPost, generateCustomContent as generateDeepSeekCustom, getAvailableModels as getDeepSeekModels } from '../ai/deepseek';
import { generatePost as generateOpenRouterPost, generateCustomContent as generateOpenRouterCustom, getAvailableModels as getOpenRouterModels } from '../ai/openrouter';
import { generateThumbnail, getImageModels, IMAGE_PROVIDERS, isImageProvider } from '../ai/images';
import { ProjectContextService } from '../services/ProjectContextService';
import { ReleaseGenerationService } from '../ai/ReleaseGenerationService';
import { readableError } from '../ai/GenerationError';
import { canThread, threadParts } from '../ai/platform-text';
import { youTubeFields } from '../ai/youtube-text';
import { ReleaseGenerationRequest, GeneratedPlatformContent, ReleaseSourceType, UserCtaLink } from '../types/dotshare-ai';
import { DotShareWebView } from '../ui/DotShareWebView';
import { shareToLinkedIn } from '../platforms/linkedin';
import { shareToTelegram } from '../platforms/telegram';

import { shareToX } from '../platforms/x';

import { shareToDiscord } from '../platforms/discord';
import { shareToBlueSky } from '../platforms/bluesky';
import { shareToMastodon } from '../platforms/mastodon';
import { shareToDevTo } from '../platforms/devto';

import { parseFrontMatter } from '../utils/frontmatter-parser';
import { resolveThreadMedia } from '../utils/thread-media';
import { removeTempMedia, writeTempMedia } from '../utils/temp-media';
import { connectionProblem, failure } from '../platforms/delivery';
import { openDotSuiteLogin } from '../utils/editor-link';
import { IMAGE_TYPES, assertMedia, hasVideoExtension } from '../platforms/media';
import { AiDisclosure, disclose, isAiDisclosure } from '../platforms/ai-disclosure';
import { assertThumbnail, hasAngleBrackets, uploadToYouTube, YOUTUBE_PLAYLIST_TITLE_MAX, YOUTUBE_PRIVACY, YOUTUBE_TAGS_MAX, YOUTUBE_TITLE_MAX, youTubeTagsLength } from '../platforms/youtube';
import { countPublishedPost } from '../services/GitHubStar';
import { youTubeUploadTokens } from '../services/YouTubeAccount';
import { validateDevTo } from '../utils/blog-validator';
import { DraftsService } from '../services/DraftsService';
import { fetchDevToArticles, updateDevToArticle } from '../platforms/devto';
import { Draft, BlogPost } from '../types';
import { withLocalOffset } from '../utils/local-time';

interface Message {
    command: string;
    [key: string]: unknown;
}

const aiDisclosure = (message: Message): AiDisclosure | undefined => isAiDisclosure(message.aiDisclosure) ? message.aiDisclosure : undefined;

export class PostHandler {
    private releaseGenerationInProgress = false;
    private thumbnailInProgress = false;
    constructor(
        private view: vscode.WebviewView,
        private context: vscode.ExtensionContext,
        private historyService: HistoryService,
        private analyticsService: AnalyticsService,
        private mediaService: MediaService,
        private draftsService: DraftsService
    ) { }

    public async handleMessage(message: Message): Promise<void> {
        const cmd = message.command;

        try {
            switch (cmd) {
                case 'applyModelSelection': {
                    const provider = typeof message.provider === 'string' ? message.provider.trim() : '';
                    const apiKey = typeof message.apiKey === 'string' ? message.apiKey.trim() : '';
                    const model = typeof message.model === 'string' ? message.model.trim() : '';

                    if (!AI_PROVIDERS.includes(provider as typeof AI_PROVIDERS[number]) || !model) {
                        this.sendError('Provider and model are required.');
                        break;
                    }

                    // New key supplied -> update SecretStorage
                    if (apiKey) {
                        await this.context.secrets.store(`${provider}ApiKey`, apiKey);
                    } else {
                        // Empty UI field is okay only if a key already exists
                        const storedKey = await this.context.secrets.get(`${provider}ApiKey`);
                        if (!storedKey) {
                            this.sendError(`API key is required for ${provider}.`);
                            break;
                        }
                    }

                    await this.context.globalState.update(`selected_${provider}_model`, model);
                    await this.context.globalState.update('last_selected_ai_provider', provider);
                    this.view.webview.postMessage({ command: 'aiModelSelectionApplied', provider, model, hasSavedKey: true });
                    break;
                }

                case 'generatePost':
                    await this.handleGeneratePost(message);
                    break;

                case 'shareToLinkedIn':
                    await this.handleShareToLinkedIn(message);
                    break;

                case 'shareToTelegram':
                    await this.handleShareToTelegram(message);
                    break;



                case 'shareToDiscord':
                    await this.handleShareToDiscord(message);
                    break;

                case 'shareToX':
                    await this.handleShareToX(message);
                    break;


                case 'shareToBlueSky':
                    await this.handleShareToBlueSky(message);
                    break;

                case 'shareToDevTo':
                    await this.handleShareToDevTo(message);
                    break;



                case 'shareBlog':
                    await this.handleShareBlog(message);
                    break;

                case 'shareThread':
                    await this.handleShareThread(message);
                    break;

                case 'scheduleBlog':
                    // Rust backend scheduler doesn't yet support blog metadata (title, tags, etc).
                    this.sendError("Dev.to articles can't be scheduled yet, so nothing was scheduled. Publish the article now instead.");
                    break;

                case 'scheduleThread':
                    // Rust backend doesn't yet support multi-post thread scheduling.
                    this.sendError("Threads can't be scheduled yet, so nothing was scheduled. Publish the thread now, or schedule a single post.");
                    break;

                case 'readMarkdownFile':
                    await this.handleReadMarkdownFile();
                    break;

                case 'loadScheduledPosts':
                    await this.handleLoadScheduledPosts();
                    break;

                case 'share':
                    await this.handleUnifiedShare(message);
                    break;

                case 'loadPostHistory':
                    await this.handleLoadHistory();
                    break;

                case 'loadAnalytics':
                    await this.handleLoadAnalytics();
                    break;

                case 'schedulePost':
                    await this.handleSchedulePost(message);
                    break;

                case 'cancelScheduledPost':
                    await this.handleCancelScheduledPost(message);
                    break;

                case 'openSupportLink':
                    vscode.env.openExternal(vscode.Uri.parse('https://www.buymeacoffee.com/freerave'));
                    break;

                // Drafts Commands
                case 'saveLocalDraft':
                    await this.handleSaveLocalDraft(message);
                    break;
                case 'updateLocalDraft':
                    await this.handleUpdateLocalDraft(message);
                    break;
                case 'listLocalDrafts':
                    await this.handleListLocalDrafts();
                    break;
                case 'deleteLocalDraft':
                    await this.handleDeleteLocalDraft(message);
                    break;
                case 'loadLocalDraft':
                    await this.handleLoadLocalDraft(message);
                    break;
                case 'fetchDevToDrafts':
                    await this.handleFetchDevToDrafts();
                    break;
                case 'updateDevToArticle':
                    await this.handleUpdateDevToArticle(message);
                    break;
                case 'resetBlogMarkdown':
                    await this.handleResetBlogMarkdown();
                    break;

                case 'loadOAuthConnections':
                    await this.handleLoadOAuthConnections();
                    break;

                // DotShare AI Release Commands
                case 'extractReleaseContext':
                    await this.handleExtractReleaseContext(message);
                    break;
                case 'loadImageModels':
                    await this.handleLoadImageModels();
                    break;
                case 'generateThumbnail':
                    await this.handleGenerateThumbnail(message);
                    break;
                case 'generateReleasePost':
                    await this.handleGenerateReleasePost(message);
                    break;
                case 'fetchAiModels':
                    await this.handleFetchAiModels(message);
                    break;
                case 'loadUserCtaLinks':
                    await this.handleLoadUserCtaLinks();
                    break;
                case 'saveUserCtaLinks':
                    await this.handleSaveUserCtaLinks(message);
                    break;

                default:
                    Logger.info('[PostHandler] Unhandled command:', cmd);
            }
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.sendError(`Post error: ${errorMessage}`);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // DotShare AI — Release & Update Handlers
    // ─────────────────────────────────────────────────────────────────────────

    private async handleLoadUserCtaLinks(): Promise<void> {
        try {
            const links = this.context.globalState.get<UserCtaLink[]>('dotshare.userCtaLinks') || [];
            this.view.webview.postMessage({
                command: 'userCtaLinksLoaded',
                links
            });
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            Logger.error('[PostHandler] Load user CTA links error', msg);
        }
    }

    private async handleSaveUserCtaLinks(message: Message): Promise<void> {
        try {
            const rawLinks = message.links as UserCtaLink[] | undefined;
            if (!Array.isArray(rawLinks)) return;

            // Validate, deduplicate, and sanitize links: only http/https, trimmed url, no destructive normalization
            const seenUrls = new Set<string>();
            const sanitizedLinks: UserCtaLink[] = [];

            for (const link of rawLinks) {
                if (!link || typeof link.url !== 'string' || typeof link.label !== 'string') continue;
                const trimmedUrl = link.url.trim();
                const trimmedLabel = link.label.trim();
                const lower = trimmedUrl.toLowerCase();

                if ((lower.startsWith('http://') || lower.startsWith('https://')) && trimmedLabel.length > 0) {
                    if (!seenUrls.has(trimmedUrl)) {
                        seenUrls.add(trimmedUrl);
                        sanitizedLinks.push({
                            id: link.id || String(Date.now() + Math.random()),
                            label: trimmedLabel,
                            url: trimmedUrl,
                            emoji: link.emoji?.trim() || undefined
                        });
                    }
                }
            }

            await this.context.globalState.update('dotshare.userCtaLinks', sanitizedLinks);

            // Broadcast to all active panels
            DotShareWebView.postMessage({
                command: 'userCtaLinksUpdated',
                links: sanitizedLinks
            });
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            Logger.error('[PostHandler] Save user CTA links error', msg);
            this.sendError(`Failed to save CTA links: ${msg}`);
        }
    }

    private async handleExtractReleaseContext(message: Message): Promise<void> {
        try {
            const sources = message.sources as ReleaseSourceType[] | undefined;
            const topicQuery = message.topicQuery as string | undefined;
            const includeActiveEditor = message.includeActiveEditor as boolean | undefined;

            const context = await ProjectContextService.buildContext(undefined, {
                sources,
                topicQuery,
                includeActiveEditor,
                scope: message.scope === 'working_tree' ? 'working_tree' : 'release',
                releaseTag: typeof message.releaseTag === 'string' ? message.releaseTag : undefined
            });
            this.view.webview.postMessage({
                command: 'releaseContextExtracted',
                requestId: message.requestId,
                context
            });
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            Logger.error('[PostHandler] Extract release context error', msg);
            this.view.webview.postMessage({ command: 'releaseContextExtractionFailed', requestId: message.requestId });
            this.sendError(`Failed to extract project context: ${msg}`);
        }
    }

    private async handleFetchAiModels(message: Message): Promise<void> {
        const provider = message.provider as string;
        if (!AI_PROVIDERS.includes(provider as typeof AI_PROVIDERS[number])) throw new Error('Unknown AI provider');
        const savedKey = await this.context.secrets.get(`${provider}ApiKey`);
        let apiKey = message.apiKey as string | undefined;
        if (!apiKey) {
            apiKey = (await this.context.secrets.get(`${provider}ApiKey`)) || '';
        }

        rememberSecret(apiKey || '');
        let models: string[] = [];
        try {
            if (provider === 'gemini') {
                models = await getGeminiModels(apiKey);
            } else if (provider === 'openai') {
                models = await getOpenAIModels(apiKey);
            } else if (provider === 'claude') {
                models = await getClaudeModels(apiKey);
            } else if (provider === 'xai') {
                models = await getXAIModels(apiKey);
            } else if (provider === 'deepseek') {
                models = await getDeepSeekModels(apiKey);
            } else if (provider === 'openrouter') {
                models = await getOpenRouterModels(apiKey);
            }

            this.view.webview.postMessage({
                command: 'aiModelsLoaded',
                provider,
                models,
                selected: this.context.globalState.get<string>(`selected_${provider}_model`),
                hasSavedKey: !!savedKey,
                hadKey: !!apiKey,
                requestId: message.requestId,
            });
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            Logger.error('[PostHandler] Fetch AI models error', msg);
            this.view.webview.postMessage({ command: 'aiModelsLoaded', provider, models: [], hasSavedKey: !!savedKey, hadKey: !!apiKey, requestId: message.requestId });
        }
    }

    /** The image models of every AI key the user saved. */
    private async handleLoadImageModels(): Promise<void> {
        const models: { provider: string; model: string }[] = [], errors: string[] = [];
        let hasKey = false;
        await Promise.all(IMAGE_PROVIDERS.map(async provider => {
            const apiKey = await this.context.secrets.get(`${provider}ApiKey`);
            if (!apiKey) return;
            hasKey = true; rememberSecret(apiKey);
            try { models.push(...(await getImageModels(provider, apiKey)).map(model => ({ provider, model }))); }
            catch (error: unknown) { errors.push(redactSensitiveText(error instanceof Error ? error.message : String(error))); }
        }));
        models.sort((a, b) => IMAGE_PROVIDERS.indexOf(a.provider as typeof IMAGE_PROVIDERS[number]) - IMAGE_PROVIDERS.indexOf(b.provider as typeof IMAGE_PROVIDERS[number]));
        this.view.webview.postMessage({ command: 'imageModelsLoaded', models, hasKey, errors, selected: this.context.globalState.get<string>('thumbnailModel') });
    }

    /** Makes one thumbnail with the user's AI key; the composer crops, shows and attaches it. */
    private async handleGenerateThumbnail(message: Message): Promise<void> {
        if (this.thumbnailInProgress) {
            this.view.webview.postMessage({ command: 'thumbnailFailed', error: 'The last thumbnail is still being made. Wait a moment and try again.' });
            return;
        }
        this.thumbnailInProgress = true;
        try {
            const { provider, model } = message as { provider?: unknown; model?: unknown };
            if (!isImageProvider(provider) || typeof model !== 'string' || !model) throw new Error('Choose an image model.');
            const apiKey = await this.context.secrets.get(`${provider}ApiKey`);
            if (!apiKey) throw new Error('Add a Gemini, OpenAI or OpenRouter key in AI Settings first.');
            rememberSecret(apiKey);
            const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
            const image = await generateThumbnail(provider, apiKey, model, { title: text(message.title), description: text(message.description), idea: text(message.idea), text: text(message.text), vertical: message.vertical === true });
            await this.context.globalState.update('thumbnailModel', `${provider}/${model}`);
            this.view.webview.postMessage({ command: 'thumbnailGenerated', ...image });
        } catch (error: unknown) {
            const reason = redactSensitiveText(error instanceof Error ? error.message : String(error));
            Logger.error('[PostHandler] Thumbnail error', reason);
            this.view.webview.postMessage({ command: 'thumbnailFailed', error: reason });
        } finally { this.thumbnailInProgress = false; }
    }

    private async handleGenerateReleasePost(message: Message): Promise<void> {
        if (this.releaseGenerationInProgress) {
            this.sendError('Article generation is already in progress.');
            return;
        }
        const request = message.request as ReleaseGenerationRequest | undefined;
        const selectedModel = message.selectedModel as { provider: string; apiKey?: string; model?: string } | undefined;

        let provider = selectedModel?.provider || this.context.globalState.get<string>('last_selected_ai_provider') || 'gemini';
        let apiKey = selectedModel?.apiKey;
        let model = selectedModel?.model || this.context.globalState.get<string>(`selected_${provider}_model`);

        if (!apiKey) {
            apiKey = (await this.context.secrets.get(`${provider}ApiKey`)) || '';
        }
        rememberSecret(apiKey);

        // Fallback search across other providers if current provider has no key
        if (!apiKey && !selectedModel?.provider) {
            for (const p of AI_PROVIDERS) {
                const storedKey = await this.context.secrets.get(`${p}ApiKey`);
                if (storedKey) {
                    provider = p;
                    apiKey = storedKey;
                    model = this.context.globalState.get<string>(`selected_${p}_model`);
                    break;
                }
            }
        }

        if (!apiKey) {
            vscode.window.showErrorMessage('API Key is required for DotShare AI generation. Please configure your key in "AI Keys".');
            this.sendError('API Key is required for DotShare AI generation.');
            return;
        }

        if (!model) {
            vscode.window.showErrorMessage(`No AI model selected for ${provider}. Open AI Keys and choose a model.`);
            this.sendError(`No AI model selected for ${provider}. Open AI Keys and choose a model.`);
            return;
        }

        if (!request || !request.context || !request.targetPlatforms || request.targetPlatforms.length === 0) {
            vscode.window.showErrorMessage('At least one target platform is required.');
            return;
        }

        const platform = request.targetPlatforms[0]; // Primary platform requested
        this.releaseGenerationInProgress = true;

        try {
            // Cached webview evidence is preview only. Rebuild from the selected release snapshot.
            const userTopic = request.topicQuery || request.customPrompt;
            request.context = await ProjectContextService.buildContext(undefined, {
                sources: request.sources,
                scope: request.scope || request.context.scope || 'release',
                releaseTag: request.releaseTag || request.context.releaseTag,
                topicQuery: userTopic,
                includeActiveEditor: request.includeActiveEditor,
                maxSnippets: request.tone === 'full_markdown_article' ? 8 : 6
            });
            if (!userTopic?.trim() && !vscode.workspace.workspaceFolders?.length) {
                throw new Error('Open your project folder first, or write what the post is about under Custom Topic.');
            }
            if (!userTopic?.trim() && request.context.scope === 'working_tree' && !request.context.changedFiles?.length && request.sources?.includes('git_diff')) {
                throw new Error('There are no uncommitted changes to write about. Choose a release instead, or write a Custom Topic.');
            }
            const generated = await ReleaseGenerationService.generate(request, platform, async (prompt, maxTokens) => {
                const options = { model: model!, maxTokens };
                if (provider === 'gemini') return generateGeminiCustom(apiKey!, prompt, options);
                if (provider === 'openai') return generateOpenAICustom(apiKey!, prompt, options);
                if (provider === 'claude') return generateClaudeCustom(apiKey!, prompt, options);
                if (provider === 'xai') return generateXAICustom(apiKey!, prompt, options);
                if (provider === 'deepseek') return generateDeepSeekCustom(apiKey!, prompt, options);
                if (provider === 'openrouter') return generateOpenRouterCustom(apiKey!, prompt, options);
                throw new Error('Unsupported AI provider.');
            });
            const generatedText = generated.text;

            if (request.targetPlatforms.length > 1) {
                Logger.info(`[DotShare AI] Generated for primary platform (${platform}). Multi-platform batch publishing is scheduled for v3.6.0.`);
            }

            const result: GeneratedPlatformContent = {
                platform,
                rawContent: generatedText,
                charCount: generatedText.length,
                qualityWarnings: generated.warnings,
            };

            if (canThread(platform)) {
                const parts = threadParts(generatedText);
                if (parts.length > 1) { result.isThread = true; result.threadParts = parts; }
            }

            if (platform === 'youtube') {
                const { title, tags, description } = youTubeFields(generatedText);
                result.frontmatter = { title, tags };
                result.rawContent = description;
                result.charCount = description.length;
            } else if (platform === 'devto') {
                const fm = parseFrontMatter(generatedText);

                // Sanitize tags for Dev.to: max 4 tags, lowercase alphanumeric only
                let cleanTags: string[] = [];
                if (fm.frontmatter?.tags && Array.isArray(fm.frontmatter.tags)) {
                    cleanTags = fm.frontmatter.tags
                        .map(t => String(t).toLowerCase().replace(/[^a-z0-9]/g, '').trim())
                        .filter(Boolean)
                        .slice(0, 4);
                }
                if (cleanTags.length === 0) {
                    cleanTags = ['webdev', 'programming', 'opensource'];
                }

                let articleTitle = fm.frontmatter?.title?.trim();
                if (!articleTitle) {
                    const headingMatch = generatedText.match(/^#\s+(.+)$/m);
                    if (headingMatch) {
                        articleTitle = headingMatch[1].trim();
                    } else {
                        articleTitle = `${request.context.projectName} ${request.context.version ? `v${request.context.version}` : 'Update'}`;
                    }
                }

                result.frontmatter = {
                    title: articleTitle,
                    tags: cleanTags,
                    description: fm.frontmatter?.description || request.context.projectDescription || '',
                    published: fm.frontmatter?.published ?? false
                };

                // Populate rawContent with clean markdown body (without YAML frontmatter delimiter)
                if (fm.hasFrontmatter && fm.body.trim()) {
                    let cleanBody = fm.body.trim();
                    // Strip duplicate leading # H1 title if present, so title lives exclusively in the title field below
                    cleanBody = cleanBody.replace(/^#\s+[^\r\n]+(?:\r?\n)+/, '').trim();
                    result.rawContent = cleanBody;
                }

                // Strip a trailing hashtags line ("**Tags:** #tag1 #tag2"); the tags have their own field.
                result.rawContent = result.rawContent
                    .replace(/(?:\r?\n)+[ \t]*(?:---[ \t]*)?(?:(?:\*\*|__)?tags:?(?:\*\*|__)?\s*)?(?:#[a-zA-Z0-9_-]+[ \t]*)+$/i, '')
                    .trim();
                result.charCount = result.rawContent.length;
            }

            this.view.webview.postMessage({
                command: 'releasePostGenerated',
                result
            });
            this.sendSuccess(`✨ DotShare AI generated post for ${platform.toUpperCase()}!`);
        } catch (error: unknown) {
            const msg = readableError(error instanceof Error ? error.message : String(error));
            Logger.error('[PostHandler] DotShare AI generate error', msg);
            this.sendError(`DotShare AI generation failed: ${msg}`);
        } finally {
            this.releaseGenerationInProgress = false;
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Generate Post
    // ─────────────────────────────────────────────────────────────────────────

    private async handleGeneratePost(message: Message): Promise<void> {
        const selectedModel = message.selectedModel as { provider: string; apiKey?: string; model: string } | undefined;
        if (!selectedModel || !AI_PROVIDERS.includes(selectedModel.provider as typeof AI_PROVIDERS[number])) {
            this.sendError('Select an AI provider and model.');
            return;
        }
        const { provider, model } = selectedModel;
        const apiKey = selectedModel.apiKey || await this.context.secrets.get(`${provider}ApiKey`);
        if (!apiKey) {
            this.sendError('API Key is required to generate posts.');
            return;
        }
        rememberSecret(apiKey);
        let post: PostData | null = null;

        let retryCount = 0;
        const maxRetries = 1;
        while (retryCount <= maxRetries) {
            try {
                if (provider === 'gemini') post = await generateGeminiPost(apiKey, model);
                else if (provider === 'openai') post = await generateOpenAIPost(apiKey, model);
                else if (provider === 'xai') post = await generateXAIPost(apiKey, model);
                else if (provider === 'claude') post = await generateClaudePost(apiKey, model);
                else if (provider === 'deepseek') post = await generateDeepSeekPost(apiKey, model);
                else if (provider === 'openrouter') post = await generateOpenRouterPost(apiKey, model);
                else {
                    this.sendError('Unsupported AI provider.');
                    return;
                }
                break;
            } catch (retryError: unknown) {
                retryCount++;
                if (retryCount > maxRetries) {
                    throw retryError;
                }
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
        }

        if (post) {
            this.historyService.savePost(provider as 'gemini' | 'openai' | 'xai', model, post);
            this.view.webview.postMessage({ command: 'updatePost', post: post.text });

            const history = this.historyService.getHistory();
            const analytics = this.analyticsService.calculate(history);
            this.view.webview.postMessage({ command: 'updateAnalytics', analytics });

            await this.context.secrets.store(`${provider}ApiKey`, apiKey);
            const modelForStorage = { provider, model, apiKey: '' };
            this.context.globalState.update('selectedModel', modelForStorage);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Individual Platform Handlers — all receive post data from message
    // ─────────────────────────────────────────────────────────────────────────

    private async handleShareToLinkedIn(message: Message): Promise<void> {
        const msg = message as { linkedinToken?: string; post?: string; mediaFilePaths?: string[] };
        const postData: PostData = { text: msg.post || '', media: msg.mediaFilePaths || [] };
        await this.shareToLinkedInWithUpdate(postData, msg.linkedinToken, undefined);
    }

    private async handleShareToTelegram(message: Message): Promise<void> {
        const msg = message as { telegramBot?: string; telegramChat?: string; post?: string; mediaFilePaths?: string[] };
        const postData: PostData = { text: msg.post || '', media: msg.mediaFilePaths || [] };
        await this.shareToTelegramWithUpdate(postData, msg.telegramBot, msg.telegramChat, undefined);
    }



    private async handleShareToDiscord(message: Message): Promise<void> {
        const msg = message as { post?: string; mediaFilePaths?: string[] };
        const postData: PostData = { text: msg.post || '', media: msg.mediaFilePaths || [] };
        const history = this.historyService.getHistory();
        await this.shareToDiscordWithUpdate(postData, history[0]?.id);
    }

    private async handleShareToX(message: Message): Promise<void> {
        const msg = message as { post?: string; mediaFilePaths?: string[] };
        const postData: PostData = { text: msg.post || '', media: msg.mediaFilePaths || [] };
        const history = this.historyService.getHistory();
        await this.shareToXWithUpdate(postData, history[0]?.id);
    }


    private async handleShareToBlueSky(message: Message): Promise<void> {
        const msg = message as { post?: string; mediaFilePaths?: string[] };
        const postData: PostData = { text: msg.post || '', media: msg.mediaFilePaths || [] };
        const history = this.historyService.getHistory();
        await this.shareToBlueSkyWithUpdate(postData, history[0]?.id);
    }

    private async handleShareToDevTo(message: Message): Promise<void> {
        const msg = message as { post?: string; mediaFilePaths?: string[]; title?: string; tags?: string[]; published?: boolean };
        const postData: PostData = { text: msg.post || '', media: msg.mediaFilePaths || [] };
        const history = this.historyService.getHistory();
        await this.shareToDevToWithUpdate(postData, message, history[0]?.id);
    }



    // ─────────────────────────────────────────────────────────────────────────
    // Unified Share
    // ─────────────────────────────────────────────────────────────────────────

    private async handleUnifiedShare(message: Message): Promise<void> {
        const platforms = message.platforms as string[];
        const post = message.post as string;
        const mediaFilePaths = message.mediaFilePaths as string[] | undefined;

        if (!platforms || platforms.length === 0) {
            this.sendError('No platforms selected');
            return;
        }

        // A YouTube video needs a title, not a description.
        if (!post?.trim() && platforms.some(platform => platform !== 'youtube')) {
            this.sendError('Post content is required');
            return;
        }

        const postData: PostData = { text: post?.trim() || '', media: mediaFilePaths || [], aiDisclosure: aiDisclosure(message), youtube: message.youtube as PostData['youtube'] };
        const history = this.historyService.getHistory();

        this.view.webview.postMessage({
            command: 'status',
            status: `Sharing to ${platforms.length} platform(s)...`,
            type: 'info'
        });

        await this.unifiedSharePost(platforms, postData, mediaFilePaths, history[0]?.id);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Analytics & History
    // ─────────────────────────────────────────────────────────────────────────

    private async handleLoadHistory(): Promise<void> {
        const postHistory = this.historyService.getHistory();
        const analytics = this.analyticsService.calculate(postHistory);

        this.view.webview.postMessage({ command: 'updatePostHistory', postHistory });
        this.view.webview.postMessage({ command: 'updateAnalytics', analytics });
    }

    private async handleLoadAnalytics(): Promise<void> {
        const analytics = this.analyticsService.calculate(this.historyService.getHistory());
        this.view.webview.postMessage({ command: 'updateAnalytics', analytics });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Scheduled Posts
    // ─────────────────────────────────────────────────────────────────────────

    private async handleLoadScheduledPosts(): Promise<void> {
        const pendingPosts = await SchedulerClient.getPendingPosts(this.context);
        this.view.webview.postMessage({ command: 'updateScheduledPosts', scheduledPosts: pendingPosts });
    }

    private async handleLoadOAuthConnections(): Promise<void> {
        // ── One-time consent gate ─────────────────────────────────────────────
        // Before uploading any local credentials to the cloud, the user must
        // explicitly agree that their keys will be encrypted and stored server-side.
        const CONSENT_KEY = 'dotshare.cloudCredentialsConsentGiven';
        const consentGiven = this.context.globalState.get<boolean>(CONSENT_KEY, false);

        if (!consentGiven) {
            const answer = await vscode.window.showInformationMessage(
                '☁️ DotSuite Cloud Scheduling',
                {
                    modal: true,
                    detail:
                        'To enable Cloud Scheduling, DotShare needs to securely sync your platform API keys ' +
                        'to the DotSuite server.\n\n' +
                        'The server receives your keys to run scheduled posts. Local SecretStorage does not protect server-side copies.\n' +
                        '🗑️ You can revoke access at any time from the DotSuite Dashboard.\n' +
                        'Sync applies to Telegram, Dev.to, Bluesky, Mastodon and LinkedIn. DotSuite signs in with each key to check it before keeping it. X connects with Connect on dotsuite.dev.\n\n' +
                        'By clicking "I Agree", you consent to this secure key sync.',
                },
                'I Agree',
                'Cancel'
            );

            if (answer !== 'I Agree') {
                Logger.info('[PostHandler] User declined cloud credentials consent.');
                this.view.webview.postMessage({ command: 'SET_CONNECTIONS', platforms: [] });
                return;
            }

            // Persist consent so we never ask again on this machine
            await this.context.globalState.update(CONSENT_KEY, true);
            await this.context.globalState.update(MASTODON_CONSENT_KEY, true);
            Logger.info('[PostHandler] Cloud credentials consent granted by user.');
        } else if (
            this.context.globalState.get<boolean>(MASTODON_CONSENT_KEY) === undefined &&
            await this.context.secrets.get('mastodonToken')
        ) {
            // Consent given before Mastodon existed doesn't cover its token. Ask once, and
            // remember a refusal: the other platforms keep working either way.
            const answer = await vscode.window.showInformationMessage(
                '☁️ Schedule Mastodon posts in the cloud?',
                {
                    modal: true,
                    detail:
                        'This syncs your Mastodon access token and instance URL to the DotSuite server, ' +
                        'which uses them to run scheduled posts. Local SecretStorage does not protect server-side copies.\n' +
                        '🗑️ You can revoke access at any time from your Mastodon account settings.',
                },
                'I Agree',
                'Not Now'
            );
            await this.context.globalState.update(MASTODON_CONSENT_KEY, answer === 'I Agree');
        }
        // ─────────────────────────────────────────────────────────────────────

        // Send changed credentials to DotSuite and say what happened to each, then
        // light up the platforms DotSuite has.
        let platforms = await SchedulerClient.getConnections(this.context);
        try {
            const platformsToSync = ['telegram', 'devto', 'bluesky', 'mastodon', 'linkedin'] as SocialPlatform[];
            const results = await SchedulerClient.syncLocalCredentials(this.context, platformsToSync, { connected: platforms });
            if (results.length) {
                await this.reportSync(results);
                platforms = await SchedulerClient.getConnections(this.context);
            }
        } catch (err) {
            Logger.warn('[PostHandler] Failed to sync local credentials', err);
        }
        this.view.webview.postMessage({ command: 'SET_CONNECTIONS', platforms });
        void this.reportFailedPosts();
    }

    /** One message per platform result; a credential for another account can replace it on request. */
    private async reportSync(results: CredentialSyncResult[]): Promise<void> {
        const name = (p: string) => PLATFORM_CONFIGS[p as SocialPlatform]?.name ?? p;
        const synced = results.filter(r => r.status === 'synced');
        if (synced.length) {
            void vscode.window.showInformationMessage(`DotSuite checked and saved: ${synced.map(r => `${name(r.platform)}${r.account ? ` (${r.account})` : ''}`).join(', ')}.`);
        }
        for (const r of results.filter(r => r.status === 'refused' || r.status === 'failed')) {
            void vscode.window.showWarningMessage(`${name(r.platform)} wasn't saved to DotSuite: ${r.message ?? 'unknown error'}${r.status === 'refused' ? ' Update the key in DotShare and open scheduling again.' : ''}`);
        }
        // Asked without waiting, so the scheduling view isn't held up by an open prompt.
        for (const r of results.filter(r => r.status === 'other_account')) {
            void vscode.window.showWarningMessage(r.message ?? `This ${name(r.platform)} key is for another account.`, 'Replace', 'Keep the current one').then(async choice => {
                if (choice !== 'Replace') return;
                const [again] = await SchedulerClient.syncLocalCredentials(this.context, [r.platform], { replaceAccount: [r.platform] });
                if (again) await this.reportSync([again]);
            });
        }
    }

    /** Tell the user once about each scheduled post that failed. */
    private async reportFailedPosts(): Promise<void> {
        const seenKey = 'dotshare.failedPostsSeen';
        const seen = new Set(this.context.globalState.get<string[]>(seenKey, []));
        // Only recent ones: an upgrade shouldn't bring up failures from long ago.
        const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
        const fresh = (await SchedulerClient.getFailedPosts(this.context))
            .filter(p => !seen.has(p.id) && (!p.scheduled_at || Date.parse(p.scheduled_at) >= since));
        if (!fresh.length) return;
        await this.context.globalState.update(seenKey, [...seen, ...fresh.map(p => p.id)].slice(-200));
        for (const post of fresh.slice(0, 3)) {
            const where = (post.platforms ?? []).map(p => PLATFORM_CONFIGS[p as SocialPlatform]?.name ?? p).join(', ') || 'a platform';
            const why = post.last_error ? ` ${redactSensitiveText(post.last_error).slice(0, 300)}` : '';
            void vscode.window.showWarningMessage(`A scheduled post to ${where} failed.${why}${post.advice ? ` ${post.advice}` : ''}`);
        }
        if (fresh.length > 3) void vscode.window.showWarningMessage(`${fresh.length - 3} more scheduled posts failed. See them on dotsuite.dev.`);
    }

    private async handleCancelScheduledPost(message: Message): Promise<void> {
        const msg = message as unknown as { scheduledPostId: string };

        if (!msg.scheduledPostId) {
            this.sendError('Invalid cancel request: missing post ID');
            return;
        }

        const success = await SchedulerClient.cancelPost(this.context, msg.scheduledPostId);

        if (success) {
            this.sendSuccess('Scheduled post cancelled successfully!');
            await this.handleLoadScheduledPosts();
        } else {
            this.sendError('Failed to cancel scheduled post. Please check your connection or login status.');
        }
    }

    private async handleSchedulePost(message: Message): Promise<void> {
        const msg = message as unknown as {
            scheduledTime: string;
            platforms: string[];
            postText: string;
            mediaFilePaths?: string[];
        };

        if (!msg.scheduledTime || !msg.platforms?.length) {
            this.sendError('Invalid schedule data: missing time or platforms');
            return;
        }

        if (!msg.postText?.trim()) {
            this.sendError('Cannot schedule empty post');
            return;
        }

        const unschedulable = msg.platforms.filter(platform => PLATFORM_CONFIGS[platform]?.supportsScheduling === false);
        if (unschedulable.length) {
            const names = unschedulable.map(platform => PLATFORM_CONFIGS[platform].name).join(', ');
            this.sendError(`${names} can't be scheduled yet, so nothing was scheduled. Publish there now instead.`);
            return;
        }

        if (msg.mediaFilePaths?.some(hasVideoExtension)) {
            this.sendError("Videos can't be scheduled yet, so nothing was scheduled. Share the video now instead.");
            return;
        }

        // Each composer schedules for one platform.
        const disclosed = msg.platforms.map(platform => ({ platform, ...disclose(platform, aiDisclosure(message), [{ text: msg.postText.trim(), media: msg.mediaFilePaths }]) }));
        const labelled = disclosed.find(item => item.method === 'label');
        if (labelled) {
            this.sendError(`Scheduled posts can't carry ${PLATFORM_CONFIGS[labelled.platform].name}'s AI label yet, so nothing was scheduled. Share it now to keep the label.`);
            return;
        }

        // ── Auth Gate ─────────────────────────────────────────────────────────
        const token = await DotShareAuth.getToken(this.context);
        if (!token) {
            // Inform the webview so it unlocks the composer
            this.view.webview.postMessage({
                command: 'status',
                status: '🔑 You need to connect to DotSuite Cloud first. Opening login page…',
                type: 'warning', unlock: true
            });

            // Open the DotSuite web app login page with VS Code intent
            await openDotSuiteLogin(this.context);

            // Note: Scheduling will resume after the user logs in and the extension URI handler catches the token
            return;
        }
        // ─────────────────────────────────────────────────────────────────────

        // ISO-8601 with this machine's offset, so DotSuite can show the time back in
        // the user's own time (e.g. in the email about a failed post).
        let scheduledTimeLocal = msg.scheduledTime;
        if (scheduledTimeLocal.length === 16) {
            scheduledTimeLocal = withLocalOffset(scheduledTimeLocal);
        }

        // DotSuite publishes the post later, so it needs the images as links.
        const media: string[] = [];
        for (const file of msg.mediaFilePaths || []) {
            if (/^https:\/\//i.test(file)) { media.push(file); continue; }
            const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
            const upload = !fs.existsSync(file) ? { success: false, message: 'the file is gone' }
                : !type ? { success: false, message: 'only PNG, JPEG, WebP and GIF images can be scheduled' }
                : await SchedulerClient.uploadMediaBase64(this.context, path.basename(file), fs.readFileSync(file).toString('base64'), type);
            if (!upload.success || !('url' in upload) || !upload.url) {
                this.sendError(`Nothing was scheduled: ${path.basename(file)} couldn't be uploaded (${upload.message || 'no reason given'}).`);
                return;
            }
            media.push(upload.url);
        }
        const postData = { text: disclosed[0].parts[0].text, media };

        const result = await SchedulerClient.schedulePost(
            this.context,
            postData,
            msg.platforms as ('linkedin' | 'telegram' | 'x' | 'discord' | 'bluesky' | 'mastodon')[],
            scheduledTimeLocal
        );

        if (result.success) {
            this.sendSuccess('Post scheduled successfully in the Cloud! ☁️');
            await this.composerDone(msg.mediaFilePaths);
            await this.handleLoadScheduledPosts();
        } else {
            if (result.errorCode === 'MISSING_OAUTH_CREDENTIALS') {
                const action = 'Open Dashboard';
                vscode.window.showErrorMessage(
                    '☁️ Cloud Scheduling requires secure OAuth. Please open the DotSuite Dashboard to connect your social accounts.',
                    action
                ).then(selection => {
                    if (selection === action) {
                        void openDotSuiteLogin(this.context);
                    }
                });
                // Send specific missing platforms message to webview toast
                this.sendError(`Failed to schedule post: ${result.message}`);
            } else {
                this.sendError(`Failed to schedule post: ${result.message || 'Unknown error'}`);
            }
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Markdown / Blog
    // ─────────────────────────────────────────────────────────────────────────

    private async handleReadMarkdownFile(): Promise<void> {
        let markdownEditor: vscode.TextEditor | undefined;

        const activeEditor = vscode.window.activeTextEditor;
        if (activeEditor) {
            const doc = activeEditor.document;
            if (doc.languageId === 'markdown' || doc.fileName.endsWith('.md')) {
                markdownEditor = activeEditor;
            }
        }

        if (!markdownEditor) {
            for (const editor of vscode.window.visibleTextEditors) {
                const doc = editor.document;
                if (doc.languageId === 'markdown' || doc.fileName.endsWith('.md')) {
                    markdownEditor = editor;
                    break;
                }
            }
        }

        if (!markdownEditor) {
            this.sendError('No Markdown file found. Please open a .md file in the editor.');
            return;
        }

        const text = markdownEditor.document.getText();
        const parsed = parseFrontMatter(text);

        this.view.webview.postMessage({ command: 'updatePost', post: parsed.body });

        if (parsed.hasFrontmatter && parsed.frontmatter) {
            this.view.webview.postMessage({ command: 'updateBlogFrontmatter', frontmatter: parsed.frontmatter });
            this.view.webview.postMessage({ command: 'status', status: 'Markdown file loaded with frontmatter!', type: 'info' });
        } else {
            this.view.webview.postMessage({ command: 'status', status: 'Markdown file loaded successfully!', type: 'info' });
        }

        this.view.webview.postMessage({ command: 'revealBlogPublisher' });
    }

    private async handleShareBlog(message: Message): Promise<void> {
        const msg = message as unknown as {
            platforms: string[];
            post?: string;
            title?: string;
            tags?: string[];
            description?: string;
            coverImage?: string;
            canonicalUrl?: string;
            series?: string;
            publishStatus?: 'draft' | 'published' | 'unlisted';
            published?: boolean;
            mediaFilePaths?: string[];  // ← Include uploaded image URLs from webview
        };

        const platforms = msg.platforms || [];
        if (platforms.length === 0) {
            this.sendError('No blog platforms selected');
            return;
        }

        const history = this.historyService.getHistory();
        const postText = msg.post || history[0]?.postData?.text || '';

        if (!postText.trim()) {
            this.sendError('No content to publish. Write or generate a post first.');
            return;
        }

        this.view.webview.postMessage({
            command: 'status',
            status: `Publishing to ${platforms.length} blog platform(s)...`,
            type: 'info'
        });

        const postData: PostData = { text: postText, media: msg.mediaFilePaths || [] };

        const blogMessage = {
            ...message,
            post: postText,
            title: msg.title,
            tags: msg.tags,
            description: msg.description,
            coverImage: msg.coverImage,
            canonicalUrl: msg.canonicalUrl,
            series: msg.series,
            publishStatus: msg.publishStatus === 'published' ? 'public' : (msg.publishStatus || 'draft'),
            published: msg.publishStatus === 'published',
            aiDisclosure: aiDisclosure(message)
        };

        let successCount = 0;
        const errors: string[] = [];

        for (const platform of platforms) {
            try {
                if (platform === 'devto') {
                    await this.shareToDevToWithUpdate(postData, blogMessage, undefined);
                    successCount++;

                } else {
                    Logger.info(`[PostHandler] Unknown blog platform: ${platform}`);
                }
            } catch (error: unknown) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                errors.push(errorMessage);
                Logger.error(`[PostHandler] Error publishing to ${platform}:`, error);
            }
        }

        if (blogMessage.published && successCount === platforms.length) void countPublishedPost(this.context);

        // blogShareComplete is fired per-platform on success (with URL).
        // Only send a status message when there are failures to report.
        if (successCount === 0 && errors.length > 0) {
            this.sendError(errors.join(' | '));
        } else if (errors.length > 0) {
            this.view.webview.postMessage({
                command: 'status',
                status: `Published to ${successCount}/${platforms.length} platforms. Failed: ${errors.join(', ')}`,
                type: 'warning', unlock: true
            });
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Platform-specific share helpers
    // ─────────────────────────────────────────────────────────────────────────

    private async shareToLinkedInWithUpdate(post: PostData, linkedinToken: string | undefined, postId: string | undefined): Promise<void> {
        try {
            const token = linkedinToken || await this.context.secrets.get('linkedinToken') || '';
            await shareToLinkedIn(post, token, {
                onSuccess: (msg: string) => {
                    this.sendSuccess(msg);
                    if (postId) this.historyService.recordShare(postId, 'linkedin', true);
                },
                onError: (msg: string) => {
                    if (postId) this.historyService.recordShare(postId, 'linkedin', false, msg);
                    throw new Error(msg);
                }
            });
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (postId) this.historyService.recordShare(postId, 'linkedin', false, errorMessage);
            throw failure(`Error sharing to LinkedIn: ${errorMessage}`, error);
        }
    }

    private async shareToTelegramWithUpdate(
        post: PostData,
        telegramBot: string | undefined,
        telegramChat: string | undefined,
        postId: string | undefined,
        scheduleDate?: Date
    ): Promise<void> {
        try {
            const bot = telegramBot || await this.context.secrets.get('telegramBot') || '';
            const chat = telegramChat || await this.context.secrets.get('telegramChat') || '';

            await shareToTelegram(post, bot, chat, {
                onSuccess: (msg: string) => {
                    this.sendSuccess(msg);
                    if (postId) this.historyService.recordShare(postId, 'telegram', true);
                },
                onError: (msg: string) => {
                    if (postId) this.historyService.recordShare(postId, 'telegram', false, msg);
                    throw new Error(msg);
                }
            }, scheduleDate);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (postId) this.historyService.recordShare(postId, 'telegram', false, errorMessage);
            throw failure(`Error sharing to Telegram: ${errorMessage}`, error);
        }
    }



    private async shareToDiscordWithUpdate(post: PostData, postId: string | undefined): Promise<void> {
        try {
            const webhookUrl = (await this.context.secrets.get('discordWebhook') || '').trim();
            if (!webhookUrl) {
                throw new Error('Discord webhook not configured. Go to Settings to add it.');
            }

            await shareToDiscord(webhookUrl, { text: post.text, media: post.media });

            this.sendSuccess('Successfully posted to Discord!');
            if (postId) this.historyService.recordShare(postId, 'discord', true);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (postId) this.historyService.recordShare(postId, 'discord', false, errorMessage);
            throw failure(`Error sharing to Discord: ${errorMessage}`, error);
        }
    }

    private async shareToXWithUpdate(post: PostData, postId: string | undefined, aiMedia = false): Promise<void> {
        try {
            if (isXViaDotSuite(this.context)) {
                const result = await publishXViaDotSuite(this.context, [{ text: post.text, media: post.media }], aiMedia);
                this.sendSuccess(`Successfully posted to X! ${formatXCharge(result)}`);
                if (postId) this.historyService.recordShare(postId, 'x', true);
                return;
            }
            const xAccessToken = await this.context.secrets.get('xAccessToken') || '';
            const xAccessSecret = await this.context.secrets.get('xAccessSecret') || '';

            await shareToX(xAccessToken, xAccessSecret, { text: post.text, media: post.media, aiMedia });

            this.sendSuccess('Successfully posted to X!');
            if (postId) this.historyService.recordShare(postId, 'x', true);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (postId) this.historyService.recordShare(postId, 'x', false, errorMessage);
            throw failure(`Error sharing to X: ${errorMessage}`, error);
        }
    }


    private async shareToBlueSkyWithUpdate(post: PostData, postId: string | undefined): Promise<void> {
        try {
            const identifier = (await this.context.secrets.get('blueskyIdentifier') || '').trim();
            const password = (await this.context.secrets.get('blueskyPassword') || '').trim();

            if (!identifier || !password) {
                throw new Error('BlueSky credentials not configured. Go to Settings to add them.');
            }

            await shareToBlueSky(identifier, password, post);

            this.sendSuccess('Successfully posted to Bluesky!');
            if (postId) this.historyService.recordShare(postId, 'bluesky', true);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (postId) this.historyService.recordShare(postId, 'bluesky', false, errorMessage);
            throw failure(`Error sharing to Bluesky: ${errorMessage}`, error);
        }
    }

    private async shareToMastodonWithUpdate(post: PostData, postId: string | undefined): Promise<void> {
        try {
            const instance = (await this.context.secrets.get('mastodonInstance') || '').trim();
            const token = (await this.context.secrets.get('mastodonToken') || '').trim();

            if (!instance || !token) {
                throw new Error('Mastodon credentials not configured. Go to Settings to add them.');
            }

            await shareToMastodon(instance, token, post);

            this.sendSuccess('Successfully posted to Mastodon!');
            if (postId) this.historyService.recordShare(postId, 'mastodon', true);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (postId) this.historyService.recordShare(postId, 'mastodon', false, errorMessage);
            throw failure(`Error sharing to Mastodon: ${errorMessage}`, error);
        }
    }

    private async shareToDevToWithUpdate(post: PostData, message: Message, postId: string | undefined): Promise<void> {
        try {
            const msg = message as {
                post?: string;
                mediaFilePaths?: string[];
                title?: string;
                tags?: string[];
                published?: boolean;
                description?: string;
                coverImage?: string;
                canonicalUrl?: string;
                series?: string;
            };

            const devtoApiKey = await this.context.secrets.get('devtoApiKey') || '';
            if (!devtoApiKey) {
                throw new Error('Dev.to API Key not configured. Go to Settings to add it.');
            }

            // ── Pre-publish validation ────────────────────────────────────────
            const bodyText = msg.post || post.text;
            const validation = validateDevTo({
                title: msg.title,
                body: bodyText,
                tags: msg.tags,
                description: msg.description,
            });

            // Surface each warning as an individual info toast
            for (const issue of validation.issues.filter(i => i.severity === 'warning')) {
                this.view.webview.postMessage({ command: 'status', status: issue.message, type: 'warning' });
            }

            // Block on errors — throw so handleShareBlog correctly records failure
            if (!validation.valid) {
                const errors = validation.issues
                    .filter(i => i.severity === 'error')
                    .map(i => i.message)
                    .join(' | ');
                throw new Error(errors);
            }
            // ─────────────────────────────────────────────────────────────────

            const result = await shareToDevTo(devtoApiKey, {
                text: bodyText,
                media: msg.mediaFilePaths || post.media,
                title: msg.title,
                tags: validation.sanitizedTags ?? msg.tags,
                description: msg.description,
                coverImage: msg.coverImage,
                published: msg.published,
                canonicalUrl: msg.canonicalUrl,
                series: msg.series,
                aiDisclosure: aiDisclosure(message)
            });

            if (postId) this.historyService.recordShare(postId, 'devto', true, undefined, result.id.toString());
            this.view.webview.postMessage({ command: 'blogShareComplete', url: result.url, platform: 'devto' });
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (postId) this.historyService.recordShare(postId, 'devto', false, errorMessage);
            throw failure(`Error sharing to Dev.to: ${errorMessage}`, error);
        }
    }



    private async shareToYouTubeWithUpdate(post: PostData, postId: string | undefined, syntheticMedia: boolean): Promise<void> {
        try {
            const fields = post.youtube;
            const title = fields?.title?.trim() || '';
            const tags = fields?.tags || [];
            if (!title || title.length > YOUTUBE_TITLE_MAX) throw new Error(`Give the video a title of up to ${YOUTUBE_TITLE_MAX} characters.`);
            if (hasAngleBrackets(title + post.text)) throw new Error('YouTube titles and descriptions can\'t contain < or >.');
            if (youTubeTagsLength(tags) > YOUTUBE_TAGS_MAX) throw new Error(`YouTube tags can have ${YOUTUBE_TAGS_MAX} characters in total.`);
            if (typeof fields?.madeForKids !== 'boolean') throw new Error('Choose whether the video is made for kids.');
            if (post.media?.length !== 1) throw new Error('Attach one video.');
            if (fields.thumbnail) {
                if (!fs.existsSync(fields.thumbnail)) throw new Error('The thumbnail file is gone. Choose it again.');
                assertThumbnail(fields.thumbnail);
            }
            const newPlaylist = fields.newPlaylist?.trim();
            if (newPlaylist && (newPlaylist.length > YOUTUBE_PLAYLIST_TITLE_MAX || hasAngleBrackets(newPlaylist))) throw new Error(`Playlist titles can have up to ${YOUTUBE_PLAYLIST_TITLE_MAX} characters, without < or >.`);
            const privacy = YOUTUBE_PRIVACY.find(value => value === fields.privacy) || 'private';

            const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'DotShare: uploading to YouTube', cancellable: true }, async (progress, cancel) => {
                let shown = 0;
                return uploadToYouTube(await youTubeUploadTokens(this.context), {
                    file: post.media![0], title, description: post.text, tags, privacy, madeForKids: fields.madeForKids,
                    notifySubscribers: fields.notifySubscribers, syntheticMedia,
                    thumbnail: fields.thumbnail, playlistId: fields.playlistId, newPlaylist,
                }, undefined, undefined, {
                    cancelled: () => cancel.isCancellationRequested,
                    progress: (sent, total) => {
                        const percent = Math.floor(sent / total * 100);
                        progress.report({ increment: percent - shown, message: sent < total ? `${percent}%` : 'uploaded, finishing…' });
                        shown = percent;
                    },
                });
            });
            this.sendSuccess(`Uploaded to YouTube as ${result.privacy}: ${result.url}`);
            if (result.warnings.length) void vscode.window.showWarningMessage(`The video is on YouTube, but: ${result.warnings.join(' ')} You can finish this in YouTube Studio.`);
            if (postId) this.historyService.recordShare(postId, 'youtube', true);
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            if (postId) this.historyService.recordShare(postId, 'youtube', false, errorMessage);
            throw failure(`Error sharing to YouTube: ${errorMessage}`, error);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Unified Share (multi-platform)
    // ─────────────────────────────────────────────────────────────────────────

    private async unifiedSharePost(
        platforms: string[],
        post: PostData,
        mediaFilePaths: string[] = [],
        postId?: string
    ): Promise<void> {
        // Ensure all media paths are merged into the post object
        if (mediaFilePaths.length > 0) {
            post.media = Array.from(new Set([...(post.media || []), ...mediaFilePaths]));
        }

        let successCount = 0;
        const errors: string[] = [];
        const tempMediaPaths: string[] = [];
        // Attached images are HTTPS URLs; every platform but Dev.to needs them as files.
        let localMedia: string[] | undefined;
        const shared = post;

        for (const platform of platforms) {
            try {
                if (platform !== 'devto' && shared.media?.length) {
                    localMedia ??= await resolveThreadMedia(shared.media, tempMediaPaths);
                    assertMedia(platform, localMedia);
                    post = { ...shared, media: localMedia };
                } else {
                    post = shared;
                }
                const disclosed = disclose(platform, shared.aiDisclosure, [{ text: post.text, media: post.media }]);
                post = { ...post, text: disclosed.parts[0].text };
                const aiLabel = disclosed.method === 'label';
                switch (platform) {
                    case 'linkedin':
                        await this.shareToLinkedInWithUpdate(post, undefined, postId);
                        break;
                    case 'telegram':
                        await this.shareToTelegramWithUpdate(post, undefined, undefined, postId);
                        break;
                    case 'x':
                        await this.shareToXWithUpdate(post, postId, aiLabel);
                        break;

                    case 'discord':
                        await this.shareToDiscordWithUpdate(post, postId);
                        break;
                    case 'bluesky':
                        await this.shareToBlueSkyWithUpdate(post, postId);
                        break;
                    case 'mastodon':
                        await this.shareToMastodonWithUpdate(post, postId);
                        break;
                    case 'devto': {
                        const devtoMsg: Message = {
                            command: 'shareToDevTo',
                            post: post.text,
                            mediaFilePaths,
                            title: post.text.split('\n')[0].substring(0, 100),
                            published: false,
                            aiDisclosure: shared.aiDisclosure
                        };
                        await this.shareToDevToWithUpdate(post, devtoMsg, postId);
                        break;
                    }
                    case 'youtube':
                        await this.shareToYouTubeWithUpdate(post, postId, aiLabel);
                        break;

                    default:
                        Logger.info(`[PostHandler] Unknown platform: ${platform}`);
                        continue;
                }
                successCount++;
            } catch (error: unknown) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                // A thread that stopped partway did post something; its message says how much.
                const offline = /already published/.test(errorMessage) ? undefined : connectionProblem(error);
                errors.push(offline
                    ? `${PLATFORM_CONFIGS[platform]?.name ?? platform} couldn't be reached: ${offline}. Nothing was posted; check your internet connection and share again.`
                    : `${platform}: ${errorMessage}`);
                Logger.error(`[PostHandler] Error sharing to ${platform}:`, error);
                if (postId) {
                    this.historyService.recordShare(
                        postId,
                        platform as SocialPlatform,
                        false,
                        errorMessage
                    );
                }
            }
        }

        removeTempMedia(tempMediaPaths);

        if (successCount === platforms.length) {
            this.sendSuccess(`Successfully shared to all ${platforms.length} platform(s)!`);
            await this.composerDone([...(shared.media || []), ...(shared.youtube?.thumbnail ? [shared.youtube.thumbnail] : [])]);
            // On Dev.to this path only saves a draft.
            if (platforms.some(platform => platform !== 'devto')) void countPublishedPost(this.context);
        } else if (successCount > 0) {
            this.view.webview.postMessage({
                command: 'status',
                status: `Shared to ${successCount}/${platforms.length} platform(s). Errors: ${errors.join(' | ')}`,
                type: 'warning', unlock: true
            });
        } else {
            this.sendError(`Failed to share to any platforms. ${errors.join(' | ')}`);
        }
    }

    /** Clears the composer after a post went out, and deletes DotShare's copies of its files unless a draft uses them. */
    private async composerDone(files: string[] = []): Promise<void> {
        this.view.webview.postMessage({ command: 'shareComplete' });
        const kept = new Set(this.draftsService.getDrafts().flatMap(draft => {
            const data = draft.data as PostData;
            return [...(data.media || []), ...(data.posts || []).flatMap(post => post.media || []), ...(data.youtube?.thumbnail ? [data.youtube.thumbnail] : [])];
        }));
        await this.mediaService.discard(files.filter(file => !kept.has(file)));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Thread Sharing
    // ─────────────────────────────────────────────────────────────────────────

    private async handleShareThread(message: Message): Promise<void> {
        const platform = message.platform as string;
        const posts = message.posts as Array<{ text: string; mediaBase64?: string; mediaType?: string; mediaFilePaths?: string[] }>;

        // Use platform-config to validate thread support
        const platformConfig = PLATFORM_CONFIGS[platform];
        if (!platformConfig || !platformConfig.supportsThreads) {
            this.sendError(`Thread posting is not supported for "${platform}"`);
            return;
        }

        if (!posts || posts.length === 0) {
            this.sendError('No posts provided for thread');
            return;
        }

        this.view.webview.postMessage({
            command: 'status',
            status: `Sharing thread (${posts.length} posts) to ${platformConfig.name}...`,
            type: 'info'
        });

        const tempMediaPaths: string[] = [];

        try {
            // Process each post in the thread to handle its specific media
            const processedPosts: Array<{ text: string; media?: string[] }> = [];

            for (let i = 0; i < posts.length; i++) {
                const currentPost = posts[i];
                let postMedia: string[] | undefined;

                if (currentPost.mediaFilePaths?.length) {
                    postMedia = await resolveThreadMedia(currentPost.mediaFilePaths, tempMediaPaths);
                } else if (currentPost.mediaBase64 && currentPost.mediaType) {
                    const ext = currentPost.mediaType.split('/')[1] || 'png';
                    const tempPath = writeTempMedia(Buffer.from(currentPost.mediaBase64, 'base64'), ext);
                    tempMediaPaths.push(tempPath);
                    postMedia = [tempPath];
                }

                if (postMedia) assertMedia(platform, postMedia);
                processedPosts.push({
                    text: currentPost.text,
                    media: postMedia
                });
            }

            const disclosed = disclose(platform, aiDisclosure(message), processedPosts);
            const thread = disclosed.parts;
            const aiMedia = disclosed.method === 'label';
            if (platform === 'x' && isXViaDotSuite(this.context)) {
                const result = await publishXViaDotSuite(this.context, thread, aiMedia);
                this.sendSuccess(formatXCharge(result));
            } else if (platform === 'x') {
                const xAccessToken = await this.context.secrets.get('xAccessToken') || '';
                const xAccessSecret = await this.context.secrets.get('xAccessSecret') || '';
                // Pass structured posts to x platform handler
                await shareToX(xAccessToken, xAccessSecret, { text: '', posts: thread, aiMedia });

            } else if (platform === 'bluesky') {
                const identifier = (await this.context.secrets.get('blueskyIdentifier') || '').trim();
                const password = (await this.context.secrets.get('blueskyPassword') || '').trim();

                if (!identifier || !password) {
                    this.sendError('BlueSky credentials not configured. Go to Settings to add them.');
                    return;
                }

                await shareToBlueSky(identifier, password, { text: '', posts: thread });

            } else if (platform === 'mastodon') {
                const instance = (await this.context.secrets.get('mastodonInstance') || '').trim();
                const token = (await this.context.secrets.get('mastodonToken') || '').trim();

                if (!instance || !token) {
                    this.sendError('Mastodon credentials not configured. Go to Settings to add them.');
                    return;
                }

                await shareToMastodon(instance, token, { text: '', posts: thread });
            }

            this.sendSuccess(`Thread shared to ${platformConfig.name}!`);
            await this.composerDone(posts.flatMap(post => post.mediaFilePaths || []));
            void countPublishedPost(this.context);

        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.sendError(`Thread sharing failed: ${errorMessage}`);
        } finally {
            removeTempMedia(tempMediaPaths);
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Drafts Management
    // ─────────────────────────────────────────────────────────────────────────

    private async handleSaveLocalDraft(message: Message): Promise<void> {
        const draft = message.draft as Omit<Draft, 'id' | 'timestamp'>;
        if (!draft) {
            this.sendError('Draft data is required.');
            return;
        }

        // Guard: never save a remote draft as a new local copy
        if ((draft as Draft).isRemote) {
            this.sendError('Cannot save a remote draft locally. Use "Update" instead.');
            return;
        }

        // Upsert: if draftId is passed, update instead of creating a new draft
        const existingId = message.draftId as string | undefined;
        if (existingId) {
            const updated = this.draftsService.updateDraft(existingId, draft);
            if (updated) {
                this.sendInfo('Draft updated!');
                this.view.webview.postMessage({ command: 'draftSaved', draftId: updated.id });
            } else {
                this.sendError('Draft not found for update.');
            }
        } else {
            const saved = this.draftsService.saveDraft(draft);
            this.sendInfo('Draft saved locally!');
            this.view.webview.postMessage({ command: 'draftSaved', draftId: saved.id });
        }

        await this.handleListLocalDrafts();
    }

    private async handleUpdateLocalDraft(message: Message): Promise<void> {
        const draftId = message.draftId as string;
        const updates = message.draft as Partial<Draft>;

        if (!draftId || !updates) {
            this.sendError('Draft ID and update data are required.');
            return;
        }

        const updated = this.draftsService.updateDraft(draftId, updates);
        if (updated) {
            this.sendInfo('Draft updated!');
            this.view.webview.postMessage({ command: 'draftSaved', draftId: updated.id });
            await this.handleListLocalDrafts();
        } else {
            this.sendError('Draft not found.');
        }
    }

    private async handleListLocalDrafts(): Promise<void> {
        const drafts = this.draftsService.getDrafts();
        this.view.webview.postMessage({ command: 'draftsLoaded', drafts });
    }

    private async handleDeleteLocalDraft(message: Message): Promise<void> {
        const draftId = message.draftId as string;
        if (!draftId) {
            this.sendError('Draft ID is required.');
            return;
        }

        const existing = this.draftsService.getDraft(draftId);
        if (!existing) {
            this.sendError('Draft not found.');
            return;
        }

        this.draftsService.deleteDraft(draftId);
        this.sendInfo('Draft deleted.');
        await this.handleListLocalDrafts();
    }

    private async handleLoadLocalDraft(message: Message): Promise<void> {
        const draftId = message.draftId as string;
        if (!draftId) return;
        const draft = this.draftsService.getDraft(draftId);
        if (draft) {
            this.view.webview.postMessage({ command: 'draftLoaded', draft });
            this.sendInfo('Draft loaded!');

            // If it's an article draft, try to inject it into the active/visible Markdown editor
            if (draft.type === 'article') {
                const mdEditor = vscode.window.visibleTextEditors.find(e => e.document.languageId === 'markdown');
                if (mdEditor) {
                    let fm = '---\n';
                    const data = draft.data as BlogPost;
                    fm += `title: ${draft.title || data.title || 'Untitled'}\n`;
                    if (data.tags && data.tags.length > 0) {
                        fm += `tags: [${data.tags.join(', ')}]\n`;
                    }
                    fm += `published: ${data.status === 'published' ? 'true' : 'false'}\n`;
                    if (data.description) fm += `description: ${data.description}\n`;
                    if (data.coverImage) fm += `cover_image: ${data.coverImage}\n`;
                    if (data.canonicalUrl) fm += `canonical_url: ${data.canonicalUrl}\n`;
                    if (data.series) fm += `series: ${data.series}\n`;
                    fm += '---\n';
                    const postData = draft.data as { text?: string };
                    fm += data.bodyMarkdown || postData.text || '';

                    const doc = mdEditor.document;
                    const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));

                    mdEditor.edit(editBuilder => {
                        editBuilder.replace(fullRange, fm);
                    });
                }
            }
        } else {
            this.sendError('Draft not found.');
        }
    }

    private async handleFetchDevToDrafts(): Promise<void> {
        const devtoApiKey = await this.context.secrets.get('devtoApiKey') || '';
        if (!devtoApiKey) {
            this.sendError('Dev.to API Key not configured.');
            return;
        }

        try {
            const articles = await fetchDevToArticles(devtoApiKey);
            const draftsArr = articles.filter(a => !a.published).map(a => {
                const mapped: Draft = {
                    id: `devto_${a.id}`,
                    type: 'article',
                    timestamp: a.published_at || new Date().toISOString(),
                    platforms: ['devto'],
                    title: a.title,
                    isRemote: true,
                    remoteId: a.id?.toString(),
                    data: {
                        title: a.title,
                        bodyMarkdown: a.body_markdown || '',
                        tags: a.tags || [],
                        status: a.published ? 'published' : 'draft',
                        platformId: 'devto',
                        url: a.url,
                        canonicalUrl: a.canonical_url,
                        coverImage: a.cover_image,
                        description: a.description
                    } as BlogPost
                };
                return mapped;
            });

            this.view.webview.postMessage({
                command: 'remoteDraftsLoaded',
                platform: 'devto',
                drafts: draftsArr
            });
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.sendError(`Error fetching Dev.to drafts: ${errorMessage}`);
        }
    }

    private async handleUpdateDevToArticle(message: Message): Promise<void> {
        const devtoApiKey = await this.context.secrets.get('devtoApiKey') || '';
        if (!devtoApiKey) {
            this.sendError('Dev.to API Key not configured.');
            return;
        }

        const remoteId = message.remoteId as string;
        const data = message.data as Partial<BlogPost>;

        if (!remoteId || !data) return;

        try {
            const result = await updateDevToArticle(devtoApiKey, parseInt(remoteId, 10), {
                text: data.bodyMarkdown ?? '',
                title: data.title,
                tags: data.tags,
                published: data.status === 'published',
                description: data.description,
                coverImage: data.coverImage,
                canonicalUrl: data.canonicalUrl,
                series: data.series
            });

            this.sendSuccess(`Successfully updated article on Dev.to! URL: ${result.url}`);
            await this.handleFetchDevToDrafts();
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            this.sendError(`Error updating Dev.to article: ${errorMessage}`);
        }
    }

    private async handleResetBlogMarkdown(): Promise<void> {
        const mdEditor = vscode.window.visibleTextEditors.find(e => e.document.languageId === 'markdown');
        if (mdEditor) {
            const doc = mdEditor.document;
            const fullRange = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));

            const boilerplate = `---
title: add ur title
tags: [add, tags, max, 4]
published: false
description: add ur description
---
Start writing your article here...
`;

            mdEditor.edit(editBuilder => {
                editBuilder.replace(fullRange, boilerplate);
            });
            this.sendSuccess('Markdown boilerplate reset!');

            // Push empty state to frontend
            this.view.webview.postMessage({
                command: 'updateBlogFrontmatter',
                frontmatter: {
                    title: 'add ur title',
                    tags: ['add', 'tags', 'max', '4'],
                    published: false,
                    description: 'add ur description'
                }
            });
            this.view.webview.postMessage({
                command: 'updatePost',
                post: 'Start writing your article here...'
            });
        } else {
            this.sendError('No active markdown file found to reset.');
        }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Helpers
    // ─────────────────────────────────────────────────────────────────────────

    private sendSuccess(message: string): void {
        this.view.webview.postMessage({ command: 'status', status: message, type: 'success' });
    }

    private sendInfo(message: string): void {
        this.view.webview.postMessage({ command: 'status', status: message, type: 'info' });
    }

    private sendError(message: string): void {
        this.view.webview.postMessage({ command: 'status', status: redactSensitiveText(message), type: 'error' });
    }
}