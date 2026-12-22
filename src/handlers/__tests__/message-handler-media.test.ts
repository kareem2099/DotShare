import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { SchedulerClient } from '../../services/SchedulerClient';
import { MessageHandler } from '../MessageHandler';

jest.mock('../../services/SchedulerClient', () => ({ SchedulerClient: { uploadMediaBase64: jest.fn() } }));
jest.mock('../../ui/DotShareWebView', () => ({ DotShareWebView: {} }));

const upload = jest.mocked(SchedulerClient.uploadMediaBase64);
const postMessage = jest.fn();
const saveUploadedFile = jest.fn();
const file = { name: '../my photo.png', size: 3, type: 'image/png', base64Data: 'cG5n' };
let handler: MessageHandler;

beforeEach(() => {
    jest.resetAllMocks();
    handler = new MessageHandler(
        { webview: { postMessage } } as unknown as vscode.WebviewView,
        { secrets: {}, globalState: { get: jest.fn() } } as unknown as vscode.ExtensionContext,
        {} as never, {} as never, { saveUploadedFile } as never,
    );
});
const answers = () => postMessage.mock.calls.map(([m]) => m).filter(m => m.command !== 'status');

it('keeps an attached image on this computer', async () => {
    saveUploadedFile.mockResolvedValue('/storage/media/1-my_photo.png');
    await handler.handleMessage({ command: 'uploadFile', file, uploadId: 'a' });
    expect(saveUploadedFile).toHaveBeenCalledWith({ name: 'my_photo.png', base64Data: 'cG5n', size: 3 });
    expect(upload).not.toHaveBeenCalled();
    expect(answers()).toEqual([expect.objectContaining({ command: 'fileUploaded', mediaPath: '/storage/media/1-my_photo.png', uploadId: 'a' })]);
});

it('uploads an article image, which Dev.to needs as a link', async () => {
    upload.mockResolvedValue({ success: true, url: 'https://cdn.example/a.png' });
    await handler.handleMessage({ command: 'uploadFile', file, uploadId: 'a', toCloud: true });
    expect(answers()).toEqual([expect.objectContaining({ command: 'fileUploaded', mediaPath: 'https://cdn.example/a.png' })]);
});

it('tells the composer when a file could not be added', async () => {
    upload.mockResolvedValue({ success: false, message: 'Not authenticated with DotSuite.' });
    await handler.handleMessage({ command: 'uploadFile', file, uploadId: 'a', toCloud: true });
    expect(answers()).toEqual([expect.objectContaining({ command: 'uploadFailed', uploadId: 'a' })]);
    expect(postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error', status: expect.stringContaining('Not authenticated') }));
});

it('uploads a CodeSnap for an article, and nothing that is not an image', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-snap-'));
    try {
        const snap = path.join(dir, 'snap.png');
        fs.writeFileSync(snap, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]));
        const secret = path.join(dir, 'secret.png');
        fs.writeFileSync(secret, 'API_KEY=value');
        upload.mockResolvedValue({ success: true, url: 'https://cdn.example/snap.png' });
        await handler.handleMessage({ command: 'uploadLocalImage', mediaPath: snap, uploadId: 'a' });
        await handler.handleMessage({ command: 'uploadLocalImage', mediaPath: secret, uploadId: 'b' });
        expect(upload).toHaveBeenCalledTimes(1);
        expect(answers().map(m => m.command)).toEqual(['fileUploaded', 'uploadFailed']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it('opens the accounts sidebar from the gear', async () => {
    await handler.handleMessage({ command: 'openSettings' });
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('dotshareView.focus');
});
