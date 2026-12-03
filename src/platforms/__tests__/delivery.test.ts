import { AxiosError } from 'axios';
import { beforePublishing, deliveryState, failure, markNotSent, notSentReason } from '../delivery';

const network = (code: string, syscall = 'connect'): Error => Object.assign(new Error(`${syscall} ${code}`), { code, syscall });
const http = (status: number): AxiosError => {
    const error = new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST');
    error.response = { status, statusText: '', headers: {}, config: {} as never, data: {} };
    return error;
};
const axiosFrom = (cause: Error): AxiosError => Object.assign(AxiosError.from(cause), { cause });

it('treats failures before a connection exists as not sent', () => {
    for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED', 'CERT_HAS_EXPIRED']) {
        expect([code, deliveryState(axiosFrom(network(code, code.startsWith('E') ? 'connect' : 'tls')))]).toEqual([code, 'not_sent']);
    }
    expect(deliveryState(network('ETIMEDOUT', 'connect'))).toBe('not_sent');
});

it('treats an IPv6 + IPv4 connect that failed on every address as not sent', () => {
    // Node's happy-eyeballs connect: an AggregateError of one failure per address.
    const both = Object.assign(new AggregateError([network('ENETUNREACH'), network('ETIMEDOUT')], ''), { code: 'ETIMEDOUT' });
    expect(deliveryState(axiosFrom(both))).toBe('not_sent');
    const oneConnected = new AggregateError([network('ENETUNREACH'), network('ECONNRESET', 'read')], '');
    expect(deliveryState(oneConnected)).toBe('unknown');
});

it('treats anything that may have reached the server as unknown', () => {
    expect(deliveryState(network('ECONNRESET', 'read'))).toBe('unknown');
    expect(deliveryState(network('ETIMEDOUT', 'read'))).toBe('unknown');
    expect(deliveryState(new AxiosError('timeout of 60000ms exceeded', 'ECONNABORTED'))).toBe('unknown');
    expect(deliveryState(http(500))).toBe('unknown');
    expect(deliveryState(http(502))).toBe('unknown');
    expect(deliveryState(http(409))).toBe('unknown');
    expect(deliveryState(new Error('Platform returned no publication receipt'))).toBe('unknown');
    expect(deliveryState(undefined)).toBe('unknown');
    expect(deliveryState('ENOTFOUND')).toBe('unknown');
});

it('treats a refusal from the platform as not sent', () => {
    for (const status of [400, 401, 403, 404, 413, 422, 429]) expect([status, deliveryState(http(status))]).toEqual([status, 'not_sent']);
});

it('keeps the classification through readable wrappers and before-publishing steps', async () => {
    expect(deliveryState(failure('Failed to post to X: getaddrinfo ENOTFOUND', axiosFrom(network('ENOTFOUND', 'getaddrinfo'))))).toBe('not_sent');
    expect(deliveryState(failure('Failed to post to X: socket hang up', network('ECONNRESET', 'read')))).toBe('unknown');
    // Anything during sign-in or an upload posted nothing, even a 500.
    const upload = await beforePublishing(async () => { throw http(500); }).catch((error: unknown) => error);
    expect(deliveryState(upload)).toBe('not_sent');
    expect(deliveryState(failure('Media upload failed', markNotSent(new Error('socket hang up'))))).toBe('not_sent');
    expect(await beforePublishing(() => 'ok')).toBe('ok');
});

it('explains a not-sent failure in plain words', () => {
    expect(notSentReason(axiosFrom(network('ENOTFOUND', 'getaddrinfo')))).toContain('no internet or DNS');
    expect(notSentReason(new AggregateError([network('ENETUNREACH'), network('ETIMEDOUT')], ''))).toContain('no network route');
    expect(notSentReason(http(401))).toContain('reconnect the account');
    expect(notSentReason(http(429))).toContain('rate-limiting');
    expect(notSentReason(network('ECONNRESET', 'read'))).toBeUndefined();
});
