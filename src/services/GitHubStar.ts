import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Logger } from '../utils/Logger';

export const REPOSITORY_URL = 'https://github.com/kareem2099/DotShare';
export const STAR_KEY = 'dotshare.githubStar';
/** Asks after the third published post, and once more ten posts later unless the user answered. */
const FIRST_ASK = 3;
const ASK_AGAIN_AFTER = 10;

interface StarState { posts: number; askAt: number; askedBefore?: boolean; done?: boolean; }

function translate(context: vscode.ExtensionContext): (key: string) => string {
    const read = (language: string): Record<string, string> => {
        try { return JSON.parse(fs.readFileSync(path.join(context.extensionPath, 'media', 'locales', `${language}.json`), 'utf8')) as Record<string, string>; }
        catch { return {}; }
    };
    const english = read('en');
    const language = context.globalState.get<string>('dotshareLanguage');
    const chosen = language === 'ar' || language === 'ru' ? read(language) : english;
    return key => chosen[key] || english[key];
}

/**
 * Call after a post went out completely. Counts it on this computer and, at the right
 * moments, asks for a GitHub star. The button only opens the page. Never throws, and
 * callers don't wait for the answer.
 */
export async function countPublishedPost(context: vscode.ExtensionContext): Promise<void> {
    try {
        const saved = context.globalState.get<StarState>(STAR_KEY);
        if (saved?.done) return;
        const state: StarState = { ...(saved || { askAt: FIRST_ASK }), posts: (saved?.posts || 0) + 1 };
        const ask = state.posts >= state.askAt, last = ask && state.askedBefore === true;
        // Saved before asking, so closing the message or VS Code means "later", not "ask every time".
        await context.globalState.update(STAR_KEY, ask ? { posts: state.posts, askAt: state.posts + ASK_AGAIN_AFTER, askedBefore: true, ...(last && { done: true }) } : state);
        if (!ask) return;

        const text = translate(context);
        const star = text('starYes'), never = text('starNever');
        const answer = await vscode.window.showInformationMessage(text('starAsk').replace('{count}', String(state.posts)), star, ...(last ? [] : [text('starLater')]), never);
        if (answer !== star && answer !== never) return;
        await context.globalState.update(STAR_KEY, { ...state, done: true });
        if (answer === star) await vscode.env.openExternal(vscode.Uri.parse(REPOSITORY_URL));
    } catch (error) {
        Logger.warn('[GitHubStar] Could not ask for a star:', error instanceof Error ? error.message : String(error));
    }
}
