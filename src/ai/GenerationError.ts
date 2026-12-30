/** Models that think first need minutes for a long article. */
export const AI_TIMEOUT_MS = 240_000;

export class GenerationError extends Error {
    public constructor(message: string, public readonly retryWithMoreTokens = false) {
        super(message);
        this.name = 'GenerationError';
    }
}

export function requireGeneratedText(text: string | undefined | null): string {
    const content = text?.trim();
    if (!content) throw new GenerationError('The AI provider returned no text. Try again or select another model.');
    return content;
}

/** The providers' libraries can put the raw JSON answer in the message; show only what it says. */
export function readableError(text: string): string {
    for (let depth = 0; depth < 3; depth++) {
        const said = /"message"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(text)?.[1];
        if (!said) break;
        try { text = JSON.parse(said) as string; } catch { break; }
    }
    return text.trim();
}
