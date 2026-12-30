// Conservative code-point counting for Bluesky; X uses documented weighted ranges.
// Emoji sequences can be over-counted, so a check never promises an oversized post.
export function characterCount(text: string, platform: string): number {
    if (platform === 'x' || platform === 'mastodon') {
        text = text.replace(/https?:\/\/[^\s]+/giu, 'x'.repeat(23));
    }
    // YouTube limits the description in bytes.
    if (platform === 'youtube') return Buffer.byteLength(text);
    if (platform !== 'x') return platform === 'bluesky' ? [...text].length : text.length;
    return [...text].reduce((count, char) => {
        const point = char.codePointAt(0)!;
        return count + (point <= 0x10ff || (point >= 0x2000 && point <= 0x200d) || (point >= 0x2010 && point <= 0x201f) || (point >= 0x2032 && point <= 0x2037) ? 1 : 2);
    }, 0);
}
