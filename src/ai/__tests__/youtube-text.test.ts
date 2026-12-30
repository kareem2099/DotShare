import type { ReleaseGenerationRequest } from '../../types/dotshare-ai';
import { youTubeTagsLength } from '../../platforms/youtube';
import { ReleasePromptBuilder } from '../prompts/ReleasePromptBuilder';
import { ReleaseGenerationService } from '../ReleaseGenerationService';
import { youTubeFields } from '../youtube-text';

const request: ReleaseGenerationRequest = {
    context: { projectName: 'Example', recentCommits: [] }, targetPlatforms: ['youtube'], tone: 'professional', language: 'en', includeHashtags: true,
};
const answer = '---\ntitle: "Example 2: faster search"\ntags: vscode extension, #TypeScript, typescript\n---\n\nSearch is faster.\n\n#Example';

it('asks for a title, tags and description', () => {
    const prompt = ReleasePromptBuilder.buildPrompt(request, 'youtube');
    expect(prompt).toContain('title: <');
    expect(prompt).toContain('tags: <');
});

it('splits an answer into the video\'s fields', () => {
    const fields = { title: 'Example 2: faster search', tags: ['vscode extension', 'TypeScript'], description: 'Search is faster.\n\n#Example' };
    expect(youTubeFields(answer)).toEqual(fields);
    expect(youTubeFields(`\`\`\`yaml\n${answer}\n\`\`\``)).toEqual(fields);
});

it('keeps the fields within YouTube\'s limits', () => {
    const tags = Array.from({ length: 60 }, (_, i) => `long search term ${i}`);
    const fields = youTubeFields(`---\ntitle: <b>${'word '.repeat(40)}\ntags: ${tags.join(', ')}\n---\nText`);
    expect(fields.title.length).toBeLessThanOrEqual(100);
    expect(fields.title).toMatch(/^bword .*word$/);
    expect(youTubeTagsLength(fields.tags)).toBeLessThanOrEqual(500);
    expect(fields.tags.length).toBeGreaterThan(10);
});

it('tries once more for a missing title, and still keeps the description', async () => {
    const generate = jest.fn().mockResolvedValue('Only a description.');
    const result = await ReleaseGenerationService.generate(request, 'youtube', generate);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(youTubeFields(result.text)).toEqual({ title: '', tags: [], description: 'Only a description.' });
    expect(result.warnings).toHaveLength(2);
    expect((await ReleaseGenerationService.generate(request, 'youtube', jest.fn().mockResolvedValue(answer))).warnings).toEqual([]);
});
