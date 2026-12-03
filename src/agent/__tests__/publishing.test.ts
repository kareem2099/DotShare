import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { setImmediate } from 'timers';
import { AccountStore } from '../accounts';
import { AgentPublisher } from '../publisher';
import { characterCount, splitThread } from '../preview';
import { OperationJournal, fingerprint, fingerprints, matchesFingerprint } from '../journal';
import { CREDENTIAL_FIELDS, Platform } from '../schema';
import { fetchInstanceLimits } from '../../platforms/mastodon';
import { markNotSent } from '../../platforms/delivery';

jest.mock('@napi-rs/keyring', () => ({ Entry: jest.fn() }));
jest.mock('../../platforms/mastodon', () => ({
    ...jest.requireActual('../../platforms/mastodon'),
    fetchInstanceLimits: jest.fn().mockResolvedValue({ maxChars: 500, maxMedia: 4 }),
}));

let home: string;
let media: string;
let values: Map<string, string>;
let accounts: AccountStore;
beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-agent-test-'));
    media = path.join(home, 'images'); fs.mkdirSync(media);
    values = new Map();
    accounts = new AccountStore(home, { get: key => values.get(key), set: (key, value) => { values.set(key, value); }, delete: key => { values.delete(key); } });
    jest.mocked(fetchInstanceLimits).mockResolvedValue({ maxChars: 500, maxMedia: 4 });
});
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); jest.restoreAllMocks(); });

function add(platform: Platform, id = platform): void {
    const credentials = Object.fromEntries(CREDENTIAL_FIELDS[platform].map(field => [field, `private-${platform}-${field}`]));
    if (platform === 'mastodon') credentials.instance = 'https://social.example';
    if (platform === 'telegram') { credentials.botToken = '123456:private_token'; credentials.chatId = '@example'; }
    if (platform === 'discord') credentials.webhookUrl = 'https://discord.com/api/webhooks/123456/private_webhook';
    accounts.add({ id, name: `My ${id}`, platform, credentials });
}
const png = (): string => {
    const file = path.join(media, 'image.png');
    fs.writeFileSync(file, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]));
    return file;
};
const publisher = (adapter = jest.fn(async (_target, _credentials, _input, report) => { report({ id: 'post-1', url: 'https://social.example/post-1' }); })) => new AgentPublisher(accounts, adapter, [media]);

it('keeps credentials in the keyring and lists metadata without reading secrets', () => {
    add('bluesky', 'personal'); add('bluesky', 'work');
    const file = fs.readFileSync(path.join(home, 'accounts.json'), 'utf8');
    expect(file).not.toContain('private-');
    expect(file).not.toContain('credentials');
    expect(fs.statSync(path.join(home, 'accounts.json')).mode & 0o777).toBe(0o600);
    const locked = new AccountStore(home, { get: () => { throw new Error('Locked'); }, set: jest.fn(), delete: jest.fn() });
    expect(locked.list()).toHaveLength(2);
    expect(() => locked.credentials('personal')).toThrow('Locked');
});
it('does not advertise accounts when secure storage fails', () => {
    const locked = new AccountStore(home, { get: () => undefined, set: () => { throw new Error('Locked'); }, delete: jest.fn() });
    expect(() => locked.add({ id: 'x', name: 'X', platform: 'x', credentials: { accessToken: 'secret' } })).toThrow('Locked');
    expect(locked.list()).toEqual([]);
});
it('rejects invalid destinations and changing an account platform', () => {
    add('x', 'personal');
    expect(() => accounts.add({ id: 'personal', name: 'Other', platform: 'devto', credentials: { apiKey: 'secret' } })).toThrow('cannot change platform');
    for (const webhookUrl of ['https://evil.example/api/webhooks/123/secret', 'http://discord.com/api/webhooks/123/secret', 'https://discord.com/api/webhooks/123/secret?wait=false']) {
        expect(() => accounts.add({ id: 'discord', name: 'Discord', platform: 'discord', credentials: { webhookUrl } })).toThrow();
    }
});
it('revokes local access when an account is removed', () => {
    add('x'); accounts.remove('x');
    expect(accounts.list()).toEqual([]);
    expect(values.has('agent:x')).toBe(false);
    expect(() => accounts.credentials('x')).toThrow('not configured');
});
it('previews all seven platforms without publishing or leaking credentials', async () => {
    const platforms = ['linkedin', 'telegram', 'x', 'discord', 'bluesky', 'mastodon', 'devto'] as Platform[];
    platforms.forEach(platform => add(platform));
    const p = publisher();
    const preview = await p.planner.preview({ accountIds: platforms, text: 'Hello developer world!', article: { title: 'A release' } });
    expect(preview.valid).toBe(true);
    expect(preview.targets).toHaveLength(7);
    expect(JSON.stringify(preview)).not.toContain('private-');
    expect(p.journal.list()).toEqual([]);
});
it('supports different content on different accounts without mutating the request', async () => {
    add('x'); add('linkedin');
    const input = { accountIds: ['x', 'linkedin'], text: 'Short', overrides: { linkedin: { text: 'Long professional variant' } } };
    const before = JSON.stringify(input);
    const preview = await publisher().planner.preview(input);
    expect(preview.targets.map(target => target.posts[0].text)).toEqual(['Short', 'Long professional variant']);
    expect(JSON.stringify(input)).toBe(before);
});
it('allows an account-specific thread to replace common single-post text', async () => {
    add('x'); add('linkedin');
    const preview = await publisher().planner.preview({
        accountIds: ['x', 'linkedin'], text: 'Common announcement',
        overrides: { x: { posts: [{ text: 'First part' }, { text: 'Second part' }] } },
    });
    expect(preview.valid).toBe(true);
    expect(preview.targets[0].posts).toHaveLength(2);
    expect(preview.targets[1].posts[0].text).toBe('Common announcement');
});
it('splits Arabic, emoji, newlines, long words and URLs into bounded threads', () => {
    for (const platform of ['x', 'mastodon'] as Platform[]) {
        const text = 'أهلا 👨‍👩‍👧‍👦\n'.repeat(100) + 'x'.repeat(800) + ' https://example.com/' + 'a'.repeat(800);
        const parts = splitThread(text, platform, 300);
        expect(parts.length).toBeGreaterThan(1);
        expect(parts.every(part => characterCount(part, platform) <= 300)).toBe(true);
        expect(parts.join(' ')).toContain(`https://example.com/${'a'.repeat(800)}`);
    }
});
it('counts short and long URLs as 23 characters for X and Mastodon', () => {
    expect(characterCount('https://x.co', 'x')).toBe(23);
    expect(characterCount('https://example.com/long/path', 'mastodon')).toBe(23);
});
it('does not produce empty thread parts from long whitespace', async () => {
    add('x');
    expect(splitThread(' '.repeat(2000), 'x', 280)).toEqual(['']);
    const text = `Hello${'\n'.repeat(1000)}world`;
    expect(splitThread(text, 'x', 280).every(part => part.replace(/\s*\(\d+\/\d+\)$/, '').trim())).toBe(true);
    expect((await publisher().planner.preview({ accountIds: ['x'], text: ' '.repeat(2000), autoSplit: true })).valid).toBe(false);
});
it('uses live Mastodon character and attachment limits', async () => {
    add('mastodon');
    jest.mocked(fetchInstanceLimits).mockResolvedValue({ maxChars: 1000, maxMedia: 1 });
    const preview = await publisher().planner.preview({ accountIds: ['mastodon'], text: 'a'.repeat(800) });
    expect(preview.valid).toBe(true);
    expect(preview.targets[0].characterLimit).toBe(1000);
    const bad = await publisher().planner.preview({ accountIds: ['mastodon'], text: 'Hello', media: [png(), png()] });
    expect(bad.valid).toBe(false);
});
it('keeps images on the first automatic thread part and supports explicit thread media', async () => {
    add('bluesky'); const image = png();
    const preview = await publisher().planner.preview({ accountIds: ['bluesky'], text: 'a'.repeat(700), autoSplit: true, media: [image] });
    expect(preview.valid).toBe(true);
    expect(preview.targets[0].posts.map(part => part.media.length)).toEqual([1, 0, 0]);
    const explicit = await publisher().planner.preview({ accountIds: ['bluesky'], posts: [{ text: 'First' }, { text: 'Second', media: [image] }] });
    expect(explicit.valid).toBe(true);
    expect(explicit.targets[0].posts[1].media).toEqual([image]);
});
it('rejects long posts without autoSplit, unsupported threads and conflicting content', async () => {
    add('x'); add('linkedin');
    for (const input of [
        { accountIds: ['x'], text: 'x'.repeat(281) },
        { accountIds: ['linkedin'], posts: [{ text: 'Thread' }] },
        { accountIds: ['x'], text: 'Mixed', posts: [{ text: 'Thread' }] },
        { accountIds: ['x', 'x'], text: 'Duplicate' },
        { accountIds: ['x'], text: 'Hi', overrides: { other: { text: 'Oops' } } },
    ]) expect((await publisher().planner.preview(input)).valid).toBe(false);
});
it('rejects missing media, symlink escapes, unsupported bytes, oversized images and social URLs', async () => {
    add('bluesky');
    const outside = path.join(home, 'outside.png'); fs.copyFileSync(png(), outside);
    const symlink = path.join(media, 'symlink.png'); fs.symlinkSync(outside, symlink);
    const fake = path.join(media, 'fake.png'); fs.writeFileSync(fake, '<html>not an image</html>');
    const huge = path.join(media, 'huge.png'); fs.writeFileSync(huge, Buffer.alloc(1000001));
    for (const ref of [path.join(media, 'missing.png'), outside, symlink, fake, huge, 'https://example.com/image.png']) {
        expect((await publisher().planner.preview({ accountIds: ['bluesky'], text: 'Media', media: [ref] })).valid).toBe(false);
    }
});
it('disables local images unless DOTSHARE_MEDIA_ROOTS lists absolute directories', async () => {
    add('bluesky');
    const image = png();
    const previous = process.env.DOTSHARE_MEDIA_ROOTS;
    try {
        delete process.env.DOTSHARE_MEDIA_ROOTS;
        const unset = await new AgentPublisher(accounts).planner.preview({ accountIds: ['bluesky'], text: 'Media', media: [image] });
        expect(unset.errors.join()).toContain('Set DOTSHARE_MEDIA_ROOTS');
        // Text-only posts keep working without the setting.
        expect((await new AgentPublisher(accounts).planner.preview({ accountIds: ['bluesky'], text: 'Text only' })).valid).toBe(true);

        process.env.DOTSHARE_MEDIA_ROOTS = 'images';
        const relative = await new AgentPublisher(accounts).planner.preview({ accountIds: ['bluesky'], text: 'Media', media: [image] });
        expect(relative.errors.join()).toContain('absolute paths');

        process.env.DOTSHARE_MEDIA_ROOTS = media;
        expect((await new AgentPublisher(accounts).planner.preview({ accountIds: ['bluesky'], text: 'Media', media: [image] })).valid).toBe(true);
    } finally {
        if (previous === undefined) delete process.env.DOTSHARE_MEDIA_ROOTS; else process.env.DOTSHARE_MEDIA_ROOTS = previous;
    }
});
it('requires Dev.to article metadata and public HTTPS image references', async () => {
    add('devto');
    expect((await publisher().planner.preview({ accountIds: ['devto'], text: 'Body' })).valid).toBe(false);
    expect((await publisher().planner.preview({ accountIds: ['devto'], text: 'Body', article: { title: 'Title' }, media: [png()] })).valid).toBe(false);
    expect((await publisher().planner.preview({ accountIds: ['devto'], text: 'Body', article: { title: 'Title' }, media: ['https://cdn.example/image.png'] })).valid).toBe(true);
});
it('uses the Telegram media caption limit before any network request', async () => {
    add('telegram');
    expect((await publisher().planner.preview({ accountIds: ['telegram'], text: 'a'.repeat(1025), media: [png()] })).valid).toBe(false);
});
it('publishes once and recovers the same result after a process restart', async () => {
    add('x'); const adapter = jest.fn(async (_target, _credentials, _input, report) => report({ id: '123', url: 'https://x.com/i/status/123' }));
    const p = publisher(adapter);
    const input = { requestId: 'release-1', accountIds: ['x'], text: 'Launch' };
    expect((await p.publish(input)).operation.status).toBe('completed');
    const replay = await new AgentPublisher(accounts, adapter, [media]).publish(input);
    expect(replay.replayed).toBe(true);
    expect(replay.operation.results[0].receipts[0].id).toBe('123');
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(p.journal.list())).not.toContain('private-x-accessToken');
});
it('claims the request atomically when concurrent agents publish it', async () => {
    add('x');
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const adapter = jest.fn(async (_target, _credentials, _input, report) => { await barrier; report({ id: '123' }); });
    const p = publisher(adapter); const input = { requestId: 'concurrent', accountIds: ['x'], text: 'Launch' };
    const first = p.publish(input);
    await new Promise(resolve => setImmediate(resolve));
    const second = await publisher(adapter).publish(input);
    expect(second.replayed).toBe(true);
    expect(second.operation.status).toBe('running');
    release(); await first;
    expect(adapter).toHaveBeenCalledTimes(1);
});
it('records partial thread receipts and never resends an uncertain request', async () => {
    add('x');
    const adapter = jest.fn(async (_target, _credentials, _input, report) => { report({ id: 'first' }); throw new Error('Timed out with private-x-accessToken'); });
    const p = publisher(adapter); const input = { requestId: 'partial', accountIds: ['x'], text: 'Launch' };
    const first = await p.publish(input);
    expect(first.operation.status).toBe('needs_review');
    expect(first.operation.results[0].receipts).toEqual([{ id: 'first' }]);
    expect(first.operation.results[0].error).toContain('[REDACTED]');
    expect((await p.publish(input)).replayed).toBe(true);
    expect(adapter).toHaveBeenCalledTimes(1);
    await expect(p.publish({ ...input, text: 'Different' })).rejects.toThrow('different content');
});
it('does not treat a missing receipt as publishing success', async () => {
    add('x');
    const result = await publisher(jest.fn(async () => undefined)).publish({ requestId: 'no-receipt', accountIds: ['x'], text: 'Hello' });
    expect(result.operation.status).toBe('needs_review');
});
it('stops after a recorded receipt on cancellation and skips remaining accounts', async () => {
    add('x'); add('bluesky');
    const controller = new AbortController();
    const adapter = jest.fn(async (_target, _credentials, _input, report) => {
        controller.abort(); report({ id: 'already-published' });
    });
    const result = await publisher(adapter).publish({ requestId: 'cancelled', accountIds: ['x', 'bluesky'], text: 'Hello' }, controller.signal);
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(result.operation.results[0].receipts).toEqual([{ id: 'already-published' }]);
    expect(result.operation.results[1].status).toBe('cancelled');
    expect(result.operation.status).toBe('needs_review');
});
it('preflights every account and image before publishing to any account', async () => {
    add('x'); add('bluesky'); values.delete('agent:bluesky');
    const adapter = jest.fn(); const p = publisher(adapter);
    await expect(p.publish({ requestId: 'preflight', accountIds: ['x', 'bluesky'], text: 'Hello' })).rejects.toThrow('Credentials unavailable');
    expect(adapter).not.toHaveBeenCalled();
    expect(p.journal.list()).toEqual([]);
});
it('canonicalizes JSON key order, rejects conflicting IDs and fails closed on corrupt journals', () => {
    expect(fingerprint({ a: 1, b: 2 })).toBe(fingerprint({ b: 2, a: 1 }));
    const journal = new OperationJournal(home, accounts.files);
    journal.begin('one', 'hash', 'publish');
    expect(journal.begin('one', 'hash', 'publish').replayed).toBe(true);
    expect(() => journal.begin('one', 'hash', 'schedule')).toThrow('different content');
    expect(() => journal.get('../escape')).toThrow();
    fs.writeFileSync(path.join(home, 'operations', 'one.json'), '');
    expect(() => journal.get('one')).toThrow('unreadable');
    expect(() => journal.begin('one', 'hash', 'publish')).toThrow('unreadable');
});
it('lists readable operations when one record is damaged', () => {
    const journal = new OperationJournal(home, accounts.files);
    journal.begin('good', 'hash-good', 'publish');
    journal.begin('bad', 'hash-bad', 'publish');
    fs.writeFileSync(path.join(home, 'operations', 'bad.json'), '{"truncated"');
    const listed = journal.list();
    expect(listed).toHaveLength(2);
    expect(listed[0]).toMatchObject({ requestId: 'good', fingerprint: 'hash-good' });
    expect(listed[1]).toMatchObject({ requestId: 'bad', unreadable: true });
});
it('orders fingerprint keys by code point and still accepts records hashed with localeCompare', () => {
    // localeCompare puts "personal" before "Work"; code-point order puts "Work" first.
    const value = { overrides: { Work: { text: 'a' }, personal: { text: 'b' } } };
    const { current, legacy } = fingerprints(value);
    expect(current).toBe(fingerprint({ overrides: { personal: { text: 'b' }, Work: { text: 'a' } } }));
    expect(current).not.toBe(legacy);
    expect(matchesFingerprint(legacy, value)).toBe(true);
    expect(matchesFingerprint(fingerprint({ other: true }), value)).toBe(false);

    const journal = new OperationJournal(home, accounts.files);
    journal.begin('legacy', legacy, 'publish');
    expect(journal.begin('legacy', fingerprints(value), 'publish').replayed).toBe(true);
    expect(() => journal.begin('legacy', fingerprints({ changed: true }), 'publish')).toThrow('different content');
});
it('looks up relative image paths inside the media roots, not the working directory', async () => {
    add('bluesky');
    png();
    const preview = await publisher().planner.preview({ accountIds: ['bluesky'], text: 'Media', media: ['image.png'] });
    expect(preview.valid).toBe(true);
    expect(preview.targets[0].posts[0].media[0]).toBe(fs.realpathSync(path.join(media, 'image.png')));
    const missing = await publisher().planner.preview({ accountIds: ['bluesky'], text: 'Media', media: ['missing.png'] });
    expect(missing.errors.join()).toContain('not found in DOTSHARE_MEDIA_ROOTS');
    fs.writeFileSync(path.join(home, 'outside.png'), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]));
    const escape = await publisher().planner.preview({ accountIds: ['bluesky'], text: 'Media', media: ['../outside.png'] });
    expect(escape.errors.join()).toContain('outside DOTSHARE_MEDIA_ROOTS');
});
it('carries a LinkedIn first comment into the plan and ignores it elsewhere', async () => {
    add('linkedin'); add('x');
    const preview = await publisher().planner.preview({ accountIds: ['linkedin', 'x'], text: 'New article out', firstComment: 'Read it: https://dev.to/example' });
    expect(preview.valid).toBe(true);
    expect(preview.targets.find(target => target.platform === 'linkedin')?.firstComment).toBe('Read it: https://dev.to/example');
    expect(preview.targets.find(target => target.platform === 'x')).not.toHaveProperty('firstComment');
    expect(preview.warnings.join()).toContain('x: firstComment is only posted on LinkedIn');

    const perAccount = await publisher().planner.preview({ accountIds: ['linkedin'], text: 'Post', firstComment: 'Shared', overrides: { linkedin: { firstComment: 'Account specific' } } });
    expect(perAccount.targets[0].firstComment).toBe('Account specific');
    expect(() => publisher().planner.preview({ accountIds: ['linkedin'], text: 'Post', firstComment: 'x'.repeat(1251) })).rejects.toThrow();
});
it('publishes the first comment through the LinkedIn adapter', async () => {
    add('linkedin');
    const adapter = jest.fn(async (target, _credentials, _input, report) => { report({ id: 'post' }); if (target.firstComment) report({ id: 'comment' }); });
    const result = await publisher(adapter).publish({ requestId: 'linkedin-first-comment', accountIds: ['linkedin'], text: 'Post', firstComment: 'Link here' });
    expect(adapter.mock.calls[0][0].firstComment).toBe('Link here');
    expect(result.operation.results[0].receipts.map(receipt => receipt.id)).toEqual(['post', 'comment']);
});

describe('saved footers', () => {
    it('adds the footer to the end of the last post, counts it, and publishes exactly what was previewed', async () => {
        add('x'); add('bluesky'); add('linkedin');
        accounts.setFooter('x', '#FreeRave'); accounts.setFooter('bluesky', 'Made with DotShare');
        const preview = await publisher().planner.preview({ accountIds: ['x', 'bluesky', 'linkedin'], text: 'New release' });
        expect(preview.targets.map(target => target.posts[0].text)).toEqual(['New release\n\n#FreeRave', 'New release\n\nMade with DotShare', 'New release']);
        expect(preview.targets[0].posts[0].characters).toBe('New release\n\n#FreeRave'.length);
        expect(preview.warnings.join()).toContain("x: the account's saved footer was added");
        const adapter = jest.fn(async (_target, _credentials, _input, report) => { report({ id: 'post' }); });
        await publisher(adapter).publish({ requestId: 'footer-publish', accountIds: ['x'], text: 'New release' });
        expect(adapter.mock.calls[0][0].posts[0].text).toBe('New release\n\n#FreeRave');
    });
    it('puts it on the last part of a thread, after an automatic split, and only once', async () => {
        add('x'); accounts.setFooter('x', '#FreeRave');
        const thread = await publisher().planner.preview({ accountIds: ['x'], posts: [{ text: 'One' }, { text: 'Two' }] });
        expect(thread.targets[0].posts.map(post => post.text)).toEqual(['One', 'Two\n\n#FreeRave']);
        expect(thread.warnings.join()).toContain('to the last post');
        const split = await publisher().planner.preview({ accountIds: ['x'], text: 'word '.repeat(80), autoSplit: true });
        const parts = split.targets[0].posts.map(post => post.text);
        expect(parts.length).toBeGreaterThan(1);
        expect(parts.filter(text => text.includes('#FreeRave'))).toHaveLength(1);
        expect(parts[parts.length - 1]).toMatch(/#FreeRave \(\d+\/\d+\)$/);
        const already = await publisher().planner.preview({ accountIds: ['x'], text: 'Out now #FreeRave' });
        expect(already.targets[0].posts[0].text).toBe('Out now #FreeRave');
    });
    it('can be left out per post, never touches Dev.to articles, and rejects an oversized result', async () => {
        add('x'); add('devto'); accounts.setFooter('x', '#FreeRave'); accounts.setFooter('devto', 'Signature');
        const off = await publisher().planner.preview({ accountIds: ['x'], text: 'Plain', addFooter: false });
        expect(off.targets[0].posts[0].text).toBe('Plain');
        const article = await publisher().planner.preview({ accountIds: ['devto'], text: 'Body', article: { title: 'Title' } });
        expect(article.targets[0].posts[0].text).toBe('Body');
        const full = await publisher().planner.preview({ accountIds: ['x'], text: 'a'.repeat(275) });
        expect(full.valid).toBe(false);
    });
    it('survives reconnecting the account and can be cleared', () => {
        add('x'); accounts.setFooter('x', '  #FreeRave  ');
        expect(accounts.get('x').footer).toBe('#FreeRave');
        add('x');
        expect(accounts.get('x').footer).toBe('#FreeRave');
        expect(accounts.setFooter('x', undefined)).not.toHaveProperty('footer');
        expect(() => accounts.setFooter('x', 'x'.repeat(501))).toThrow();
        expect(() => accounts.setFooter('x', '   ')).toThrow();
    });
});
describe('failures that provably sent nothing', () => {
    const offline = (): Error => markNotSent(Object.assign(new Error('getaddrinfo ENOTFOUND social.example'), { code: 'ENOTFOUND', syscall: 'getaddrinfo' }));
    const dropped = (): Error => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET', syscall: 'read' });

    it('marks the request failed, explains it, and retries it with the same request ID', async () => {
        add('mastodon');
        const adapter = jest.fn()
            .mockImplementationOnce(async () => { throw offline(); })
            .mockImplementationOnce(async (_target, _credentials, _input, report) => { report({ id: 'post-1' }); });
        const p = publisher(adapter); const input = { requestId: 'offline-1', accountIds: ['mastodon'], text: 'Hello' };
        const first = await p.publish(input);
        expect(first.operation.status).toBe('failed');
        expect(first.operation.results[0]).toMatchObject({ status: 'not_sent', receipts: [] });
        expect(first.operation.results[0].error).toMatch(/^Nothing was posted: the server name could not be looked up/);
        expect(first.operation.results[0].error).toContain('same request ID');
        const retry = await p.publish(input);
        expect(retry.replayed).toBe(false);
        expect(retry.operation.status).toBe('completed');
        expect(retry.operation.results[0]).toMatchObject({ status: 'published', receipts: [{ id: 'post-1' }] });
        expect(retry.operation.results[0].error).toBeUndefined();
        expect(adapter).toHaveBeenCalledTimes(2);
        // Done now: the same ID only replays.
        expect((await p.publish(input)).replayed).toBe(true);
        expect(adapter).toHaveBeenCalledTimes(2);
    });

    it('refuses to retry when the posts would come out differently, e.g. a new footer', async () => {
        add('mastodon');
        const adapter = jest.fn()
            .mockImplementationOnce(async () => { throw offline(); })
            .mockImplementationOnce(async (_target, _credentials, _input, report) => { report({ id: 'post-1' }); });
        const p = publisher(adapter); const input = { requestId: 'offline-footer', accountIds: ['mastodon'], text: 'Hello' };
        expect((await p.publish(input)).operation.status).toBe('failed');
        accounts.setFooter('mastodon', '#FreeRave');
        await expect(p.publish(input)).rejects.toThrow('changed since it failed');
        expect(adapter).toHaveBeenCalledTimes(1);
        expect(p.journal.get('offline-footer')?.status).toBe('failed');
        accounts.setFooter('mastodon', undefined);
        expect((await p.publish(input)).operation.status).toBe('completed');
        expect(adapter.mock.calls[1][0].posts[0].text).toBe('Hello');
    });

    it('continues a thread from the part that was not sent', async () => {
        add('mastodon');
        const adapter = jest.fn()
            .mockImplementationOnce(async (_target, _credentials, _input, report) => { report({ id: 'part-1' }); throw offline(); })
            .mockImplementationOnce(async (_target, _credentials, _input, report) => { report({ id: 'part-2' }); });
        const p = publisher(adapter);
        const input = { requestId: 'thread-1', accountIds: ['mastodon'], posts: [{ text: 'One', media: [] }, { text: 'Two', media: [] }] };
        const first = await p.publish(input);
        expect(first.operation.status).toBe('failed');
        expect(first.operation.results[0].error).toMatch(/^1 of 2 posts were published; the rest weren't sent/);
        const retry = await p.publish(input);
        expect(adapter.mock.calls[1][4]).toEqual([{ id: 'part-1' }]);
        expect(retry.operation.results[0]).toMatchObject({ status: 'published', receipts: [{ id: 'part-1' }, { id: 'part-2' }] });
    });

    it('retries only the accounts that failed', async () => {
        add('mastodon'); add('discord');
        const adapter = jest.fn(async (target: { platform: string }, _credentials, _input, report: (receipt: { id: string }) => void) => {
            if (target.platform === 'discord' && adapter.mock.calls.length < 3) throw offline();
            report({ id: `${target.platform}-1` });
        });
        const p = publisher(adapter as never); const input = { requestId: 'two-accounts', accountIds: ['mastodon', 'discord'], text: 'Hello' };
        expect((await p.publish(input)).operation.status).toBe('failed');
        const retry = await p.publish(input);
        expect(retry.operation.status).toBe('completed');
        expect(adapter.mock.calls.map(call => call[0].platform)).toEqual(['mastodon', 'discord', 'discord']);
    });

    it('keeps anything that may have been posted in review, and never resends it', async () => {
        add('mastodon');
        const adapter = jest.fn(async () => { throw dropped(); });
        const p = publisher(adapter); const input = { requestId: 'dropped', accountIds: ['mastodon'], text: 'Hello' };
        const first = await p.publish(input);
        expect(first.operation.status).toBe('needs_review');
        expect(first.operation.results[0].status).toBe('uncertain');
        expect(first.operation.results[0].error).toContain('It may have been posted');
        expect((await p.publish(input)).replayed).toBe(true);
        expect(adapter).toHaveBeenCalledTimes(1);
    });

    it('does not resume where the platform cannot continue what was posted', async () => {
        add('telegram'); add('bluesky');
        // Telegram sent one of several images: its messages can't be continued.
        const telegram = await publisher(jest.fn(async (_target, _credentials, _input, report) => { report({ id: 'message-1' }); throw offline(); }))
            .publish({ requestId: 'telegram-partial', accountIds: ['telegram'], text: 'Hello' });
        expect(telegram.operation.status).toBe('needs_review');
        // A Bluesky reply needs the earlier post's cid.
        const thread = { posts: [{ text: 'One', media: [] }, { text: 'Two', media: [] }] };
        const withoutCid = await publisher(jest.fn(async (_target, _credentials, _input, report) => { report({ id: 'at://one', uri: 'at://one' }); throw offline(); }))
            .publish({ requestId: 'bluesky-old', accountIds: ['bluesky'], ...thread });
        expect(withoutCid.operation.status).toBe('needs_review');
        const withCid = await publisher(jest.fn(async (_target, _credentials, _input, report) => { report({ id: 'at://one', uri: 'at://one', cid: 'cid-1' }); throw offline(); }))
            .publish({ requestId: 'bluesky-new', accountIds: ['bluesky'], ...thread });
        expect(withCid.operation.status).toBe('failed');
    });

    it('lets only one process retry a failed request', () => {
        add('mastodon');
        const journal = new OperationJournal(home, accounts.files);
        const hash = fingerprints({ request: 'retry-once' });
        const claim = journal.begin('retry-once', hash, 'publish', [{ accountId: 'mastodon', platform: 'mastodon', status: 'pending', receipts: [] }]);
        claim.operation.results[0].status = 'not_sent'; claim.operation.status = 'failed'; journal.save(claim.operation);
        const first = journal.reopen('retry-once', hash, 'publish');
        expect(first.replayed).toBe(false);
        expect(first.operation.results[0].status).toBe('pending');
        expect(journal.reopen('retry-once', hash, 'publish').replayed).toBe(true);
        expect(() => journal.reopen('retry-once', fingerprints({ other: true }), 'publish')).toThrow('different content');
    });
});
