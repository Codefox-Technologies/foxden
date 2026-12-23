import { resolveCname } from "node:dns/promises";
import { isIP } from "node:net";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { requireUiApproval } from "@/lib/access/capabilities";
import { env } from "@/lib/config/env";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";

/**
 * A host is accepted only when its CNAME names this instance. Only a verified host serves the portal or
 * appears in a link or a cookie. TLS is the operator's reverse proxy's. Removing a host ends the sessions
 * minted on it.
 */
export interface PortalHostView {
  id: Id; host: string; verifiedAt: Date | null; lastCheckedAt: Date | null; lastError: string | null; createdAt: Date;
}
/** Injected in tests; node:dns in the app. */
export type CnameResolver = (host: string) => Promise<string[]>;

const LABEL = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
const HOST_RE = new RegExp(`^(${LABEL}\\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$`);
const invalid = (m: string) => new DomainError("validation", m, { field: "host" });

/** PORTAL_CNAME_TARGET, else BASE_URL's host name. */
export function cnameTarget(): string {
  return (env().PORTAL_CNAME_TARGET ?? new URL(env().BASE_URL).hostname).toLowerCase().replace(/\.$/, "");
}

/** Lower case: no scheme, port, path, wildcard or IP address. */
export function normaliseHost(raw: string): string {
  const h = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!h || h.length > 253 || isIP(h) || !HOST_RE.test(h)) throw invalid("Enter a host name like portal.yourfirm.com, with no https:// or path.");
  if (h === new URL(env().BASE_URL).hostname.toLowerCase()) throw invalid("That's this app's own address; the portal already answers there.");
  return h;
}

const fromRow = (r: Record<string, unknown>): PortalHostView => ({
  id: r.id as Id, host: r.host as string, verifiedAt: toDate(r.verified_at), lastCheckedAt: toDate(r.last_checked_at),
  lastError: (r.last_error as string | null) ?? null, createdAt: toDate(r.created_at)!,
});

export async function listPortalHosts(tx: Tx, actor: Actor): Promise<PortalHostView[]> {
  requireUiApproval(actor);
  const r = await rows<Record<string, unknown>>(tx, sql`SELECT * FROM portal_host WHERE workspace_id = ${actor.principal.workspaceId} ORDER BY created_at, id`);
  return r.map(fromRow);
}

export async function addPortalHost(tx: Tx, actor: Actor, raw: string): Promise<PortalHostView> {
  requireUiApproval(actor);
  const host = normaliseHost(raw);
  if (await one(tx, sql`SELECT 1 FROM portal_host WHERE host = ${host}`)) throw invalid("That host is already added.");
  const r = await one<Record<string, unknown>>(tx, sql`
    INSERT INTO portal_host (id, workspace_id, host, created_by) VALUES (${newId()}, ${actor.principal.workspaceId}, ${host}, ${actor.principal.id})
    RETURNING *`);
  return fromRow(r!);
}

/** Every session minted on it, and every link built for it, goes with it. */
export async function removePortalHost(tx: Tx, actor: Actor, id: Id): Promise<void> {
  requireUiApproval(actor);
  const r = await rows(tx, sql`DELETE FROM portal_host WHERE id = ${id} AND workspace_id = ${actor.principal.workspaceId} RETURNING 1`);
  if (!r.length) throw notFound("host");
}

const systemResolver: CnameResolver = (host) => resolveCname(host);

/**
 * The DNS lookup runs outside any transaction. A verified host stays verified here; recheckPortalHost is
 * what takes it back.
 */
export async function verifyPortalHost(actor: Actor, id: Id, resolve: CnameResolver = systemResolver): Promise<PortalHostView> {
  const row = await withCommandTx(async (tx) => {
    requireUiApproval(actor);
    const r = await one<Record<string, unknown>>(tx, sql`SELECT * FROM portal_host WHERE id = ${id} AND workspace_id = ${actor.principal.workspaceId}`);
    if (!r) throw notFound("host");
    return fromRow(r);
  });
  if (row.verifiedAt) return row;
  const want = cnameTarget();
  let error: string | null = null;
  try {
    const targets = (await resolve(row.host)).map((t) => t.toLowerCase().replace(/\.$/, ""));
    if (!targets.includes(want)) error = `The CNAME for ${row.host} names ${targets.join(", ") || "nothing"}, not ${want}.`;
  } catch (e) {
    error = `No CNAME record found for ${row.host} (${(e as { code?: string }).code ?? "lookup failed"}). Point it at ${want}.`;
  }
  return withCommandTx(async (tx) => {
    const r = await one<Record<string, unknown>>(tx, sql`
      UPDATE portal_host SET last_checked_at = now(), last_error = ${error},
        verified_at = ${error ? null : sql`now()`}
      WHERE id = ${id} AND workspace_id = ${actor.principal.workspaceId} AND verified_at IS NULL
      RETURNING *`);
    if (!r) throw notFound("host");
    return fromRow(r);
  });
}

/** Anything else may be transient. */
const DEFINITIVE = new Set(["ENOTFOUND", "ENODATA"]);

/**
 * Before the portal mails a link built for a custom host: a domain that lapsed or was handed on would
 * carry a token to whoever holds the name now. A definitive answer takes the verification back, ending its
 * sessions and spending its links; a transient failure changes nothing. Returns whether the host still
 * serves the portal.
 */
export async function recheckPortalHost(hostId: Id, resolve: CnameResolver = systemResolver): Promise<boolean> {
  const row = await withReadSnapshot((tx) => one<{ host: string }>(tx, sql`SELECT host FROM portal_host WHERE id = ${hostId} AND verified_at IS NOT NULL`));
  if (!row) return false;
  const want = cnameTarget();
  let error: string | null = null;
  try {
    const targets = (await resolve(row.host)).map((t) => t.toLowerCase().replace(/\.$/, ""));
    if (!targets.includes(want)) error = `The CNAME for ${row.host} now names ${targets.join(", ") || "nothing"}, not ${want}.`;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (!code || !DEFINITIVE.has(code)) return true;
    error = `No CNAME record found for ${row.host} any more (${code}).`;
  }
  if (!error) return true;
  await withCommandTx(async (tx) => {
    const gone = await rows(tx, sql`
      UPDATE portal_host SET verified_at = NULL, last_checked_at = now(), last_error = ${`Unverified: ${error} Point it here again and verify it.`}
      WHERE id = ${hostId} AND verified_at IS NOT NULL RETURNING 1`);
    if (!gone.length) return;
    await tx.execute(sql`DELETE FROM portal_session WHERE host_id = ${hostId}`);
    await tx.execute(sql`UPDATE portal_magic_link SET used_at = now() WHERE host_id = ${hostId} AND used_at IS NULL`);
  });
  return false;
}
