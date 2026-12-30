import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { PlannedTarget } from './preview';
import { AccountStore } from './accounts';
import { fingerprint, matchesFingerprint } from './journal';
import { ROTATING_CREDENTIAL_FIELDS } from './schema';

export interface AssetSeal { path: string; sha256: string; }
export interface AccountSeal { accountId: string; fingerprint: string; }
export interface PublicationSeal {
    source: { draftId: string; revision: number; previewId: string };
    targets: PlannedTarget[];
    assets: AssetSeal[];
    accounts: AccountSeal[];
}

/** Videos can be up to 2 GB (YouTube); the planner enforces each platform's own limit. */
const MAX_BYTES = 2048 * 1024 * 1024;
const PART = 8 * 1024 * 1024;

/** SHA-256 of a file, read in parts so a large video never fills the memory. `copy` also writes those same bytes there. */
function digestFile(file: string, copy?: string): string {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let out: number | undefined;
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size < 1 || stat.size > MAX_BYTES) throw new Error('Preview media is missing, invalid or oversized.');
        if (copy) out = fs.openSync(copy, 'wx', 0o600);
        const hash = createHash('sha256');
        const part = Buffer.alloc(Math.min(PART, stat.size + 1));
        let length = 0;
        for (let read; length <= stat.size && (read = fs.readSync(fd, part, 0, part.length, length)) > 0; length += read) {
            hash.update(part.subarray(0, read));
            for (let written = 0; out !== undefined && written < read;) written += fs.writeSync(out, part, written, read - written);
        }
        if (length !== stat.size) throw new Error('Image changed while being read. Preview the draft again.');
        return hash.digest('hex');
    } finally { fs.closeSync(fd); if (out !== undefined) fs.closeSync(out); }
}
export function sealAssets(targets: PlannedTarget[]): AssetSeal[] {
    const files = [...new Set(targets.filter(target => target.platform !== 'devto').flatMap(target => [...target.posts.flatMap(post => post.media), ...(target.thumbnail ? [target.thumbnail] : [])]))];
    return files.map(file => ({ path: file, sha256: digestFile(file) }));
}
/** A browser-connected account is identified by its sign-in, not its rotating tokens. */
function identity(credentials: Record<string, string>): Record<string, string> {
    if (!credentials.connectionId) return credentials;
    return Object.fromEntries(Object.entries(credentials).filter(([key]) => !ROTATING_CREDENTIAL_FIELDS.includes(key)));
}
export function accountFingerprint(store: AccountStore, id: string, credentials: Record<string, string>): string {
    return fingerprint({ accountId: id, platform: store.get(id).platform, credentials: identity(credentials) });
}
export function accountMatches(store: AccountStore, id: string, credentials: Record<string, string>, expected: string): boolean {
    return matchesFingerprint(expected, { accountId: id, platform: store.get(id).platform, credentials: identity(credentials) });
}
export function sealAccounts(store: AccountStore, targets: Pick<PlannedTarget, 'accountId'>[]): AccountSeal[] {
    return targets.map(target => ({ accountId: target.accountId, fingerprint: accountFingerprint(store, target.accountId, store.credentials(target.accountId)) }));
}

/** Pin the bytes that were previewed so a later edit cannot change an upload. */
export function stageAssets(seal: PublicationSeal): { targets: PlannedTarget[]; dispose: () => void } {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-draft-media-'));
    const dispose = (): void => { fs.rmSync(directory, { recursive: true, force: true }); };
    try {
        const files = new Map<string, string>();
        for (const [index, asset] of seal.assets.entries()) {
            const folder = path.join(directory, String(index));
            fs.mkdirSync(folder, { mode: 0o700 });
            const file = path.join(folder, path.basename(asset.path));
            if (digestFile(asset.path, file) !== asset.sha256) throw new Error('An image changed after preview. Preview the draft again before publishing.');
            files.set(asset.path, file);
        }
        const snapshot = (ref: string): string => {
            const staged = files.get(ref);
            if (!staged) throw new Error('Preview image snapshot is incomplete. Preview the draft again.');
            return staged;
        };
        const targets = seal.targets.map(target => ({ ...target, ...(target.thumbnail && { thumbnail: snapshot(target.thumbnail) }),
            posts: target.posts.map(post => ({ ...post, media: target.platform === 'devto' ? post.media : post.media.map(snapshot) })) }));
        return { targets, dispose };
    } catch (error) { dispose(); throw error; }
}
