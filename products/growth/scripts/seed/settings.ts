import { eq } from "drizzle-orm";
import { createInvite, openInvites } from "@/lib/auth/invite";
import { userInvites } from "@/lib/db/schema";
import type { SeedCtx } from "./ctx";

const INVITED = "noor.haddad@larkmoor-supply.example";

/**
 * Made as the People page makes it (`createInvite`: the link's digest kept, the raw token never stored).
 * Once: while it is open, nothing more is made.
 */
export async function seedSettings(ctx: Pick<SeedCtx, "db" | "tamsin">): Promise<void> {
  const { db, tamsin } = ctx;
  if ((await openInvites(db)).some((i) => i.email === INVITED)) return;
  const made = await createInvite(db, tamsin, { email: INVITED, role: "member" });
  // Still waiting however long the demo is looked at.
  await db.update(userInvites).set({ expiresAt: new Date(Date.now() + 90 * 86_400_000) }).where(eq(userInvites.id, made.id));
}
