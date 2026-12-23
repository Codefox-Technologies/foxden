import { and, eq, sql } from "drizzle-orm";
import { pairedPeer } from "@codefox/shared/env";
import { orgIdForDomain } from "@codefox/shared/tenancy";
import { allowedEmailDomains, env, type Env } from "@/lib/config/env";
import { db, type DbOrTx } from "@/lib/db/client";
import { clients } from "@/lib/db/schema/scope";
import { fennecLinks } from "@/lib/db/schema/fennec";

/**
 * Plan 06 (stage 9): whether, and as whom, a client's calls go to Fennec.
 *
 * Two keys, both required, both off by default (AGENTS.md: an apex must never silently enable a feature): the pair
 * secret `CAPE_FENNEC_SECRET` with Fennec's origin (`FENNEC_ORIGIN`, else `crm.<CODEFOX_APEX>`), and the client's own
 * switch in Settings → Recording and AI. With the secret unset nothing is sent, looked up or served, whatever a row says.
 *
 * "Off by default" is what a client with no row reads, and stays so. A NEW install whose server is already linked is
 * set up with its first client's switch on, as that client's own row (`lib/auth/automatic.ts`).
 */
export const FENNEC_DELIVER_KIND = "fennec.deliver";

/** Fennec's origin and the pair secret, or null when this instance has no link at all. */
export function fennecPeer(e: Env = env()): { origin: string; secret: string } | null {
  return pairedPeer("fennec", "CAPE_FENNEC_SECRET", e as unknown as Record<string, string | undefined>);
}

/**
 * Cape's own origin as people (and Fennec) reach it: the console's when it is not BASE_URL. A recording's `href` and
 * Fennec's "Call with Cape" both point here — the dial window must share the console's origin to reach its tab.
 */
export function capeOrigin(e: Env = env()): string {
  return (e.CAPE_CONSOLE_ORIGIN ?? e.BASE_URL).replace(/\/+$/, "");
}

/**
 * Fennec's tenant id for this deployment, as Fennec derives its own: `org_<first sign-in domain>`. Empty with no sign-in
 * domain — it was Codefox's own org on every such install — so the admin types it (the save refuses an empty one).
 */
export function defaultOrgId(e: Env = env()): string {
  const domain = allowedEmailDomains(e)[0];
  return domain ? orgIdForDomain(domain) : "";
}

import type { FennecLink } from "./settings-types";
export type { FennecLink };

/** The client's link, when it is on and the instance has the secret. */
export async function activeLink(q: DbOrTx, clientId: string, e: Env = env()): Promise<FennecLink | null> {
  if (!fennecPeer(e)) return null;
  const [row] = await q.select().from(fennecLinks).where(and(eq(fennecLinks.clientId, clientId), eq(fennecLinks.enabled, true)));
  return row ? { clientId: row.clientId, tenantId: row.tenantId, enabled: true, orgId: row.orgId, enabledAt: row.enabledAt } : null;
}

export interface ClientLinkView {
  id: string; name: string; enabled: boolean; orgId: string; enabledAt: string | null; updatedAt: string | null;
  test: { ok: boolean; detail: string | null; at: string } | null;
}

/** Whether any client is linked to Fennec: the people are Fennec's then, and Cape's own contact list steps aside. */
export async function anyFennecLink(e: Env = env()): Promise<boolean> {
  if (!fennecPeer(e)) return false;
  return (await db.select({ id: fennecLinks.clientId }).from(fennecLinks).where(eq(fennecLinks.enabled, true)).limit(1)).length > 0;
}

/** Every client of the tenant with its link (no row: off, the prefilled org id). */
export async function clientLinks(tenantId: string, e: Env = env()): Promise<ClientLinkView[]> {
  const rows = await db.select({ id: clients.id, name: clients.name, link: fennecLinks }).from(clients)
    .leftJoin(fennecLinks, eq(fennecLinks.clientId, clients.id)).where(eq(clients.tenantId, tenantId)).orderBy(clients.createdAt, clients.id);
  return rows.map(r => ({ id: r.id, name: r.name, enabled: r.link?.enabled ?? false, orgId: r.link?.orgId ?? defaultOrgId(e),
    enabledAt: r.link?.enabledAt?.toISOString() ?? null, updatedAt: r.link?.updatedAt?.toISOString() ?? null,
    test: r.link?.testedAt ? { ok: r.link.testOk === true, detail: r.link.testDetail, at: r.link.testedAt.toISOString() } : null }));
}

/** Switch a client's link. Switching it on (again) moves `enabled_at`: only calls that end from now on are sent. */
export async function putLink(tx: DbOrTx, input: { tenantId: string; clientId: string; enabled: boolean; orgId: string; userId: string }): Promise<"ok" | "not_found"> {
  const [client] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.id, input.clientId), eq(clients.tenantId, input.tenantId)));
  if (!client) return "not_found";
  await tx.insert(fennecLinks).values({ clientId: input.clientId, tenantId: input.tenantId, enabled: input.enabled, orgId: input.orgId,
    enabledAt: input.enabled ? sql`clock_timestamp()` : null, updatedBy: input.userId, updatedAt: sql`clock_timestamp()` })
    .onConflictDoUpdate({ target: fennecLinks.clientId, set: { enabled: input.enabled, orgId: input.orgId, updatedBy: input.userId,
      updatedAt: sql`clock_timestamp()`,
      // Staying on keeps its start; off clears it; on from off starts now.
      enabledAt: input.enabled ? sql`CASE WHEN ${fennecLinks.enabled} THEN ${fennecLinks.enabledAt} ELSE clock_timestamp() END` : null } });
  return "ok";
}
