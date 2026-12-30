import * as fs from 'fs';

/**
 * Reads a regular text file no larger than `maximum` bytes; throws otherwise. The size
 * and type are checked on the file that is already open, so it can't be swapped for
 * another one between the check and the read.
 */
export function readTextFile(file: string, maximum: number): string {
    // O_NONBLOCK keeps a named pipe from blocking until something writes to it.
    const descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    try {
        const stat = fs.fstatSync(descriptor);
        if (!stat.isFile() || stat.size > maximum) throw new Error('Not a regular file, or larger than allowed.');
        return fs.readFileSync(descriptor, 'utf8');
    } finally { fs.closeSync(descriptor); }
}
