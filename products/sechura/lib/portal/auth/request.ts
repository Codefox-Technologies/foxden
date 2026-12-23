import { sql } from "drizzle-orm";
import { isSameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/lib/config/env";
import type { Id } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";

/**
 * The portal answers on BASE_URL's host and on each VERIFIED custom host, nowhere else (404). Every link,
 * redirect and cookie is built from the origin resolved here: the request's host only selects among hosts
 * already known, so a spoofed one picks nothing new. Read from X-Forwarded-Host when present, else Host,
 * as Next does.
 */
export interface PortalOrigin {
  /** BASE_URL's origin, or BASE_URL's scheme on a verified custom host. */
  origin: string;
  /** Null for BASE_URL's host. */
  hostId: Id | null;
  workspaceId: Id;
}

export function requestHostOf(headers: Pick<Headers, "get">, url?: string): string | null {
  const raw = headers.get("x-forwarded-host")?.split(",")[0] ?? headers.get("host") ?? (url ? new URL(url).host : null);
  const h = raw?.trim().toLowerCase();
  return h || null;
}

export async function resolvePortalOrigin(tx: Tx, requestHost: string | null): Promise<PortalOrigin | null> {
  if (!requestHost) return null;
  const base = new URL(env().BASE_URL);
  const host = requestHost.trim().toLowerCase();
  if (host === base.host.toLowerCase()) {
    const ws = await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`);
    return ws ? { origin: base.origin, hostId: null, workspaceId: ws.id } : null;
  }
  const name = host.replace(/:\d+$/, "");
  const row = await one<{ id: Id; host: string; workspace_id: Id }>(tx, sql`
    SELECT id, host, workspace_id FROM portal_host WHERE host = ${name} AND verified_at IS NOT NULL`);
  return row ? { origin: `${base.protocol}//${row.host}`, hostId: row.id, workspaceId: row.workspace_id } : null;
}

/** The earliest verified custom host, else BASE_URL. */
export async function canonicalPortalOrigin(tx: Tx, workspaceId: Id): Promise<PortalOrigin> {
  const base = new URL(env().BASE_URL);
  const row = await one<{ id: Id; host: string }>(tx, sql`
    SELECT id, host FROM portal_host WHERE workspace_id = ${workspaceId} AND verified_at IS NOT NULL ORDER BY verified_at, id LIMIT 1`);
  return row ? { origin: `${base.protocol}//${row.host}`, hostId: row.id, workspaceId } : { origin: base.origin, hostId: null, workspaceId };
}

/** A cookie-setting POST must come from the portal origin it is for (login CSRF). */
export function portalSameOrigin(headers: Pick<Headers, "get">, origin: PortalOrigin): boolean {
  return isSameOrigin({ origin: headers.get("origin"), secFetchSite: headers.get("sec-fetch-site") }, origin.origin, "fetch-metadata");
}

export const isSecureOrigin = (o: PortalOrigin) => o.origin.startsWith("https:");
