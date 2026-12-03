import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { LocalVault } from '../security/vault';
import { StorageSecurityError } from '../security/private-files';
import { requestIdSchema } from './schema';
import { PublicationReceipt } from '../platforms/runtime';
import { withFileLock } from '../security/locks';

export interface TargetResult {
    accountId: string;
    platform: string;
    /**
     * `not_sent`: this account's post (or the rest of its thread) provably wasn't sent, so
     * the same request can retry it. `uncertain`: it may have been posted; never resent.
     */
    status: 'pending' | 'publishing' | 'published' | 'scheduled' | 'not_sent' | 'uncertain' | 'cancelled';
    receipts: PublicationReceipt[];
    error?: string;
}
export interface Operation {
    requestId: string;
    fingerprint: string;
    kind: 'publish' | 'schedule' | 'cancel';
    /** `failed`: everything not published provably wasn't sent; retrying the same requestId continues it. */
    status: 'running' | 'completed' | 'failed' | 'needs_review';
    createdAt: string;
    updatedAt: string;
    results: TargetResult[];
    scheduledPostId?: string;
    error?: string;
    draft?: { draftId: string; revision: number; previewId: string };
    /** Fingerprint of the exact posts planned for each account, so a retry sends the same thing. */
    plan?: string;
}

export interface UnreadableOperation { requestId: string; unreadable: true; error: string; }

/** Code-point order: unlike localeCompare, it is the same in every process and locale. */
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function hash(value: unknown, order: (a: string, b: string) => number): string {
    const canonical = (item: unknown): unknown => Array.isArray(item) ? item.map(canonical)
        : item && typeof item === 'object' ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => order(a, b)).map(([key, child]) => [key, canonical(child)])) : item;
    return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

export function fingerprint(value: unknown): string {
    return hash(value, compareText);
}

/**
 * The current fingerprint plus the one records written before 3.6.1 used: those sorted
 * keys with localeCompare, so they still match when this process orders keys the same way.
 */
export interface Fingerprints { current: string; legacy: string; }
export function fingerprints(value: unknown): Fingerprints {
    return { current: fingerprint(value), legacy: hash(value, (a, b) => a.localeCompare(b)) };
}
export function matchesFingerprint(stored: string, value: unknown): boolean {
    const { current, legacy } = fingerprints(value);
    return stored === current || stored === legacy;
}

export class OperationJournal {
    private readonly directory: string;
    constructor(home: string, private readonly files = new LocalVault(home)) { this.directory = path.join(home, 'operations'); }
    private file(id: string): string { return path.join(this.directory, `${requestIdSchema.parse(id)}.json`); }
    get(id: string): Operation | undefined {
        const file = this.file(id);
        try { return this.files.read(file) as Operation; }
        catch (error) {
            if (error instanceof StorageSecurityError) throw error;
            if ((error as { code?: string }).code === 'ENOENT') return undefined;
            throw new Error('Operation journal is unreadable. Inspect the destination before publishing again.');
        }
    }
    begin(id: string, hash: string | Fingerprints, kind: Operation['kind'], results: TargetResult[] = [], draft?: Operation['draft'], plan?: string): { operation: Operation; replayed: boolean } {
        const accepted = typeof hash === 'string' ? [hash] : [hash.current, hash.legacy];
        const operation: Operation = { requestId: id, fingerprint: accepted[0], kind, status: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), results, ...(draft && { draft }), ...(plan && { plan }) };
        try { this.files.write(this.file(id), operation, true); }
        catch (error) {
            if ((error as { code?: string }).code !== 'EEXIST') throw error;
            const previous = this.get(id)!;
            if (!accepted.includes(previous.fingerprint) || previous.kind !== kind) throw new Error('requestId was already used for different content. Reuse it only for the same action.');
            return { operation: previous, replayed: true };
        }
        return { operation, replayed: false };
    }
    /**
     * Claims a failed operation for a retry of the same action: its not-sent accounts go
     * back to pending, keeping the receipts of thread parts already posted. If another
     * process got there first, or it isn't failed any more, the record is replayed instead.
     */
    reopen(id: string, hash: Fingerprints, kind: Operation['kind'], plan?: string): { operation: Operation; replayed: boolean } {
        const file = this.file(id);
        return withFileLock(`${file}.retry.lock`, () => {
            const operation = this.get(id);
            if (!operation) throw new Error('The operation record is missing. Inspect the destination accounts before publishing again.');
            if (![hash.current, hash.legacy].includes(operation.fingerprint) || operation.kind !== kind) throw new Error('requestId was already used for different content. Reuse it only for the same action.');
            if (operation.status !== 'failed') return { operation, replayed: true };
            // Same request, but the posts would come out differently, e.g. an account's saved footer changed.
            if (operation.plan && plan && operation.plan !== plan) throw new Error('The posts this request would send changed since it failed (an account or its saved footer changed). Nothing was sent now. Undo that change to retry it, or check the accounts before using a new request ID.');
            operation.status = 'running';
            for (const result of operation.results) if (result.status === 'not_sent') { result.status = 'pending'; delete result.error; }
            this.save(operation);
            return { operation, replayed: false };
        }, { busy: () => new Error('This request is already being retried. Wait for it to finish, then read its result.') });
    }
    save(operation: Operation): void {
        operation.updatedAt = new Date().toISOString();
        this.files.write(this.file(operation.requestId), operation);
    }
    /** Recent operations. A damaged record is listed as unreadable instead of hiding the rest. */
    list(limit = 20): (Operation | UnreadableOperation)[] {
        if (!fs.existsSync(this.directory)) return [];
        const names = fs.readdirSync(this.directory).filter(name => name.endsWith('.json'));
        // A missing or wrong vault key affects every record, so report it once.
        if (names.length) this.files.verifyKey();
        const readable: Operation[] = []; const unreadable: UnreadableOperation[] = [];
        for (const name of names) {
            const requestId = name.slice(0, -5);
            try { const operation = this.get(requestId); if (operation) readable.push(operation); }
            catch (error) { unreadable.push({ requestId, unreadable: true, error: error instanceof Error ? error.message : 'Unreadable record.' }); }
        }
        readable.sort((a, b) => compareText(b.createdAt, a.createdAt));
        return [...readable, ...unreadable].slice(0, limit);
    }
}
