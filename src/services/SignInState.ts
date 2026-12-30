import { randomBytes, timingSafeEqual } from 'crypto';
import type * as vscode from 'vscode';

/** What a sign-in connects. A code made for one can't be used for another. */
export type SignInTarget = 'dotsuite' | 'linkedin' | 'x';

interface Pending { nonce: string; expiresAt: number; used?: boolean }

const VALID_FOR_MS = 30 * 60 * 1000;
const keyFor = (target: SignInTarget): string => `dotshare.signIn.${target}`;

/** Secret storage, not globalState: the browser may return to another window, which must see it at once. */
async function read(context: vscode.ExtensionContext, target: SignInTarget): Promise<Pending | undefined> {
    try {
        const pending = JSON.parse(await context.secrets.get(keyFor(target)) ?? '') as Pending;
        return typeof pending.nonce === 'string' && pending.expiresAt > Date.now() ? pending : undefined;
    } catch { return undefined; }
}

/**
 * Returns the one-time code to send with a sign-in started here. Pressing Connect again
 * before finishing keeps the same code, so either browser tab can complete it.
 */
export async function startSignIn(context: vscode.ExtensionContext, target: SignInTarget): Promise<string> {
    const waiting = await read(context, target);
    const nonce = waiting && !waiting.used ? waiting.nonce : randomBytes(24).toString('base64url');
    await context.secrets.store(keyFor(target), JSON.stringify({ nonce, expiresAt: Date.now() + VALID_FOR_MS }));
    return nonce;
}

/**
 * Any web page can open a link to this extension, so an answer counts only when it carries
 * the code of a sign-in started here. `repeat` is that same answer opened a second time
 * (the page's button after it already opened by itself) and needs no action.
 */
export async function finishSignIn(context: vscode.ExtensionContext, target: SignInTarget, nonce: string | null): Promise<'accepted' | 'repeat' | 'refused'> {
    const pending = await read(context, target);
    if (!pending || !nonce) return 'refused';
    const expected = Buffer.from(pending.nonce), actual = Buffer.from(nonce);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return 'refused';
    if (pending.used) return 'repeat';
    await context.secrets.store(keyFor(target), JSON.stringify({ ...pending, used: true }));
    return 'accepted';
}
