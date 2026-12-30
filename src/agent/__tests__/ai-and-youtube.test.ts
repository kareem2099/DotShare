import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AccountStore } from '../accounts';
import { AgentPublisher, PublishAdapter, publishTarget } from '../publisher';
import { AgentDrafts } from '../drafts';
import { AgentTemplates } from '../templates';
import { accountFingerprint } from '../publication-seal';
import { uploadToYouTube } from '../../platforms/youtube';
import { shareToX } from '../../platforms/x';
import { signInToYouTube } from '../../platforms/youtube-auth';
import { connectAccount } from '../connect';
import { accountPlaylists } from '../playlists';
import axios from 'axios';

jest.mock('@napi-rs/keyring', () => ({ Entry: jest.fn() }));
jest.mock('../../platforms/youtube', () => ({ ...jest.requireActual('../../platforms/youtube'), uploadToYouTube: jest.fn() }));
jest.mock('../../platforms/x', () => ({ shareToX: jest.fn() }));
jest.mock('../../platforms/youtube-auth', () => ({ ...jest.requireActual('../../platforms/youtube-auth'), signInToYouTube: jest.fn() }));

const CLIENT = '1-a.apps.googleusercontent.com';
let home: string, media: string, accounts: AccountStore, publisher: AgentPublisher, drafts: AgentDrafts;
const adapter: jest.MockedFunction<PublishAdapter> = jest.fn(async (target, _credentials, _input, report) => { report({ id: `${target.accountId}-1` }); });
beforeEach(() => {
    jest.clearAllMocks();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-ai-')); media = path.join(home, 'media'); fs.mkdirSync(media);
    const values = new Map<string, string>();
    accounts = new AccountStore(home, { get: key => values.get(key), set: (key, value) => { values.set(key, value); }, delete: key => { values.delete(key); } });
    accounts.add({ id: 'x', name: 'X', platform: 'x', credentials: { accessToken: 'x-token' } });
    accounts.add({ id: 'sky', name: 'Bluesky', platform: 'bluesky', credentials: { identifier: 'me.bsky.social', password: 'app-pass' } });
    accounts.add({ id: 'dev', name: 'Dev.to', platform: 'devto', credentials: { apiKey: 'dev-key' } });
    accounts.add({ id: 'yt', name: 'YouTube', platform: 'youtube', credentials: { refreshToken: 'yt-refresh', clientId: CLIENT, accessToken: 'yt-access', expiresAt: '1', connectionId: 'c1' } });
    accounts.youTubeRefresher = jest.fn(async () => ({ accessToken: 'yt-new', expiresAt: Math.floor(Date.now() / 1000) + 3600 }));
    publisher = new AgentPublisher(accounts, adapter, [media]);
    drafts = new AgentDrafts(publisher);
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
const png = () => { const file = path.join(media, 'a.png'); fs.writeFileSync(file, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])); return file; };
const mp4 = () => { const file = path.join(media, 'a.mp4'); fs.writeFileSync(file, Buffer.from('\0\0\0\x18ftypisom')); return file; };
const preview = (input: Record<string, unknown>) => publisher.planner.preview(input);

describe('AI disclosure', () => {
    it('plans a label or a line for each account, counts the line, and lets one account differ', async () => {
        const plan = await preview({ accountIds: ['x', 'sky'], text: 'Hi', media: [png()], aiDisclosure: 'media' });
        expect(plan.errors).toEqual([]);
        expect(plan.targets.map(target => [target.posts[0].text, target.aiDisclosure])).toEqual([
            ['Hi', { type: 'media', as: 'label' }], ['Hi\n\nIncludes AI-generated media.', { type: 'media', as: 'text' }]]);
        expect(plan.warnings.join('\n')).toContain('Bluesky has no AI label');
        const full = await preview({ accountIds: ['sky'], text: 'a'.repeat(295), aiDisclosure: 'generated' });
        expect(full.errors[0]).toContain('limit is 300');
        const own = await preview({ accountIds: ['x', 'sky'], text: 'Hi', aiDisclosure: 'assisted', overrides: { sky: { aiDisclosure: 'none' } } });
        expect(own.targets.map(target => target.posts[0].text)).toEqual(['Hi\n\nWritten with AI assistance.', 'Hi']);
        const bare = await preview({ accountIds: ['x'], text: 'Hi', aiDisclosure: 'media' });
        expect(bare.targets[0].aiDisclosure).toBeUndefined();
        expect(bare.warnings.join('\n')).toContain('this post has no media');
    });

    it('puts the line at the end of a thread, after the footer', async () => {
        accounts.setFooter('sky', '#dotshare');
        const plan = await preview({ accountIds: ['sky'], posts: [{ text: 'One' }, { text: 'Two' }], aiDisclosure: 'generated' });
        expect(plan.targets[0].posts.map(post => post.text)).toEqual(['One', 'Two\n\n#dotshare\n\nMade with AI.']);
    });

    it('is kept in drafts, can be cleared, and stops a schedule that would lose X\'s label', async () => {
        let draft = drafts.create({ content: { accountIds: ['x'], text: 'Hi', media: [png()], aiDisclosure: 'generated' } });
        draft = await drafts.preview({ draftId: draft.id, expectedRevision: draft.revision });
        await expect(drafts.schedule({ draftId: draft.id, expectedRevision: draft.revision, previewId: draft.preview!.id, requestId: 's1', scheduledAt: new Date(Date.now() + 3600_000).toISOString() })).rejects.toThrow("can't carry X / Twitter's AI label");
        const cleared = drafts.update({ draftId: draft.id, expectedRevision: draft.revision, patch: { aiDisclosure: null } });
        expect(cleared.content.aiDisclosure).toBeUndefined();
    });

    it('reaches X as its own label', async () => {
        const target = (await preview({ accountIds: ['x'], text: 'Hi', media: [png()], aiDisclosure: 'generated' })).targets[0];
        await publishTarget(target, { accessToken: 't' }, { requestId: 'r' } as never, jest.fn(), []);
        expect(jest.mocked(shareToX).mock.calls[0][2]).toMatchObject({ aiMedia: true });
    });
});

describe('YouTube', () => {
    const post = (extra: Record<string, unknown> = {}) => ({ accountIds: ['yt'], text: 'About it', media: [mp4()], video: { title: 'Demo', madeForKids: false }, ...extra });

    it('needs a title and exactly one video, and warns that uploads stay private', async () => {
        const plan = await preview(post());
        expect(plan.errors).toEqual([]);
        expect(plan.warnings.join('\n')).toContain('only you can watch it');
        expect(plan.warnings.join('\n')).toContain('becomes a Short');
        expect(plan.warnings.join('\n')).toContain('Community Guidelines');
        // YouTube counts bytes: 2501 Arabic letters are too many.
        expect((await preview(post({ text: 'م'.repeat(2500) }))).errors).toEqual([]);
        expect((await preview(post({ text: 'م'.repeat(2501) }))).errors[0]).toContain('5002 bytes');
        expect((await preview(post({ video: undefined }))).errors[0]).toContain('video.title');
        expect((await preview(post({ media: [] }))).errors[0]).toContain('exactly one video');
        expect((await preview(post({ media: [png()] }))).errors[0]).toContain('not images');
        expect((await preview(post({ text: 'a < b' }))).errors[0]).toContain("can't contain < or >");
        await expect(preview(post({ video: { title: 'x'.repeat(101) } }))).rejects.toThrow();
    });

    it('publishes a draft with a fresh token that does not invalidate the preview', async () => {
        let draft = drafts.create({ content: post({ aiDisclosure: 'media' }) });
        draft = await drafts.preview({ draftId: draft.id, expectedRevision: draft.revision });
        expect(draft.preview!.plan.targets[0].aiDisclosure).toEqual({ type: 'media', as: 'label' });
        const before = accountFingerprint(accounts, 'yt', accounts.credentials('yt'));
        const result = await drafts.publish({ draftId: draft.id, expectedRevision: draft.revision, previewId: draft.preview!.id, requestId: 'yt-1' });
        expect(result.draft.status).toBe('Published');
        expect(adapter.mock.calls[0][1].accessToken).toBe('yt-new');
        expect(accountFingerprint(accounts, 'yt', accounts.credentials('yt'))).toBe(before);
    });

    it('passes the description, the details and the AI label to the upload', async () => {
        const target = (await preview(post({ aiDisclosure: 'generated' }))).targets[0];
        await publishTarget(target, accounts.credentials('yt'), { requestId: 'r', video: { title: 'Demo', tags: [], privacy: 'unlisted', madeForKids: false, notifySubscribers: true } } as never, jest.fn(), []);
        expect(jest.mocked(uploadToYouTube).mock.calls[0][1]).toMatchObject({ title: 'Demo', description: 'About it', privacy: 'unlisted', madeForKids: false, syntheticMedia: true, file: target.posts[0].media[0] });
    });

    it('finishes a video whose tool call was cancelled once it is up', async () => {
        const controller = new AbortController(); let finished = false;
        adapter.mockImplementationOnce(async (_t, _c, _i, report) => { controller.abort(); report({ id: 'v' }); finished = true; });
        const result = await publisher.publish({ ...post(), requestId: 'yt-slow' }, controller.signal);
        expect(finished).toBe(true);
        expect(result.operation.status).toBe('completed');
    });

    it('seals the thumbnail with the preview and uploads that copy', async () => {
        const cover = png();
        const prepare = async () => {
            const draft = drafts.create({ content: post({ video: { title: 'Demo', madeForKids: false, thumbnail: 'a.png' } }) });
            return drafts.preview({ draftId: draft.id, expectedRevision: draft.revision });
        };
        let draft = await prepare();
        expect(draft.preview!.plan.targets[0].thumbnail).toBe(fs.realpathSync(cover));
        let staged = '';
        adapter.mockImplementationOnce(async (target, _c, _i, report) => { staged = target.thumbnail!; expect(fs.existsSync(staged)).toBe(true); report({ id: 'v' }); });
        await drafts.publish({ draftId: draft.id, expectedRevision: draft.revision, previewId: draft.preview!.id, requestId: 'yt-cover' });
        expect(staged).not.toBe(fs.realpathSync(cover));

        draft = await prepare();
        fs.appendFileSync(cover, 'changed');
        await expect(drafts.publish({ draftId: draft.id, expectedRevision: draft.revision, previewId: draft.preview!.id, requestId: 'yt-cover-2' })).rejects.toThrow('changed after preview');
    });

    it('takes a thumbnail only from the media folders, and only an image', async () => {
        const outside = path.join(home, 'secret.png'); fs.copyFileSync(png(), outside);
        const errors = async (video: Record<string, unknown>) => (await preview(post({ video: { title: 'Demo', madeForKids: false, ...video } }))).errors.join();
        expect(await errors({ thumbnail: outside })).toContain('outside DOTSHARE_MEDIA_ROOTS');
        expect(await errors({ thumbnail: mp4() })).toContain('JPEG or PNG');
    });

    it('keeps a warning about the thumbnail in the saved receipt', async () => {
        adapter.mockImplementationOnce(async (_t, _c, _i, report) => { const receipt = { id: 'v', warnings: undefined as string[] | undefined }; report(receipt); receipt.warnings = ['The thumbnail wasn\'t set']; });
        const { operation } = await publisher.publish({ ...post(), requestId: 'yt-warn' });
        expect(operation.status).toBe('completed');
        expect(publisher.journal.get('yt-warn')!.results[0].receipts).toEqual([{ id: 'v', warnings: ['The thumbnail wasn\'t set'] }]);
    });

    it('uses playlists only after the user allowed them', async () => {
        const wanted = (video: Record<string, unknown>) => preview(post({ video: { title: 'Demo', madeForKids: false, ...video } }));
        expect((await wanted({ playlistId: 'PL1' })).errors[0]).toContain('accounts connect yt --platform youtube --playlists');
        await expect(accountPlaylists(accounts, 'yt')).rejects.toThrow('--playlists');
        await expect(accountPlaylists(accounts, 'x')).rejects.toThrow("isn't a YouTube account");

        jest.mocked(signInToYouTube).mockResolvedValue({ token: { accessToken: 'a1', refreshToken: 'r1', expiresAt: 4_000_000_000 }, client: { id: CLIENT }, playlists: true });
        await connectAccount(accounts, { id: 'yt', platform: 'youtube', open: false, playlists: true });
        expect((await wanted({ newPlaylist: 'Demos' })).errors).toEqual([]);
        expect((await wanted({ playlistId: 'PL1', newPlaylist: 'Demos' })).errors[0]).toContain('not both');
        jest.spyOn(axios, 'get').mockResolvedValueOnce({ data: { items: [{ id: 'PL1', snippet: { title: 'Demos' } }] } });
        expect(await accountPlaylists(accounts, 'yt')).toMatchObject([{ id: 'PL1', title: 'Demos' }]);

        // Connecting again asks for the same permissions.
        await connectAccount(accounts, { id: 'yt', platform: 'youtube', open: false });
        expect(jest.mocked(signInToYouTube).mock.lastCall![0].playlists).toBe(true);
    });

    it('connects in the browser and never by pasting a token', async () => {
        jest.mocked(signInToYouTube).mockResolvedValue({ token: { accessToken: 'a1', refreshToken: 'r1', expiresAt: 2_000_000_000 }, client: { id: CLIENT, secret: 's' }, playlists: false });
        const result = await connectAccount(accounts, { id: 'chan', platform: 'youtube', open: false });
        expect(result).toMatchObject({ refreshable: true, account: { platform: 'youtube' } });
        expect(JSON.stringify(result)).not.toMatch(/a1|r1/);
        expect(accounts.credentials('chan')).toMatchObject({ refreshToken: 'r1', clientId: CLIENT, clientSecret: 's' });
        expect(() => accounts.add({ id: 'bad', name: 'b', platform: 'youtube', credentials: { refreshToken: 'r', clientId: 'evil.example' } })).toThrow('accounts connect');
    });

    it('can come from a template', () => {
        const templates = new AgentTemplates(accounts, drafts);
        const saved = templates.save({ id: 'demo-video', name: 'Demo', content: { text: '{{about}}', aiDisclosure: 'assisted', video: { title: '{{name}} demo' } } });
        const rendered = templates.render({ templateId: 'demo-video', expectedRevision: saved.revision, values: { about: 'A', name: 'DotShare' }, accountIds: ['yt'] });
        expect(rendered).toMatchObject({ valid: true, content: { aiDisclosure: 'assisted', video: { title: 'DotShare demo', privacy: 'private' } } });
    });
});
