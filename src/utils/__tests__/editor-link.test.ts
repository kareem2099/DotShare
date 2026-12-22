import * as vscode from 'vscode';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openSignIn, otherLinkHandler } from '../editor-link';

jest.mock('child_process', () => ({ execFile: jest.fn() }));

const LINK = 'x-scheme-handler/vscode';
const { execPath, platform } = process;
const { XDG_DATA_HOME, XDG_DATA_DIRS } = process.env;
const showWarning = vscode.window.showWarningMessage as unknown as jest.Mock;
const openExternal = vscode.env.openExternal as unknown as jest.Mock;
let dir: string;
let current: string;
let commands: string[][];

const app = (folder: string, id: string, name: string, exec: string, links = `${LINK};`) => {
    const target = path.join(dir, folder, 'applications');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, id), `[Desktop Entry]\nName=${name}\nExec=${exec}\nMimeType=${links}\n`);
};

beforeEach(() => {
    jest.clearAllMocks();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-editor-link-'));
    process.env.XDG_DATA_HOME = path.join(dir, 'user');
    process.env.XDG_DATA_DIRS = path.join(dir, 'system');
    process.execPath = '/usr/share/code/code';
    Object.defineProperty(process, 'platform', { value: 'linux' });
    app('system', 'code.desktop', 'Visual Studio Code', '/usr/share/code/code %F', '');
    app('system', 'vscode-links.desktop', 'Visual Studio Code - URL Handler', '/usr/share/code/code --open-url %U');
    app('user', 'antigravity-ide.desktop', 'Antigravity IDE', '"/home/me/Antigravity IDE/antigravity" --open-url %U');
    commands = [];
    (execFile as unknown as jest.Mock).mockImplementation((_command, args, _options, done) => { commands.push(args); done(null, `${current}\n`); });
});
afterEach(() => {
    process.execPath = execPath;
    Object.defineProperty(process, 'platform', { value: platform });
    for (const [name, value] of Object.entries({ XDG_DATA_HOME, XDG_DATA_DIRS })) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
});

it('opens the browser at once when this editor opens its own links', async () => {
    current = 'vscode-links.desktop';
    await openSignIn('https://dotsuite.dev/x');
    expect(showWarning).not.toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledTimes(1);
});

it('names the app that owns the links, and changes nothing unless asked', async () => {
    current = 'antigravity-ide.desktop';
    expect(await otherLinkHandler()).toEqual({ name: 'Antigravity IDE', own: 'vscode-links.desktop' });
    showWarning.mockResolvedValue(undefined);
    await openSignIn('https://dotsuite.dev/x');
    expect(showWarning.mock.calls[0][0]).toBe('Antigravity IDE opens Visual Studio Code links on this computer');
    expect(openExternal).not.toHaveBeenCalled();
    expect(commands.every(args => args[0] === 'query')).toBe(true);
});

it('gives the links back to this editor on request, then continues', async () => {
    current = 'antigravity-ide.desktop';
    showWarning.mockResolvedValue('Use Visual Studio Code');
    await openSignIn('https://dotsuite.dev/x');
    expect(commands).toContainEqual(['default', 'vscode-links.desktop', LINK]);
    expect(openExternal).toHaveBeenCalledTimes(1);
});

it.each([
    ['a Flatpak', '/usr/bin/flatpak run --branch=stable com.visualstudio.code --open-url %U', undefined],
    ['a Snap', 'env BAMF_DESKTOP_FILE_HINT=/x /snap/bin/code --open-url %U', undefined],
    ['VS Code Insiders', '/usr/share/code-insiders/code-insiders --open-url %U', 'Editor'],
])('recognises %s', async (_name, exec, expected) => {
    app('user', 'editor.desktop', 'Editor', exec);
    current = 'editor.desktop';
    expect((await otherLinkHandler())?.name).toBe(expected);
});

it('never blocks sign-in when the check itself fails', async () => {
    (execFile as unknown as jest.Mock).mockImplementation((_command, _args, _options, done) => done(new Error('not installed')));
    await openSignIn('https://dotsuite.dev/x');
    expect(openExternal).toHaveBeenCalledTimes(1);
});
