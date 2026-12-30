import axios from 'axios';
import { AI_LINES, aiLabelMethod, disclose } from '../ai-disclosure';
import { shareToDevTo } from '../devto';

jest.mock('axios');
jest.mock('../../utils/Logger', () => ({ Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

it('uses a platform\'s own label only where it fits, and a line everywhere else', () => {
    const methods = (platform: string) => (['assisted', 'media', 'generated'] as const).flatMap(type => [aiLabelMethod(platform, type, true), aiLabelMethod(platform, type, false)]);
    for (const platform of ['x', 'youtube']) expect(methods(platform)).toEqual(['text', 'text', 'label', undefined, 'label', 'text']);
    expect(methods('devto')).toEqual(Array(6).fill('label'));
    for (const platform of ['linkedin', 'bluesky', 'mastodon', 'telegram', 'discord']) expect(methods(platform)).toEqual(['text', 'text', 'text', undefined, 'text', 'text']);
});

it('adds the line once, to the last part', () => {
    const parts = [{ text: 'One', media: ['a.png'] }, { text: 'Two' }];
    const first = disclose('mastodon', 'media', parts);
    expect(first.parts.map(part => part.text)).toEqual(['One', `Two\n\n${AI_LINES.media}`]);
    expect(disclose('mastodon', 'media', first.parts).parts).toEqual(first.parts);
    expect(disclose('mastodon', undefined, parts)).toEqual({ parts });
    expect(disclose('telegram', 'generated', [{ text: '', media: ['a.png'] }]).parts[0].text).toBe(AI_LINES.generated);
});

it('sends Dev.to its own level, and nothing when the user has not said', async () => {
    const post = jest.mocked(axios.post).mockResolvedValue({ data: { id: 1, url: 'https://dev.to/a' } });
    await shareToDevTo('key', { text: 'Body', title: 'T', aiDisclosure: 'generated' });
    await shareToDevTo('key', { text: 'Body', title: 'T', aiDisclosure: 'assisted' });
    await shareToDevTo('key', { text: 'Body', title: 'T' });
    expect(post.mock.calls.map(([, body]) => (body as { article: Record<string, unknown> }).article.ai_disclosure_level)).toEqual(['fully_autonomous', 'some_ai', undefined]);
});
