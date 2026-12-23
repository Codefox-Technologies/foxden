import { sql } from "drizzle-orm";
import { env, type Env } from "@/lib/config/env";
import { db, type Tx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { clients, tenants } from "@/lib/db/schema/scope";
import { ensureDefaultQueue } from "@/lib/engine/queues";
import { newId } from "@/lib/ids";
import { seedAutomaticDefaults } from "./automatic";

/**
 * The instance's one tenant, written with the first admin, or by the engine at boot (`healFirstTenant`). Never a second one: the
 * advisory lock serialises the two, and any tenant at all is left alone. `firstAdminId` is given by first setup alone: a tenant made
 * then starts connected to the rest of the suite (`./automatic.ts`).
 */
const FIRST_TENANT_LOCK_KEY = 874_233_902;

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

export async function healFirstTenant(): Promise<boolean> {
  return db.transaction(async tx => {
    const [anyone] = await tx.select({ id: users.id }).from(users).limit(1);
    if (!anyone) return false;
    return (await provisionFirstTenant(tx)).created;
  });
}
