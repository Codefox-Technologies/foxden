import { eq } from "drizzle-orm";
import { hashPassword } from "@codefox/shared/auth/password.ts";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * Social's part makes her, with this id, when its practice network is set. Run after every part; a run
 * that finds her sets the same password again and changes nothing else.
 */
export async function seedMemberSignIn(db: Db, { email, password }: { email: string; password: string }): Promise<User> {
  await db.insert(users).values({ id: "usr_larkmoor_jo", email, name: "Jo Park", role: "member" }).onConflictDoNothing();
  const [jo] = await db.update(users).set({ passwordHash: await hashPassword(password) }).where(eq(users.email, email)).returning();
  if (!jo || jo.role !== "member") throw new Error(`The demo's member ${email} is not a member.`);
  return jo as User;
}
