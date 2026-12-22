/**
 * Whether a failed publish could have posted anything.
 *
 * Most failures are ambiguous: a timeout or a dropped connection after the request
 * went out may still have created the post, so those are never retried
 * automatically. Some failures prove nothing was posted, and are safe to retry:
 * - the step failed before the post itself was sent (signing in, uploading media),
 *   which adapters mark with `beforePublishing`;
 * - the connection never opened (DNS, no route, refused, a connect timeout, a bad
 *   TLS certificate);
 * - the platform answered and refused (400, 401, 403, 404, 413, 422, 429 ...).
 */

export type DeliveryState = 'not_sent' | 'unknown';

/** A request that creates a post: long enough for a slow server, short enough not to hang. */
export const POST_TIMEOUT_MS = 60_000;
/** Uploading one small file, or one chunk of a large one. */
export const UPLOAD_TIMEOUT_MS = 300_000;
/** Time for an upload of this size on a slow (1 Mbps) connection, never less than UPLOAD_TIMEOUT_MS. */
export const uploadTimeout = (bytes: number): number => Math.max(UPLOAD_TIMEOUT_MS, Math.ceil(bytes / 125));

const MARK = 'dotshareNotSent';

/** Network errors raised before a connection exists, so no request was sent. */
const CONNECT_CODES = new Set([
    'ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'EAI_NONAME',
    'ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN', 'ECONNREFUSED', 'EADDRNOTAVAIL',
]);
/** TLS failures while verifying the server: the request body is never sent. */
const TLS_CODES = new Set([
    'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'ERR_TLS_CERT_ALTNAME_INVALID', 'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_REVOKED',
]);
/** HTTP answers that mean the platform refused the request without creating anything. */
const REFUSED_STATUSES = new Set([400, 401, 403, 404, 405, 410, 413, 415, 422, 429]);

interface ErrorLike { code?: unknown; syscall?: unknown; cause?: unknown; errors?: unknown; response?: { status?: unknown }; [MARK]?: unknown }
const object = (value: unknown): ErrorLike | undefined => value && typeof value === 'object' ? value as ErrorLike : undefined;

/** A new error with a readable message that keeps the original, so its codes still classify it. */
export function failure(message: string, cause: unknown): Error {
    const error = new Error(message);
    Object.defineProperty(error, 'cause', { value: cause, enumerable: false, configurable: true, writable: true });
    return error;
}

/** Marks an error as raised before anything was posted. Returns it, to rethrow. */
export function markNotSent<T>(error: T): T {
    const target = object(error);
    if (target) { try { target[MARK] = true; } catch { /* A frozen value: it simply stays unknown. */ } }
    return error;
}

/** Runs a step that happens before the post is created; any failure in it posted nothing. */
export async function beforePublishing<T>(step: () => Promise<T> | T): Promise<T> {
    try { return await step(); } catch (error) { throw markNotSent(error); }
}

function connectFailure(error: ErrorLike): boolean {
    const code = typeof error.code === 'string' ? error.code : undefined;
    if (!code) return false;
    return CONNECT_CODES.has(code) || TLS_CODES.has(code) || (code === 'ETIMEDOUT' && error.syscall === 'connect');
}

/** Follows wrapped causes; every attempt of a multi-address connect must have failed to connect. */
export function deliveryState(error: unknown, depth = 0): DeliveryState {
    const value = object(error);
    if (!value || depth > 8) return 'unknown';
    if (value[MARK] === true) return 'not_sent';
    const status = value.response?.status;
    if (typeof status === 'number') return REFUSED_STATUSES.has(status) ? 'not_sent' : 'unknown';
    if (Array.isArray(value.errors) && value.errors.length) {
        return value.errors.every(inner => deliveryState(inner, depth + 1) === 'not_sent') ? 'not_sent' : 'unknown';
    }
    if (value.cause !== undefined && deliveryState(value.cause, depth + 1) === 'not_sent') return 'not_sent';
    return connectFailure(value) ? 'not_sent' : 'unknown';
}

/** A short, plain reason for a failure that sent nothing; undefined when it may have posted. */
export function notSentReason(error: unknown): string | undefined {
    if (deliveryState(error) !== 'not_sent') return undefined;
    for (let value = object(error), depth = 0; value && depth < 8; value = object(value.cause), depth++) {
        const status = value.response?.status;
        if (typeof status === 'number') {
            if (status === 401 || status === 403) return `the platform refused the sign-in (HTTP ${status}); reconnect the account`;
            if (status === 429) return 'the platform is rate-limiting this account (HTTP 429); wait a bit';
            return `the platform refused the post (HTTP ${status})`;
        }
        const code = typeof value.code === 'string' ? value.code : '';
        if (code.startsWith('EAI_') || code === 'ENOTFOUND') return 'the server name could not be looked up (no internet or DNS)';
        if (['ENETUNREACH', 'EHOSTUNREACH', 'ENETDOWN', 'EHOSTDOWN', 'EADDRNOTAVAIL'].includes(code)) return 'there was no network route to the server';
        if (code === 'ECONNREFUSED') return 'the server refused the connection';
        if (code === 'ETIMEDOUT') return 'the connection to the server timed out before it opened';
        if (TLS_CODES.has(code)) return 'the server\'s security certificate could not be verified';
        if (Array.isArray(value.errors) && value.errors.length) return notSentReason(value.errors[0]);
    }
    return undefined;
}

/** Why the platform couldn't be reached at all; undefined when it answered, or when something may have been posted. */
export function connectionProblem(error: unknown): string | undefined {
    for (let value = object(error), depth = 0; value && depth < 8; value = object(value.cause), depth++) {
        if (value.response) return undefined;
    }
    return notSentReason(error);
}
