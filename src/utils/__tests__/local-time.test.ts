import { withLocalOffset } from '../local-time';

describe('withLocalOffset', () => {
    it('keeps the local time and adds this machine\'s offset for that date', () => {
        const local = '2026-12-08T20:00';
        const iso = withLocalOffset(local);
        expect(iso).toMatch(/^2026-12-08T20:00:00[+-]\d{2}:\d{2}$/);
        // Same instant as the local time it came from.
        expect(new Date(iso).getTime()).toBe(new Date(`${local}:00`).getTime());
    });

    it('uses the offset of the scheduled date, not of today', () => {
        for (const local of ['2026-01-15T09:30', '2026-07-15T09:30']) {
            expect(new Date(withLocalOffset(local)).getTime()).toBe(new Date(`${local}:00`).getTime());
        }
    });
});
