import "server-only";
import { auth } from "@/auth";
import { isDeactivated } from "@/lib/members";
import { authConfigured, defaultDomain, defaultOrgId, isAdminEmail } from "@/lib/tenancy";

/** With no sign-in configured everyone maps to the default org as admin (single-tenant mode). */
export interface SessionCtx {
  userId: string;
  orgId: string;
  role: "admin" | "member";
  email: string;
}

export async function getSessionCtx(): Promise<SessionCtx | null> {
  if (!authConfigured()) {
    const email = `system@${defaultDomain()}`;
    return { userId: "system", orgId: defaultOrgId(), role: "admin", email };
  }
  const session = await auth();
  const u = session?.user;
  if (!u?.orgId) return null;
  // The account off-switch. Sessions are 30-day JWTs with no row to delete, so every route checks here: a
  // switched-off account stops on its next request. The `jwt` callback also drops the token, but only on
  // refresh.
  if (u.id && (await isDeactivated(u.id))) return null;
  return {
    userId: u.id || "",
    orgId: u.orgId,
    role: u.role || (u.email && isAdminEmail(u.email) ? "admin" : "member"),
    email: u.email || "",
  };
}
