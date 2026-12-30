import type * as vscode from 'vscode';

// The extension installs its host once. Headless consumers never load `vscode`.
let host: typeof vscode | undefined;
export function setPlatformHost(value: typeof vscode): void { host = value; }
export function getPlatformHost(): typeof vscode | undefined { return host; }

export interface PublicationReceipt {
    id: string;
    url?: string;
    uri?: string;
    /** Bluesky's content hash, needed to reply to this post when a thread is resumed. */
    cid?: string;
    /** What didn't work after this was published, such as a YouTube thumbnail. Added after the receipt is first reported. */
    warnings?: string[];
}
export type PublicationObserver = (receipt: PublicationReceipt) => void;
