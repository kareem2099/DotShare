import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const PREFIX = 'dotshare-media-';

/**
 * Saves media in its own new folder in the system's temp directory. On a shared computer
 * other users can read that directory, so the folder and the file are private to this user
 * and can't be prepared in advance under a guessed name.
 */
export function writeTempMedia(data: Buffer, extension: string): string {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), PREFIX)), `media.${extension.replace(/[^a-z0-9]/gi, '') || 'png'}`);
    fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
    return file;
}

/** Deletes files made by writeTempMedia with their folders. Never throws: the system cleans its temp directory. */
export function removeTempMedia(files: string[]): void {
    for (const file of files) {
        const folder = path.dirname(file);
        if (!path.basename(folder).startsWith(PREFIX)) continue;
        try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* Left for the system. */ }
    }
}
