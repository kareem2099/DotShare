import { ReleaseGenerationRequest } from '../../types/dotshare-ai';
import { GenerationError, readableError } from '../GenerationError';
import { lengthIssues, plainText, threadParts } from '../platform-text';
import { ReleasePromptBuilder } from '../prompts/ReleasePromptBuilder';
import { validateReleaseContent } from '../ReleaseContentValidator';
import { ReleaseGenerationService } from '../ReleaseGenerationService';

const repo = 'https://github.com/example/project';
const request: ReleaseGenerationRequest = {
    context: { projectName: 'Example', scope: 'release', changelogNotes: ['Faster start.'] },
    targetPlatforms: ['x'], tone: 'professional', language: 'en', ctaLinks: [{ id: 'r', label: 'Repository', url: repo, source: 'repository' }]
};
const LONG = 'word '.repeat(80).trim();

it('removes Markdown that a plain-text platform would show, and nothing else', () => {
    expect(plainText(`## News\n**Bold** and [code](${repo}), src/**/*.ts and test/**/*.js #tag\n#tag`))
        .toBe(`News\nBold and code: ${repo}, src/**/*.ts and test/**/*.js #tag\n#tag`);
});

it('measures every post the way its platform does', () => {
    expect(lengthIssues('a'.repeat(280), 'x')).toEqual([]);
    expect(lengthIssues(`${'a'.repeat(250)} https://example.com/${'b'.repeat(100)}`, 'x')).toEqual([]);
    expect(lengthIssues(`${'a'.repeat(250)} https://example.com/${'b'.repeat(100)}`, 'bluesky')[0]).toContain('Bluesky allows 300');
    expect(lengthIssues(`short\n---TWEET---\n${LONG}`, 'bluesky')[0]).toContain('Post 2 of the thread');
    expect(lengthIssues('a'.repeat(2001), 'discord')).toHaveLength(1);
    expect(lengthIssues('one post', 'mastodon', true)[0]).toContain('came back as one post');
    expect(lengthIssues('one post', 'linkedin', true)).toEqual([]);
    expect(threadParts('a\n--- tweet ---\nb')).toEqual(['a', 'b']);
});

it('asks for a thread on every platform that has them', () => {
    for (const platform of ['x', 'bluesky', 'mastodon'] as const) {
        expect(ReleasePromptBuilder.buildPrompt({ ...request, threadMode: true }, platform)).toContain('---TWEET---');
        expect(ReleasePromptBuilder.buildPrompt(request, platform)).not.toContain('---TWEET---');
    }
    expect(ReleasePromptBuilder.buildPrompt({ ...request, includeHashtags: false }, 'bluesky')).not.toMatch(/include 2-3 relevant/i);
    expect(ReleasePromptBuilder.buildPrompt(request, 'telegram')).toContain('Plain text only');
    expect(ReleasePromptBuilder.buildPrompt(request, 'discord')).not.toContain('Plain text only');
});

it('accepts a selected link in a sentence, and one the user wrote in the topic', () => {
    const errors = (text: string, more = {}) => validateReleaseContent(text, { ...request, ...more }, 'telegram').errors;
    for (const text of [`Try ${repo}!`, `جربه: ${repo}، وقولي رأيك`, `See **${repo}**`, `[${repo}](${repo})`, `${repo}/`]) expect(errors(text)).toEqual([]);
    expect(errors(`${repo}-other`)).toHaveLength(1);
    expect(errors(`${repo}?utm=1`)).toHaveLength(1);
    expect(errors('See https://example.com/demo.')).toHaveLength(1);
    expect(errors('See https://example.com/demo.', { customPrompt: 'Mention https://example.com/demo, please' })).toEqual([]);
});

it('allows an internal-sounding term only when the project itself uses it', () => {
    expect(validateReleaseContent('Better project context.', request, 'x').errors).toHaveLength(1);
    expect(validateReleaseContent('Better project context.', { ...request, context: { ...request.context, changelogNotes: ['Project context reads tags.'] } }, 'x').errors).toEqual([]);
});

it('repairs a text that is too long, and keeps the first one when the repair is no better', async () => {
    const shorter = jest.fn().mockResolvedValueOnce(LONG).mockResolvedValueOnce('Short.');
    await expect(ReleaseGenerationService.generate(request, 'x', shorter)).resolves.toEqual({ text: 'Short.', warnings: [] });
    expect(shorter.mock.calls[1][0]).toContain('Shorten it');
    for (const second of [() => Promise.reject(new GenerationError('offline')), () => Promise.resolve('See https://fake.example.com')]) {
        const generate = jest.fn().mockResolvedValueOnce(LONG).mockImplementationOnce(second);
        const result = await ReleaseGenerationService.generate(request, 'x', generate);
        expect(result.text).toBe(LONG);
        expect(result.warnings[0]).toContain('allows 280');
    }
});

it('leaves room for models that think before they write', async () => {
    const generate = jest.fn().mockResolvedValue('Short.');
    await ReleaseGenerationService.generate(request, 'x', generate);
    expect(generate.mock.calls[0][1]).toBeGreaterThanOrEqual(6000);
});

it('shows what a provider said instead of its raw answer', () => {
    const inner = JSON.stringify({ error: { code: 400, message: 'API key not valid.' } });
    expect(readableError(JSON.stringify({ error: { message: inner } }))).toBe('API key not valid.');
    expect(readableError(`400 ${inner}`)).toBe('API key not valid.');
    expect(readableError('Request timed out.')).toBe('Request timed out.');
});
