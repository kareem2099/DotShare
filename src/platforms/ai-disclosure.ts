/**
 * Telling readers that AI was used in a post.
 *
 * The user says what AI did, once. Each platform gets it the way it supports:
 * its own label where the API has one that fits, otherwise a short line at the end
 * of the post. Verified in December 2026:
 * - X: `made_with_ai`, for posts with AI-generated media;
 * - YouTube: `status.containsSyntheticMedia`;
 * - Dev.to: `ai_disclosure_level`;
 * - LinkedIn, Bluesky, Mastodon, Telegram and Discord have no field for it.
 *
 * ⚠️ No Node or VS Code APIs here: the composer uses this file too.
 */
export const AI_DISCLOSURES = ['assisted', 'media', 'generated'] as const;
/** `assisted`: AI helped write it. `media`: it has AI-made images, video or voice. `generated`: AI made it. */
export type AiDisclosure = typeof AI_DISCLOSURES[number];

export const AI_LINES: Record<AiDisclosure, string> = {
    assisted: 'Written with AI assistance.',
    media: 'Includes AI-generated media.',
    generated: 'Made with AI.',
};

/** `label`: the platform's own AI label. `text`: a line in the post. */
export type AiLabelMethod = 'label' | 'text';

/** How this platform says it; undefined when there is nothing to say (AI media on a post without media). */
export function aiLabelMethod(platform: string, disclosure: AiDisclosure, hasMedia: boolean): AiLabelMethod | undefined {
    if (platform === 'devto') return 'label';
    if (disclosure === 'media' && !hasMedia) return undefined;
    // Both labels are about the media, so they don't fit text that AI only helped write.
    if ((platform === 'x' || platform === 'youtube') && disclosure !== 'assisted' && hasMedia) return 'label';
    return 'text';
}

export function withAiLine(text: string, disclosure: AiDisclosure): string {
    const line = AI_LINES[disclosure];
    if (text.includes(line)) return text;
    return text.trim() ? `${text.trimEnd()}\n\n${line}` : line;
}

/** Dev.to's own levels. */
export const devToAiLevel = (disclosure: AiDisclosure): 'some_ai' | 'fully_autonomous' => disclosure === 'generated' ? 'fully_autonomous' : 'some_ai';

export const isAiDisclosure = (value: unknown): value is AiDisclosure => (AI_DISCLOSURES as readonly unknown[]).includes(value);

/** Applies a disclosure to a post's parts: a line on the last one, or `label` for the adapter to set. */
export function disclose<T extends { text: string; media?: string[] }>(platform: string, disclosure: AiDisclosure | undefined, parts: T[]): { parts: T[]; method?: AiLabelMethod } {
    if (!disclosure || !parts.length) return { parts };
    const method = aiLabelMethod(platform, disclosure, parts.some(part => part.media?.length));
    if (method !== 'text' || parts.some(part => part.text.includes(AI_LINES[disclosure]))) return { parts, method };
    return { method, parts: parts.map((part, i) => i === parts.length - 1 ? { ...part, text: withAiLine(part.text, disclosure) } : part) };
}
