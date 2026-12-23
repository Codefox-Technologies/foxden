import "server-only";
import { getCurrentAdmin, getCurrentIdentity } from "@/lib/session";
import type { Decider } from "@/modules/suite-waiting/service";

/** An Owner decides for agents. Null when signed out. */
export async function currentDecider(): Promise<(Decider & { email: string }) | null> {
  const [identity, admin] = await Promise.all([getCurrentIdentity(), getCurrentAdmin()]);
  return identity && { identityId: identity.identityId, email: identity.email, owner: admin?.role === "owner" };
}
