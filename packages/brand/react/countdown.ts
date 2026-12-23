/**
 * "39m 59s" under an hour, "2h 05m" under a day, "3 days" past that, and "now" once due. Pure, so the server's
 * first paint and the browser's agree for the same `now`.
 */
export function countdownWords(ms: number, words: { now?: string; day?: string; days?: string } = {}): string {
  if (!Number.isFinite(ms) || ms <= 0) return words.now ?? "now";
  const s = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (s < 3600) return `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`;
  const d = Math.floor(s / 86400);
  return `${d} ${d === 1 ? (words.day ?? "day") : (words.days ?? "days")}`;
}

/** Milliseconds from a time to another, each a Date, an ISO string or epoch milliseconds. */
export function msUntil(at: Date | string | number, now: Date | string | number): number {
  return new Date(at).getTime() - new Date(now).getTime();
}
