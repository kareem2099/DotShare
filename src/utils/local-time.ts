/**
 * Turns a `datetime-local` value ("YYYY-MM-DDTHH:mm") into ISO-8601 with this
 * machine's UTC offset for that date, e.g. "2026-12-08T20:00:00+02:00". DotSuite
 * keeps the offset to show times back in the user's own time, such as in the email
 * about a failed post; `toISOString()` would send UTC and lose it.
 */
export function withLocalOffset(local: string): string {
    const minutes = -new Date(`${local}:00`).getTimezoneOffset();
    const sign = minutes < 0 ? '-' : '+';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${local}:00${sign}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`;
}
