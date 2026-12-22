import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import { randomUUID } from 'crypto';

export class MediaService {
    constructor(private context: vscode.ExtensionContext) {}

    private get directory(): vscode.Uri {
        const storageUri = this.context.globalStorageUri || vscode.Uri.file(path.join(os.tmpdir(), 'dotshare-media'));
        return vscode.Uri.joinPath(storageUri, 'media');
    }

    /** Deletes DotShare's own copies of these attachments; files anywhere else are the user's and stay. */
    public async discard(files: string[]): Promise<void> {
        for (const file of files.filter(file => path.dirname(file) === this.directory.fsPath)) {
            try { await vscode.workspace.fs.delete(vscode.Uri.file(file)); } catch { /* Already gone. */ }
        }
    }

    public async saveUploadedFile(file: { name: string; base64Data: string; size: number }): Promise<string> {
        const mediaDir = this.directory;
        await vscode.workspace.fs.createDirectory(mediaDir);

        const binaryString = atob(file.base64Data);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
            bytes[i] = binaryString.charCodeAt(i);
        }

        const fileName = `${Date.now()}-${randomUUID().slice(0, 4)}-${file.name}`;
        const fileUri = vscode.Uri.joinPath(mediaDir, fileName);
        await vscode.workspace.fs.writeFile(fileUri, bytes);

        return fileUri.fsPath;
    }
}
