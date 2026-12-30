import { GoogleGenAI } from '@google/genai';
import OpenAI from 'openai';
import { generateThumbnail, getImageModels, thumbnailPrompt } from '../images';

jest.mock('@google/genai', () => ({ GoogleGenAI: jest.fn() }));
jest.mock('openai', () => ({ __esModule: true, default: jest.fn() }));

const google = jest.fn(), images = jest.fn(), list = jest.fn();
beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(GoogleGenAI).mockImplementation(() => ({ models: { generateContent: google } }) as never);
    jest.mocked(OpenAI).mockImplementation(() => ({ images: { generate: images }, models: { list } }) as never);
});
afterEach(() => jest.restoreAllMocks());
const idea = { title: 'Demo', description: 'About it', idea: 'a rocket', text: 'Post everywhere' };

it('lists only image models, newest first', async () => {
    const model = (name: string, method = 'generateContent') => ({ name: `models/${name}`, supportedGenerationMethods: [method] });
    const fetched = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ models: [model('gemini-2.5-flash-image'), model('gemini-3.1-flash'), model('gemini-nano-banana-3'), model('gemini-3.1-flash-image'), model('imagen-4', 'predict')] }) } as never);
    expect(await getImageModels('gemini', 'key')).toEqual(['gemini-nano-banana-3', 'gemini-3.1-flash-image', 'gemini-2.5-flash-image']);
    expect(String(fetched.mock.calls[0][0])).not.toContain('key=');
    list.mockResolvedValue({ data: ['gpt-6', 'gpt-image-1', 'gpt-image-2.5-flare', 'gpt-image-2.5-flare-2026-09-08'].map(id => ({ id })) });
    expect(await getImageModels('openai', 'key')).toEqual(['gpt-image-2.5-flare', 'gpt-image-1']);
});

it('describes the video, and asks for text only when the user wants some', () => {
    const prompt = thumbnailPrompt(idea);
    for (const part of ['Demo', 'About it', 'a rocket', '"Post everywhere"']) expect(prompt).toContain(part);
    expect(thumbnailPrompt({ title: 'Demo' })).toContain('Put no text on it');
});

it('makes a landscape image with Gemini, skipping its drafts', async () => {
    google.mockResolvedValue({ candidates: [{ content: { parts: [{ text: 'Here' }, { thought: true, inlineData: { data: 'draft' } }, { inlineData: { data: 'final', mimeType: 'image/jpeg' } }] } }] });
    expect(await generateThumbnail('gemini', 'key', 'm', idea)).toEqual({ base64: 'final', type: 'image/jpeg' });
    expect(google.mock.calls[0][0].config.imageConfig).toEqual({ aspectRatio: '16:9' });
    google.mockResolvedValue({ candidates: [{ content: { parts: [{ text: 'No' }] } }] });
    await expect(generateThumbnail('gemini', 'key', 'm', idea)).rejects.toThrow('returned no image');
});

it('makes one with OpenAI in a size the model has, and never pays twice', async () => {
    images.mockResolvedValue({ data: [{ b64_json: 'img' }] });
    expect(await generateThumbnail('openai', 'key', 'gpt-image-2.5-flare', idea)).toEqual({ base64: 'img', type: 'image/jpeg' });
    await generateThumbnail('openai', 'key', 'gpt-image-1.5', idea);
    expect(images.mock.calls.map(([request]) => request.size)).toEqual(['1536x864', '1536x1024']);
    expect(jest.mocked(OpenAI).mock.calls[0][0]).toMatchObject({ maxRetries: 0 });
});

it('makes a vertical one for a Short', async () => {
    google.mockResolvedValue({ candidates: [{ content: { parts: [{ inlineData: { data: 'v' } }] } }] }); images.mockResolvedValue({ data: [{ b64_json: 'v' }] });
    await generateThumbnail('gemini', 'key', 'm', { ...idea, vertical: true });
    expect(google.mock.calls[0][0]).toMatchObject({ config: { imageConfig: { aspectRatio: '9:16' } }, contents: expect.stringContaining('vertical 9:16') });
    for (const model of ['gpt-image-2.5-flare', 'gpt-image-1']) await generateThumbnail('openai', 'key', model, { ...idea, vertical: true });
    expect(images.mock.calls.map(([request]) => request.size)).toEqual(['864x1536', '1024x1536']);
});

it.each([
    ['gemini', { status: 429 }, 'free tier'], ['gemini', { status: 402 }, 'used up'], ['openai', { status: 401 }, "didn't accept"],
    ['openai', { status: 429, code: 'insufficient_quota' }, 'no credit'], ['openai', { status: 400, code: 'moderation_blocked' }, 'declined'],
] as const)('explains a %s refusal %j', async (provider, details, message) => {
    const error = Object.assign(new Error('raw'), details);
    google.mockRejectedValue(error); images.mockRejectedValue(error);
    await expect(generateThumbnail(provider, 'key', 'm', idea)).rejects.toThrow(message);
});
