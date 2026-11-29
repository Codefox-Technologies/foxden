import "server-only";
import { auth } from "@/auth";
import { isDeactivated } from "@/lib/members";
import { authConfigured, defaultDomain, defaultOrgId, isAdminEmail } from "@/lib/tenancy";

/**
 * Server-side session access for route handlers. Returns the caller's tenant
 * context. When Google SSO isn't configured yet, the app runs in single-tenant
 * mode (behind nginx Basic-Auth) and everyone maps to the default org as admin —
 * so deploying this code is non-breaking until auth env is set.
 */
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
  // The account off-switch, enforced on the read side.
  //
  // Arctic's sessions are JWTs with a 30-day life and no server-side row to
  // delete, so deactivating somebody cannot invalidate the token they are
  // already holding. Checking here instead means it does not have to: every
  // route handler resolves its caller through this function, so a switched-off
  // account stops working on its next request whatever token it presents and
  // whichever `RECALL_AUTH_IMPL` minted it. The `jwt` callback drops the token
  // as well, but that only runs on refresh — this is the gate that holds now.
  if (u.id && (await isDeactivated(u.id))) return null;
  return {
    userId: u.id || "",
    orgId: u.orgId,
    role: u.role || (u.email && isAdminEmail(u.email) ? "admin" : "member"),
    email: u.email || "",
  };
}
