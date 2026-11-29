import { sql } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import { db, type Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { clients, tenants } from "@/lib/db/schema/scope";
import { ensureDefaultQueue } from "@/lib/engine/queues";
import { newId } from "@/lib/ids";
import { seedAutomaticDefaults } from "./automatic";

/**
 * The instance's one tenant (production's first day had none, so every screen that asks `theTenant()`
 * answered 409 `tenant_ambiguous`). M1 is one tenant with one client — the operator's own organisation, `ORG_NAME` —
 * and that client's default queue (0012). Everything else a tenant has is "no row = the defaults" (recording and AI
 * policy, calling, hours, limits, the Fennec link) or made by the first decision that needs it (reservation scopes).
 *
 * Written in the same transaction as the first admin (`bootstrapAdmin`), so `/setup` leaves a whole install; and by
 * the engine at boot (`healFirstTenant`), for an install that passed `/setup` before this existed. Never a second
 * tenant: the advisory lock serialises the two, and any tenant at all is left alone (`soleTenantId` stays one).
 *
 * `firstAdminId` is given by first setup alone (the two callers that make the first manager in this transaction): a
 * tenant made then starts connected to the rest of the suite (`./automatic.ts`). The heal gives none, so
 * an install from before keeps "no row = the defaults".
 */
const FIRST_TENANT_LOCK_KEY = 874_233_902;

/** The tenant's id: the one already there, or the one made now (`created`). */
export async function provisionFirstTenant(tx: Tx, opts: { name?: string; firstAdminId?: string; env?: Env } = {}): Promise<{ tenantId: string; created: boolean }> {
  const name = opts.name ?? env().ORG_NAME;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${FIRST_TENANT_LOCK_KEY})`);
  const [existing] = await tx.select({ id: tenants.id }).from(tenants).limit(1);
  if (existing) return { tenantId: existing.id, created: false };
  const tenantId = newId("tnt"), clientId = newId("cli");
  await tx.insert(tenants).values({ id: tenantId, name });
  await tx.insert(clients).values({ id: clientId, tenantId, name });
  await ensureDefaultQueue(tx, tenantId, clientId);
  if (opts.firstAdminId) await seedAutomaticDefaults(tx, { tenantId, clientId, firstAdminId: opts.firstAdminId }, opts.env);
  return { tenantId, created: true };
}

/** Engine boot: past first boot (a user exists) and still no tenant, make it. A no-op otherwise. */
export async function healFirstTenant(): Promise<boolean> {
  return db.transaction(async tx => {
    const [anyone] = await tx.select({ id: users.id }).from(users).limit(1);
    if (!anyone) return false;
    return (await provisionFirstTenant(tx)).created;
  });
}
