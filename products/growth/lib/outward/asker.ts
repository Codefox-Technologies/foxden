import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

export async function nameOf(dbx: DbOrTx, userId: string | null): Promise<string> {
  if (!userId) return "Someone";
  const [row] = await dbx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  return row?.name || row?.email || "Someone";
}

export async function asker(db: DbOrTx, id: string | null): Promise<{ name: string; agent: boolean } | null> {
  if (!id) return null;
  const [row] = await db.select({ name: users.name, kind: users.kind }).from(users).where(eq(users.id, id)).limit(1);
  return row ? { name: row.name, agent: row.kind === "agent" } : { name: "An agent", agent: true };
}
