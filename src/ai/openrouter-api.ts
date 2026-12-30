/** One key for many providers' models: https://openrouter.ai/docs */
const API = 'https://openrouter.ai/api/v1/';

interface Failure { error?: { code?: number; message?: string; metadata?: { reasons?: string[]; limit_source?: string } } }

/** GET, or POST when there is a body. OpenRouter can also report an error inside a 200. */
export async function openRouter<T>(path: string, apiKey: string, timeout: number, body?: object): Promise<T> {
    let response: Response, data: (T & Failure) | undefined;
    try {
        response = await fetch(API + path, {
            method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(timeout),
            headers: { Authorization: `Bearer ${apiKey}`, ...(body && { 'Content-Type': 'application/json' }) },
            ...(body && { body: JSON.stringify(body) }),
        });
        data = await response.json().catch(error => { if (error instanceof SyntaxError) return undefined; throw error; }) as T & Failure;
    } catch (error) {
        if (error instanceof Error && /Timeout|Abort/.test(error.name)) throw new Error('OpenRouter took too long to answer. Try again.');
        throw new Error('Could not reach OpenRouter. Check your internet connection.');
    }
    if (!response.ok || data?.error) throw new Error(explain(data?.error?.code || response.status, data?.error));
    if (!data) throw new Error('OpenRouter sent an answer DotShare could not read. Try again.');
    return data;
}

function explain(code: number, error: Failure['error']): string {
    const said = error?.message ? ` OpenRouter said: ${error.message}` : '';
    if (code === 401) return 'OpenRouter didn\'t accept the API key.';
    if (code === 402) return error?.metadata?.limit_source === 'openrouter_in_flight_budget' ? 'OpenRouter is still finishing your other requests. Wait a moment and try again.'
        : error?.metadata?.limit_source === 'openrouter_key_limit' ? 'This OpenRouter key has reached its spending limit. Raise it at openrouter.ai/settings/keys.'
            : 'Your OpenRouter account doesn\'t have enough credit for this. Add credit at openrouter.ai/settings/credits, or choose a free model.';
    if (code === 403) return error?.metadata?.reasons?.length ? 'OpenRouter declined this request. Try describing it differently.' : `OpenRouter refused this request.${said}`;
    if (code === 429) return 'OpenRouter\'s rate limit was reached. Wait a moment, or choose another model.';
    return `OpenRouter returned an error (${code}).${said}`;
}

/** The model lists are public, so only this shows whether the key works. */
export async function checkOpenRouterKey(apiKey: string): Promise<void> { await openRouter('key', apiKey, 30_000); }
