import { YOUTUBE_TAGS_MAX, YOUTUBE_TITLE_MAX, youTubeTagsLength } from '../platforms/youtube';
import { parseFrontMatter } from '../utils/frontmatter-parser';

/** Splits generated text into the fields YouTube has, within its limits. Fields the AI left out are empty. */
export function youTubeFields(text: string): { title: string; tags: string[]; description: string } {
    // Some models wrap the whole answer in a code fence.
    const { frontmatter, body } = parseFrontMatter(text.trim().replace(/^```\w*\r?\n(---[\s\S]*?)\r?\n```$/, '$1'));
    const clean = (value = ''): string => value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
    let title = clean(frontmatter.title);
    if (title.length > YOUTUBE_TITLE_MAX) {
        const cut = title.slice(0, YOUTUBE_TITLE_MAX + 1);
        title = (cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut.slice(0, YOUTUBE_TITLE_MAX)).trim();
    }
    const tags: string[] = [];
    for (const raw of frontmatter.tags ?? []) {
        const tag = clean(raw).replace(/^#+/, '').trim();
        if (tag && !tags.some(other => other.toLowerCase() === tag.toLowerCase()) && youTubeTagsLength([...tags, tag]) <= YOUTUBE_TAGS_MAX) tags.push(tag);
    }
    return { title, tags, description: body.trim() };
}
