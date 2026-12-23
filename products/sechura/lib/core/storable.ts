/**
 * What Postgres can store as written; anything else is refused where it is parsed, not as a 500 that logs
 * its parameters:
 * - text: no NUL and no lone surrogate (`jsonb` refuses the escape; `text` would silently keep U+FFFD);
 * - dates: a real day of years 1 to 9999 (Postgres has no year 0);
 * - instants: years 1 to 9999, which ISO strings with six-digit years run past.
 */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

export const isStorableText = (s: string): boolean => !s.includes("\u0000") && !LONE_SURROGATE.test(s);

/**
 * Text from outside is kept, not refused: what Postgres can't store becomes U+FFFD, so one such character
 * can't fail the transaction on every retry.
 */
const UNSTORABLE = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
export const storable = (s: string): string => s.replace(UNSTORABLE, "\ufffd");

/** Keys and strings, walked without recursion. */
export function isStorableDeep(v: unknown): boolean {
  const stack: unknown[] = [v];
  while (stack.length) {
    const x = stack.pop();
    if (typeof x === "string") { if (!isStorableText(x)) return false; continue; }
    if (Array.isArray(x)) { stack.push(...x); continue; }
    if (x && typeof x === "object") for (const [k, y] of Object.entries(x)) { if (!isStorableText(k)) return false; stack.push(y); }
  }
  return true;
}

export function storableDeep(v: unknown): unknown {
  if (typeof v === "string") return storable(v);
  if (Array.isArray(v)) return v.map(storableDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [storable(k), storableDeep(x)]));
  return v;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isStorableDate(s: string): boolean {
  if (!DATE_RE.test(s) || s.startsWith("0000")) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function isStorableInstant(d: Date): boolean {
  const y = d.getUTCFullYear();
  return !Number.isNaN(d.getTime()) && y >= 1 && y <= 9999;
}
