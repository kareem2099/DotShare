import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readTextFile } from '../read-text-file';
import { removeTempMedia, writeTempMedia } from '../temp-media';

let directory: string;
beforeEach(() => { directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dotshare-files-')); });
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

it('reads a regular file up to the limit and refuses anything else', () => {
    const file = path.join(directory, 'settings.json');
    fs.writeFileSync(file, 'سلام');
    expect(readTextFile(file, 8)).toBe('سلام');
    expect(() => readTextFile(file, 7)).toThrow('larger');
    expect(() => readTextFile(directory, 1000)).toThrow();
    expect(() => readTextFile(path.join(directory, 'missing'), 1000)).toThrow('ENOENT');
});

it('keeps temporary media private, with a name nobody can guess, and removes its folder', () => {
    const first = writeTempMedia(Buffer.from('a'), 'png'), second = writeTempMedia(Buffer.from('b'), 'svg+xml/../x');
    expect(path.extname(first)).toBe('.png');
    expect(path.dirname(first)).not.toBe(path.dirname(second));
    expect(path.basename(second)).toBe('media.svgxmlx');
    if (process.platform !== 'win32') {
        expect(fs.statSync(first).mode & 0o777).toBe(0o600);
        expect(fs.statSync(path.dirname(first)).mode & 0o777).toBe(0o700);
    }
    const mine = path.join(directory, 'photo.png');
    fs.writeFileSync(mine, 'keep');
    removeTempMedia([first, second, mine, path.join(directory, 'missing.png')]);
    expect(fs.existsSync(path.dirname(first))).toBe(false);
    expect(fs.existsSync(path.dirname(second))).toBe(false);
    expect(fs.existsSync(mine)).toBe(true);
});
