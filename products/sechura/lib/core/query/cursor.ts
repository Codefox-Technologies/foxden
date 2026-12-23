import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/config/env";
import { isUuid } from "@/lib/ids";
import { DomainError } from "../errors";

/**
 * Keyset page links: `<payload>.<mac>`, the mac an HMAC over the payload AND a binding (the caller's
 * principal and the query), so a link can't be forged, altered, replayed by someone else, or carried onto
 * another query.
 * Signed, not encrypted: the payload must only ever hold values the caller can already see. The compiler
 * guarantees that for the sort keys.
 * The key is derived from APP_SECRET under its own purpose label.
 */
const stale = () => new DomainError("validation", "That page link is out of date. Start from the first page.");

let key: Buffer | undefined;
const macKey = () => (key ??= createHmac("sha256", env().APP_SECRET).update("work.list-cursor.v1").digest());

const mac = (binding: string, payload: string) =>
  createHmac("sha256", macKey()).update(binding).update("\u0000").update(payload).digest();

export function bindingOf(principalId: string, query: unknown): string {
  return `${principalId}:${createHash("sha256").update(JSON.stringify(query)).digest("base64url")}`;
}

export function signCursor(binding: string, values: unknown[]): string {
  const payload = Buffer.from(JSON.stringify(values)).toString("base64url");
  return `${payload}.${mac(binding, payload).toString("base64url")}`;
}

/** `validation` for anything this server didn't issue for this binding. */
export function openCursor(binding: string, cursor: string, n: number): unknown[] {
  const [payload, sig, extra] = cursor.split(".");
  if (!payload || !sig || extra !== undefined) throw stale();
  const want = mac(binding, payload);
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw stale();
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (Array.isArray(v) && v.length === n) return v;
  } catch { /* Fall through */ }
  throw stale();
}

// Sort keys travel as postgres text. Checked against its cast before it is bound, so a link signed with
// bad values is a 422, never a cast error.
const TS = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2}(:?\d{2})?)?)?$/;
const CHECK: Record<string, (s: string) => boolean> = {
  text: () => true,
  boolean: (s) => s === "true" || s === "false",
  uuid: (s) => isUuid(s),
  int: (s) => /^-?\d{1,10}$/.test(s),
  numeric: (s) => /^-?\d+(\.\d+)?$/.test(s),
  date: (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)),
  timestamptz: (s) => TS.test(s) && !Number.isNaN(Date.parse(s.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00"))),
};

export function checkCursorValues(pgTypes: string[], values: unknown[]): void {
  values.forEach((v, i) => {
    if (v === null) return;
    const ok = CHECK[pgTypes[i]!];
    if (typeof v !== "string" || !ok || !ok(v)) throw stale();
  });
}
