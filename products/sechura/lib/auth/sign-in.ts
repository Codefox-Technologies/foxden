import { sql } from "drizzle-orm";
import { one, type Tx } from "@/lib/db/tx";
import type { Id } from "@/lib/core/types";
import { admitByEmail } from "./session";

export interface ProvidedIdentity {
  issuer: string;
  subject: string;
  email: string;
  name: string | null;
}

export interface LinkPolicy {
  /** The provider asserts the person controls the address (email_verified / xms_edov). */
  emailVerified: boolean;
  /** The provider may provision for the address's domain (and, when `linkNeedsDomain`, link to it). */
  domainAllowed: boolean;
  /**
   * Whether linking an EXISTING principal by email also needs `domainAllowed`. Google: no, its address only
   * counts as verified when `hd` equals the domain. OIDC / Entra: yes, a customer-run IdP can assert any
   * address as verified.
   */
  linkNeedsDomain: boolean;
}

/**
 * Null tells the caller nothing about why.
 * - A linked `(issuer, subject)` is the ONLY way back to its principal, so a changed address never moves a
 * login onto someone else.
 * - An unlinked identity links by email only when the address is verified, only onto an active member or
 * guest with no identity at this issuer yet, and, for OIDC/Entra, only when the provider vouches for the
 * domain.
 * - A newcomer becomes a plain member, only for a verified address in an allowed domain. Promotion is
 * never a side effect of signing in.
 * Runs in the caller's transaction, with the principal row locked.
 */
export async function resolveSignIn(tx: Tx, identity: ProvidedIdentity, policy: LinkPolicy): Promise<Id | null> {
  const linked = await one<{ principal_id: Id; kind: string; deactivated_at: unknown }>(tx, sql`
    SELECT o.principal_id, p.kind, p.deactivated_at FROM oidc_identity o JOIN principal p ON p.id = o.principal_id
    WHERE o.issuer = ${identity.issuer} AND o.subject = ${identity.subject}`);
  if (linked) {
    if (linked.deactivated_at || (linked.kind !== "member" && linked.kind !== "guest")) return null;
    return linked.principal_id;
  }

  // Unlinked: the address may speak for someone only if the provider verified it.
  if (!policy.emailVerified) return null;
  const email = identity.email.trim().toLowerCase();
  const existing = await one<{ id: Id }>(tx, sql`
    SELECT p.id FROM principal p JOIN workspace w ON w.id = p.workspace_id
    WHERE p.email = ${email} AND p.kind <> 'client' ORDER BY w.created_at LIMIT 1 FOR UPDATE OF p`); // Never a client
  // A statement of its own, after the lock: a check inside the locking SELECT reads from before the wait, so
  // two first sign-ins could both link.
  if (existing && await one(tx, sql`SELECT 1 FROM oidc_identity WHERE principal_id = ${existing.id} AND issuer = ${identity.issuer}`)) return null;
  if (existing && policy.linkNeedsDomain && !policy.domainAllowed) return null;

  const domain = email.split("@")[1] ?? "";
  const principalId = await admitByEmail(tx, { email, name: identity.name, allowedDomains: policy.domainAllowed ? [domain] : [] });
  if (!principalId) return null;

  const link = await one<{ principal_id: Id }>(tx, sql`
    INSERT INTO oidc_identity (issuer, subject, principal_id, email)
    VALUES (${identity.issuer}, ${identity.subject}, ${principalId}, ${email})
    ON CONFLICT (issuer, subject) DO UPDATE SET email = oidc_identity.email
    RETURNING principal_id`);
  // A concurrent first sign-in linked this subject to someone else: refuse rather than guess.
  return link?.principal_id === principalId ? principalId : null;
}
