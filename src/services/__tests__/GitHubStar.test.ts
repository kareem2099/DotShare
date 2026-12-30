import * as path from 'path';
import * as vscode from 'vscode';
import { countPublishedPost, REPOSITORY_URL, STAR_KEY } from '../GitHubStar';

const ask = vscode.window.showInformationMessage as jest.Mock;
let state: Map<string, unknown>;
const context = () => ({
    extensionPath: path.resolve(__dirname, '../../..'),
    globalState: { get: (key: string) => state.get(key), update: async (key: string, value: unknown) => { state.set(key, value); } },
}) as unknown as vscode.ExtensionContext;
const publish = async (times: number) => { for (let i = 0; i < times; i++) await countPublishedPost(context()); };
beforeEach(() => { state = new Map(); ask.mockReset().mockResolvedValue(undefined); (vscode.env.openExternal as jest.Mock).mockClear(); });

it('asks after the third post, once more ten posts after "Later", then never again', async () => {
    await publish(2); expect(ask).not.toHaveBeenCalled();
    ask.mockResolvedValue('Later');
    await publish(1);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenLastCalledWith(expect.stringContaining('3 posts'), '⭐ Star on GitHub', 'Later', "Don't ask again");
    await publish(9); expect(ask).toHaveBeenCalledTimes(1);
    await publish(1); expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1]).not.toContain('Later');
    await publish(40); expect(ask).toHaveBeenCalledTimes(2);
    expect(vscode.env.openExternal).not.toHaveBeenCalled();
});
it('treats a closed message as "Later", even while it is still open', async () => {
    ask.mockReturnValue(new Promise(() => undefined));
    await publish(2); void countPublishedPost(context()); await Promise.resolve();
    await publish(5);
    expect(ask).toHaveBeenCalledTimes(1);
});
it('opens the repository and stops asking when the user agrees', async () => {
    ask.mockResolvedValue('⭐ Star on GitHub');
    await publish(30);
    expect(ask).toHaveBeenCalledTimes(1);
    expect((vscode.env.openExternal as jest.Mock).mock.calls.map(([uri]) => String(uri))).toEqual([REPOSITORY_URL]);
});
it('stops after "Don\'t ask again", and asks in the chosen language', async () => {
    state.set('dotshareLanguage', 'ar');
    ask.mockResolvedValue('لا تسألني مجددًا');
    await publish(30);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toContain('عدد منشوراتك عبر DotShare حتى الآن: 3');
    expect(vscode.env.openExternal).not.toHaveBeenCalled();
});
it('never breaks publishing when its state cannot be saved', async () => {
    const broken = { globalState: { get: () => { throw new Error('locked'); } } } as unknown as vscode.ExtensionContext;
    await expect(countPublishedPost(broken)).resolves.toBeUndefined();
    expect(state.get(STAR_KEY)).toBeUndefined();
});
