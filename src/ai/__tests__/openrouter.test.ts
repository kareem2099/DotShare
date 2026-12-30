import { generateCustomContent, getAvailableModels } from '../openrouter';
import { generateThumbnail, getImageModels } from '../images';
import { redactSensitiveText } from '../../security/redaction';

const originalFetch = global.fetch;
const fetched = jest.fn();
beforeEach(() => { fetched.mockReset(); global.fetch = fetched; });
afterAll(() => { global.fetch = originalFetch; });
const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
/** The model lists are public; only `key` refuses a wrong key. */
const lists = (data: unknown[], key: object = answer({ data: {} })) => fetched.mockImplementation(async (url: string) => url.endsWith('/key') ? key : answer({ data }));
const sent = () => { const [url, request] = fetched.mock.calls[fetched.mock.calls.length - 1]; return { url, request, body: JSON.parse(request.body) }; };
const options = { model: 'a/b', maxTokens: 6000 };

const image = (id: string, created: number, can: object = {}) => ({ id, created, supported_parameters: { aspect_ratio: { values: ['1:1', '16:9', '9:16'] }, ...can } });

it('lists text models with the general routers first, and nothing for a wrong key', async () => {
    const model = (id: string, output = 'text') => ({ id, architecture: { output_modalities: [output] } });
    const all = [model('z/new'), model('~z/latest'), model('a/old:free'), model('z/new:batch'), model('z/new:tee'), model('openrouter/fusion'), model('openrouter/auto'), model('x/draw', 'image')];
    lists(all);
    expect(await getAvailableModels('key')).toEqual(['openrouter/auto', 'a/old:free', 'z/new']);
    lists(all, answer({ error: { code: 401, message: 'User not found.' } }, 401));
    expect(await getAvailableModels('wrong')).toEqual([]);
    await expect(getImageModels('openrouter', 'wrong')).rejects.toThrow("didn't accept the API key");
});

it('writes text, and spots an unfinished, empty or failed answer', async () => {
    fetched.mockResolvedValueOnce(answer({ choices: [{ finish_reason: 'stop', message: { content: ' Done ' } }] }));
    expect(await generateCustomContent('key', 'prompt', options)).toBe('Done');
    expect(sent()).toMatchObject({ url: 'https://openrouter.ai/api/v1/chat/completions', body: { model: 'a/b', max_tokens: 6000 }, request: { headers: { Authorization: 'Bearer key' } } });
    fetched.mockResolvedValueOnce(answer({ choices: [{ finish_reason: 'length', message: { content: 'Part' } }] }));
    await expect(generateCustomContent('key', 'prompt', options)).rejects.toMatchObject({ retryWithMoreTokens: true });
    fetched.mockResolvedValueOnce(answer({ choices: [] }));
    await expect(generateCustomContent('key', 'prompt', options)).rejects.toThrow('returned no text');
    fetched.mockResolvedValueOnce(answer({ choices: [{ finish_reason: 'error', error: { message: 'Overloaded' }, message: { content: 'Part' } }] }));
    await expect(generateCustomContent('key', 'prompt', options)).rejects.toThrow('Overloaded');
    fetched.mockResolvedValueOnce(answer({ error: { code: 502, message: 'Provider down' } }));
    await expect(generateCustomContent('key', 'prompt', options)).rejects.toThrow('Provider down');
});

it('offers only models that make a YouTube-shaped picture from text', async () => {
    lists([image('acme/new', 9), image('google/old', 1), image('openai/mid', 5), image('acme/vector', 8, { output_format: { values: ['svg'] } }),
        image('acme/edit', 8, { input_references: { min: 1 } }), image('acme/square', 8, { aspect_ratio: { values: ['1:1'] } }), { id: 'acme/unknown', created: 8 }]);
    expect(await getImageModels('openrouter', 'key')).toEqual(['openai/mid', 'google/old', 'acme/new']);
});

it('asks for the smallest useful size, says the cost, and pays once', async () => {
    lists([image('acme/full', 2, { resolution: { values: ['1K', '4K'] }, quality: { values: ['low', 'medium'] }, output_format: { values: ['png', 'jpeg'] } }), image('acme/plain', 1, { resolution: { values: ['2K'] } })]);
    await getImageModels('openrouter', 'key');
    fetched.mockReset(); fetched.mockResolvedValue(answer({ data: [{ b64_json: 'img', media_type: 'image/jpeg' }], usage: { cost: 0.034 } }));
    expect(await generateThumbnail('openrouter', 'key', 'acme/full', { title: 'Demo' })).toEqual({ base64: 'img', type: 'image/jpeg', cost: 0.034 });
    expect(sent()).toMatchObject({ url: 'https://openrouter.ai/api/v1/images', body: { model: 'acme/full', aspect_ratio: '16:9', resolution: '1K', quality: 'medium', output_format: 'jpeg' } });
    await generateThumbnail('openrouter', 'key', 'acme/plain', { title: 'Demo', vertical: true });
    expect(sent().body).toEqual({ model: 'acme/plain', prompt: expect.stringContaining('vertical 9:16'), aspect_ratio: '9:16' });
    expect(fetched).toHaveBeenCalledTimes(2);
    fetched.mockResolvedValue(answer({ data: [] }));
    await expect(generateThumbnail('openrouter', 'key', 'acme/full', { title: 'Demo' })).rejects.toThrow('returned no image');
    fetched.mockReset(); fetched.mockRejectedValue(new TypeError('fetch failed'));
    await expect(generateThumbnail('openrouter', 'key', 'acme/full', { title: 'Demo' })).rejects.toThrow('Could not reach OpenRouter');
    expect(fetched).toHaveBeenCalledTimes(1);
});

it.each([
    [402, {}, 'enough credit'], [402, { limit_source: 'openrouter_key_limit' }, 'spending limit'], [402, { limit_source: 'openrouter_in_flight_budget' }, 'Wait a moment'],
    [403, { reasons: ['violence'] }, 'declined'], [429, {}, 'rate limit'], [404, {}, 'raw reason'],
])('explains a %s refusal %j', async (code, metadata, message) => {
    fetched.mockResolvedValue(answer({ error: { code, message: 'raw reason', metadata } }, code));
    await expect(generateThumbnail('openrouter', 'key', 'a/b', { title: 'Demo' })).rejects.toThrow(message);
});

it('hides OpenRouter keys and Google\'s newer keys', () => {
    for (const key of [`sk-or-v1-${'a1'.repeat(32)}`, `AQ.${'Ab8_-'.repeat(8)}`]) expect(redactSensitiveText(`failed with ${key}.`)).not.toContain(key.slice(8, 24));
});
