/** Stored as zero-padded "HH:MM" on the 24-hour clock, so text order is time order. Client-safe. */

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const isTimeOfDay = (v: unknown): v is string => typeof v === "string" && TIME_RE.test(v);

/**
 * What people type: "9", "09:30", "9.30", "930", "21:05", "9pm", "9:30 am", "12am" (midnight),
 * "12pm" (noon), and a stored "HH:MM:SS". Null when it isn't a time.
 */
export function parseTimeOfDay(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  const m = /^(\d{1,2})(?:[:.h]?(\d{2})(?::[0-5]\d)?)?(am|pm|a|p)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  const half = m[3]?.[0];
  if (min > 59) return null;
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half === "p" ? 12 : 0);
  } else if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** "14:05" on the 24-hour clock, "2:05 pm" on the 12-hour one. */
export function formatTimeOfDay(v: string, clock: "12h" | "24h" = "24h"): string {
  if (!isTimeOfDay(v) || clock === "24h") return v;
  const [h, m] = v.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
