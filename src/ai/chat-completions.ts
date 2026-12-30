import { AI_TIMEOUT_MS, GenerationError, requireGeneratedText } from './GenerationError';

interface Completion { choices?: { finish_reason?: string; message?: { content?: string | null } }[] }

/** One answer from an OpenAI-style chat API, with errors a user can act on. */
export async function chatCompletion(name: string, url: string, apiKey: string, body: object): Promise<string> {
    let response: Response;
    try {
        response = await fetch(url, {
            method: 'POST', signal: AbortSignal.timeout(AI_TIMEOUT_MS),
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
    } catch (error) {
        if (error instanceof Error && /Timeout|Abort/.test(error.name)) throw new Error(`${name} took too long to answer. Try again.`);
        throw new Error(`Could not reach ${name}. Check your internet connection.`);
    }
    if (!response.ok) throw new Error(await explain(name, response));
    const choice = (await response.json() as Completion).choices?.[0];
    if (choice?.finish_reason === 'length') throw new GenerationError(`${name} stopped before the text was complete.`, true);
    if (choice?.finish_reason && choice.finish_reason !== 'stop') throw new GenerationError(`${name} did not complete the text.`);
    return requireGeneratedText(choice?.message?.content);
}

async function explain(name: string, response: Response): Promise<string> {
    if (response.status === 401) return `${name} didn't accept the API key.`;
    if (response.status === 402) return `Your ${name} account doesn't have enough credit.`;
    if (response.status === 429) return `${name}'s rate limit was reached. Wait a moment, or choose another model.`;
    const said = await response.json().then(data => { const { error } = data as { error?: string | { message?: string } }; return typeof error === 'string' ? error : error?.message; }, () => undefined);
    return `${name} returned an error (${response.status}).${said ? ` ${name} said: ${said}` : ''}`;
}
