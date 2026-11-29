/** Who an operator's script acts as: an active person in this install, named by address (`--as`). */
import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";

export async function operator(db: DbOrTx, email: string | undefined): Promise<Viewer & { email: string }> {
  if (!email) throw new Error("Say who the script acts as: --as <their address>.");
  const [u] = await db
    .select({ id: users.id, organisationId: users.organisationId, role: users.role, email: users.email })
    .from(users)
    .where(and(eq(users.email, email.trim().toLowerCase()), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (!u) throw new Error(`Nobody active here has the address ${email}.`);
  return u;
}

/** The importing person, when they are an active admin of the organisation they act in; else null (§5.5: import needs admin). */
export async function adminImporter(db: DbOrTx, viewer: Viewer): Promise<(Viewer & { email: string }) | null> {
  const [me] = await db
    .select({ id: users.id, organisationId: users.organisationId, email: users.email })
    .from(users)
    .where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), eq(users.role, "admin"), isNull(users.deactivatedAt)));
  return me ? { ...me, role: "admin" } : null;
}
