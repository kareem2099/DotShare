import { getPlatformConfig } from '../platforms/platform-config';
import { characterCount } from '../platforms/text-length';

/** The others show Markdown marks and code fences as plain characters. */
export const rendersMarkdown = (platform: string): boolean => platform === 'devto' || platform === 'discord';

export const canThread = (platform: string): boolean => !!getPlatformConfig(platform)?.supportsThreads;

/** The posts of a generated thread; a single post is one part. */
export const threadParts = (text: string): string[] => text.split(/-{2,}[ \t]*TWEET[ \t]*-{2,}/i).map(part => part.trim()).filter(Boolean);

/** Models often add Markdown even when told not to. */
export function plainText(text: string): string {
    return text
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_all, label: string, url: string) => label === url ? url : `${label}: ${url}`)
        .replace(/\*\*(?=\S)([^*\n]+?)(?<=\S)\*\*/g, '$1')
        .replace(/^ {0,3}#{1,6}[ \t]+/gm, '');
}

/** What is too long for the platform, or a thread that came back as one post. */
export function lengthIssues(text: string, platform: string, thread = false): string[] {
    const config = getPlatformConfig(platform);
    if (!config || platform === 'devto') return [];
    const parts = canThread(platform) ? threadParts(text) : [text];
    const issues = parts.flatMap((part, index) => {
        const count = characterCount(part, platform);
        return count > config.maxChars ? [`${parts.length > 1 ? `Post ${index + 1} of the thread` : 'The text'} is ${count} characters and ${config.name} allows ${config.maxChars}. Shorten it.`] : [];
    });
    if (thread && canThread(platform) && parts.length < 2) issues.push('The thread came back as one post. Separate its posts with "---TWEET---".');
    return issues;
}
