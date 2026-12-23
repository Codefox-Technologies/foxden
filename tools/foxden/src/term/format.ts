/**
 * The house number formats: bytes, durations, plurals, one implementation
 * each, shared by `bar.ts`/`ladder.ts` and the command side (`backup`'s sizes,
 * `checkup`/`nav`/`product-page`'s counts).
 */

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** `1.2 GB`, `256 MB`, `0 B`. One decimal below ten of a unit, none above:
 * `1234.5 MB` is not worth reading. `"exact"` keeps it above ten (`412.6 MB`)
 * for `backup`, where one night's artifact is compared against the last. */
export function formatBytes(n: number, style: "short" | "exact" = "short"): string {
  let value = Math.max(0, n);
  let i = 0;
  while (value >= 1024 && i < BYTE_UNITS.length - 1) {
    value /= 1024;
    i++;
  }
  const digits = i > 0 && (style === "exact" || value < 10) ? 1 : 0;
  return `${value.toFixed(digits)} ${BYTE_UNITS[i]}`;
}

/** `12s`, `2m 05s`, `1h 12m`: never more than two fields. */
export function formatEta(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** `2.1s` under a minute, `formatEta`'s `2m 05s` above it. */
export function formatDuration(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  return s < 60 ? `${s.toFixed(1)}s` : formatEta(s);
}

/** `1 check`, `2 checks`; `many` for a word that does not take an `s`. */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** How long ago, as a person says it: "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${plural(minutes, "minute")} ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${plural(hours, "hour")} ago` : `${plural(Math.floor(hours / 24), "day")} ago`;
}

/** `Forms`, `Forms and Phone`, `Forms, Phone and Admin`. */
export function sentenceList(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
