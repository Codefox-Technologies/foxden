// A layout is not an auth boundary in Next.js. Every page under (admin) must
// call this guard itself even though the shared layout also calls it for chrome.
import { eq, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sessionDigest } from "@codefox/shared/auth/db-session.ts";
import type { User } from "@/lib/auth/bootstrap";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { auth } from "@/lib/auth/kit";
import type { StepUpActor } from "@/lib/auth/reauth";
import { db } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";

export async function requirePageUser(nextPath?: string): Promise<User> {
  return auth.pageUser(nextPath);
}

/** The signed-in administrator, or a redirect to the forms home. */
export async function requireAdminPageUser(): Promise<User> {
  const user = await requirePageUser();
  if (user.role !== "admin") redirect("/forms");
  return user;
}

/** The signed-in administrator plus their CURRENT session row (the step-up stamp lives there) and whether they have a password. */
export async function requireStepUpActor(): Promise<StepUpActor> {
  const user = await requireAdminPageUser();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const [row] = token
    ? await db
        .select({
          id: sessions.id,
          reauthAt: sessions.reauthAt,
          codefoxSid: sessions.codefoxSid,
          hasPassword: sql<boolean>`${users.passwordHash} is not null`,
        })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(eq(sessions.id, sessionDigest(token)))
    : [];
  if (!row) redirect("/login");
  const { hasPassword, ...session } = row;
  return { userId: user.id, session, hasPassword };
}
