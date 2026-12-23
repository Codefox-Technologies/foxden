/**
 * Outside data a run may read: an inbound event's list items and a webhook's response. Both are UNTRUSTED
 * and reach a run only as flat values that expressions read. They never name a field, board, URL,
 * recipient or template, and a value that looks like a template is just text: `evaluate` substitutes it
 * once and never re-reads it.
 * Imports nothing that reaches the database or the network.
 */

export const PAYLOAD_PATH_RE = /^[a-z][a-z0-9_]{0,62}(\.[a-z][a-z0-9_]{0,62}){0,3}$/;
const KEY_RE = /^[a-z_][a-z0-9_]{0,62}$/;
/** A flattened item or response keeps at most this many keys. */
export const MAX_KEYS = 50;
/** Longer strings are dropped: reading them fails, never truncates silently. */
export const MAX_STRING = 2_000;
/** The whole for_each snapshot, serialised (it lives in the run's checkpoint). */
export const MAX_SNAPSHOT_BYTES = 256 * 1024;
/** A webhook response body larger than this is not bound (the call still counts as sent). */
export const MAX_RESPONSE_BYTES = 64 * 1024;
export const RESPONSE_TYPES = ["text", "number", "boolean", "date"] as const;
export type ResponseType = (typeof RESPONSE_TYPES)[number];

export type Flat = Record<string, string | number | boolean | null>;

/** As suite keys are read (lib/inbound/events.ts triggerFieldsOf). */
export const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** A key the event lacks never matches. */
export const onlyHolds = (only: Record<string, unknown> | undefined, fields: Record<string, unknown>): boolean =>
  Object.entries(only ?? {}).every(([k, v]) => Object.hasOwn(fields, k) && fields[k] === v);

const isScalar = (v: unknown): v is string | number | boolean | null =>
  v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= MAX_STRING);

/** First spelling wins on a clash. Nested values are dropped. */
export function flatten(o: Record<string, unknown>): Flat {
  const out: Flat = {};
  let n = 0;
  for (const [k, v] of Object.entries(o)) {
    const key = KEY_RE.test(k) ? k : snake(k);
    if (!KEY_RE.test(key) || key === "__proto__" || Object.hasOwn(out, key) || !isScalar(v)) continue;
    if (++n > MAX_KEYS) break;
    out[key] = v;
  }
  return out;
}

/** One list item as `{{item.*}}` reads it: an object's scalar keys, or a scalar as `value`. */
export function flatItem(item: unknown): Flat {
  if (item && typeof item === "object" && !Array.isArray(item)) return flatten(item as Record<string, unknown>);
  return isScalar(item) ? { value: item } : {};
}

const bodyOf = (payload: unknown): unknown => (payload && typeof payload === "object" ? (payload as { body?: unknown }).body : undefined);

/**
 * Anything but a list at `path` is an error, as is a snapshot too large to keep; the caller applies the
 * item cap.
 */
export function payloadItems(payload: unknown, path: string): { ok: true; items: Flat[] } | { ok: false; message: string } {
  if (!PAYLOAD_PATH_RE.test(path)) return { ok: false, message: `"${path}" isn't a path into the event.` };
  let at: unknown = bodyOf(payload);
  for (const seg of path.split(".")) {
    if (!at || typeof at !== "object" || Array.isArray(at)) return { ok: false, message: `The event has no list at "${path}".` };
    const o = at as Record<string, unknown>;
    const k = Object.keys(o).find((x) => x === seg) ?? Object.keys(o).find((x) => snake(x) === seg);
    at = k === undefined ? undefined : o[k];
  }
  if (at === undefined || at === null) return { ok: true, items: [] };
  if (!Array.isArray(at)) return { ok: false, message: `The event has no list at "${path}".` };
  return { ok: true, items: at.map(flatItem) };
}

export const snapshotTooLarge = (items: Flat[]) => JSON.stringify(items).length > MAX_SNAPSHOT_BYTES;

/**
 * JSON objects only. With declared `fields`, exactly those keys are kept and each must be its type or null
 * (absent = null); any mismatch rejects the whole response (`schema`). Without, every top-level scalar key
 * is kept.
 */
export function responseBinding(body: string, truncated: boolean, fields?: Record<string, ResponseType>):
  { ok: true; values: Flat } | { ok: false; reason: "too_large" | "not_json" | "schema" } {
  if (truncated || body.length > MAX_RESPONSE_BYTES) return { ok: false, reason: "too_large" };
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return { ok: false, reason: "not_json" }; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, reason: "not_json" };
  const flat = flatten(parsed as Record<string, unknown>);
  if (!fields) return { ok: true, values: flat };
  const out: Flat = {};
  for (const [k, t] of Object.entries(fields)) {
    const v = Object.hasOwn(flat, k) ? flat[k]! : null;
    if (v !== null && !typeOk(t, v)) return { ok: false, reason: "schema" };
    out[k] = v;
  }
  // A declared key whose value was dropped as not scalar / too long is a mismatch too.
  const raw = parsed as Record<string, unknown>;
  for (const k of Object.keys(fields)) {
    const present = Object.keys(raw).some((x) => x === k || snake(x) === k);
    if (present && !Object.hasOwn(flat, k)) return { ok: false, reason: "schema" };
  }
  return { ok: true, values: out };
}

function typeOk(t: ResponseType, v: string | number | boolean): boolean {
  switch (t) {
    case "text": return typeof v === "string";
    case "number": return typeof v === "number";
    case "boolean": return typeof v === "boolean";
    case "date": return typeof v === "string" && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v) && !Number.isNaN(Date.parse(v));
  }
}

/** Inbound keys that identify the SENDER: never a record lookup's key. */
export const SENDER_KEYS = new Set(["from", "from_name"]);

/**
 * The mailbox takes mail from anyone, so subject, text and to are as unverified as From: nothing in an
 * email picks a record. Publish refuses it; a version that already holds one fails at the step without
 * looking anything up.
 */
export const EMAIL_LOOKUP_REFUSED = "An email's sender isn't verified, so nothing in an email can pick the record an automation acts on.";

/**
 * Null: nothing to look for. Missing, null, blank, non-scalar or over-long values never match, so an
 * outsider leaving a key out can't select the records whose field is empty.
 */
export function lookupValue(v: unknown, numeric: boolean): string | number | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  if (typeof v === "number") return Number.isFinite(v) ? (numeric ? v : String(v)) : null;
  if (!v.trim() || v.length > 500) return null;
  if (!numeric) return v;
  if (!/^-?\d+(\.\d+)?$/.test(v.trim())) return null;
  return Number(v.trim());
}
