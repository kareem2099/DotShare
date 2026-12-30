import * as vscode from 'vscode';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DOTSUITE_WEB_URL } from '../constants';
import { startSignIn } from '../services/SignInState';
import { Logger } from './Logger';

/** An app as its Linux .desktop file describes it. */
interface App { id: string; name: string; exec: string; links: string[] }

const run = (command: string, args: string[]): Promise<string> => new Promise((resolve, reject) =>
    execFile(command, args, { timeout: 3000 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim())));

function readApp(file: string): App | undefined {
    try {
        const text = fs.readFileSync(file, 'utf8');
        const field = (name: string): string => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1].trim() ?? '';
        return { id: path.basename(file), name: field('Name'), exec: field('Exec'), links: field('MimeType').split(';') };
    } catch { return undefined; }
}

/** Where .desktop files live; the first folder that has one wins. */
function appFolders(): string[] {
    const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share');
    const system = process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share';
    return [data, ...system.split(':').filter(Boolean)].map(folder => path.join(folder, 'applications'));
}

/** True when the app starts this editor: its command names the same program (`code`, `cursor`, ...). */
const startsThisEditor = (app: App): boolean => {
    const program = path.basename(process.execPath).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![\\w-])${program}(?![\\w-])`).test(app.exec);
};

/**
 * Sign-in returns through a link such as vscode://. On Linux another app can own those
 * links (a former VS Code fork keeps them after it drops extensions), and the sign-in then
 * never arrives here. Names that app, and this editor's own entry when it has one.
 */
export async function otherLinkHandler(): Promise<{ name: string; own?: string } | undefined> {
    if (process.platform !== 'linux' || vscode.env.remoteName) return undefined;
    const link = `x-scheme-handler/${vscode.env.uriScheme}`;
    try {
        const id = await run('xdg-mime', ['query', 'default', link]);
        if (!id) return undefined;
        const folders = appFolders();
        const handler = folders.map(folder => readApp(path.join(folder, id))).find(Boolean);
        if (!handler?.exec || startsThisEditor(handler)) return undefined;
        const own = folders
            .flatMap(folder => { try { return fs.readdirSync(folder).map(file => path.join(folder, file)); } catch { return []; } })
            .filter(file => file.endsWith('.desktop')).map(readApp)
            .find(app => app?.links.includes(link) && startsThisEditor(app));
        return { name: handler.name || id, own: own?.id };
    } catch (error) {
        Logger.warn('[EditorLink] Could not check which app opens sign-in links', error);
        return undefined;
    }
}

/** Opens a sign-in page, after making sure its answer can come back to this editor. */
export async function openSignIn(url: string): Promise<void> {
    const other = await otherLinkHandler();
    if (other) {
        const editor = vscode.env.appName;
        const fix = `Use ${editor}`;
        const choice = await vscode.window.showWarningMessage(`${other.name} opens ${editor} links on this computer`, {
            modal: true,
            detail: `Sign-in would return to ${other.name} instead of ${editor}, so your account wouldn't be connected here.`
                + (other.own ? `\n\n"${fix}" makes ${editor} open its own ${vscode.env.uriScheme}:// links, then continues.` : ''),
        }, ...(other.own ? [fix] : []), 'Continue Anyway');
        if (!choice) return;
        if (choice === fix && other.own) {
            try {
                await run('xdg-mime', ['default', other.own, `x-scheme-handler/${vscode.env.uriScheme}`]);
            } catch (error) {
                void vscode.window.showErrorMessage(`The setting couldn't be changed: ${error instanceof Error ? error.message : String(error)}`);
                return;
            }
        }
    }
    await vscode.env.openExternal(vscode.Uri.parse(url));
}

/** Opens the DotSuite login, which returns an API key to this editor. */
export async function openDotSuiteLogin(context: vscode.ExtensionContext): Promise<void> {
    const query = new URLSearchParams({ intent: 'vscode', scheme: vscode.env.uriScheme, nonce: await startSignIn(context, 'dotsuite') });
    await openSignIn(`${DOTSUITE_WEB_URL}/en/login?${query}`);
}
