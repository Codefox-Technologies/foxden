import { roleFromGrant } from "@codefox/shared/access";
import { applySignInGrant, syncPeopleFromAdmin } from "@/lib/people/from-admin";
import { sql } from "drizzle-orm";
import type { AssertionClaims } from "@codefox/shared/assertions/types.ts";
import { SETUP_REQUIRED, firstSignIn, ownerNameToTake, type FirstSignIn, type SetupRequired } from "@codefox/shared/auth/first-owner.ts";
import { recordSecurityEvent } from "@/lib/audit/security";
import { env, peopleAdminUrl } from "@/lib/config/env";
import type { Id } from "@/lib/core/types";
import { one, pgCode, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { workspaceProfileNow } from "@/lib/in-admin";
import { nameFromEmail, staffPrincipalByEmail } from "@/lib/principals/by-email";
import { lockMembership, provisionWorkspace } from "@/lib/principals/commands";
import { claimInvitation } from "./invitations";

/**
 * "Set up" is "a workspace exists": until then the first sign-in as `SEED_OWNER_EMAIL` provisions it
 * (under the same advisory lock as `npm run provision-workspace`). Anybody else is `not_owner`, except
 * where Admin vouched for them (`admitted`): the workspace is then made with the owner as its admin, and
 * they come in as anybody does.
 */
export function firstOwnerSignIn(tx: Tx, identity: { email: string; name: string | null; admitted?: boolean }): Promise<FirstSignIn<Id>> {
  const email = identity.email.trim().toLowerCase();
  return firstSignIn<Id>(tx, {
    email,
    name: identity.name,
    admitted: identity.admitted,
    ownerEmail: env().SEED_OWNER_EMAIL,
    isSetUp: async (q: Tx) => Boolean(await one(q, sql`SELECT 1 FROM workspace LIMIT 1`)),
    claim: async (t: Tx, owner) =>
      (await provisionWorkspace(t, { name: env().ORG_NAME, timezone: (await workspaceProfileNow())?.timeZone, admin: { email: owner.email, name: owner.name?.trim() || nameFromEmail(owner.email) } })).adminId,
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const signsIn = (p: { kind: string; deactivated_at: unknown }) => !p.deactivated_at && (p.kind === "member" || p.kind === "guest");

/**
 * The principal a verified Admin assertion signs in as; `null` for an account that may not, or
 * `SETUP_REQUIRED` before first boot. In order:
 * - `app_user_id`: the only candidate when it finds one.
 * - This Admin identity's own link here (`oidc_identity`): never by email alone once linked.
 * - The address, among staff principals only, and only onto one no other Admin identity has signed in as:
 * a reused address never inherits the account.
 * - An agent, a deactivated principal, a client or the System principal is `null`, whichever way it was
 * found.
 * - A newcomer needs no domain allowlist (Admin checked its grant): a member, or what an invitation named.
 */
export async function principalForCodefox(claims: AssertionClaims): Promise<Id | null | SetupRequired> {
  const managed = !!peopleAdminUrl();
  // Somebody Admin let back in may be at the door before the worker's next look at Admin.
  if (managed && (await switchedOff(claims)))
    await syncPeopleFromAdmin().catch((e) => console.warn("[people] Admin was not read at a sign-in:", e));
  return withCommandTx(async (tx) => {
    if (claims.app_role !== "guest" && !roleFromGrant(claims.app_role)) return null;
    const id = await resolvePrincipal(tx, claims, managed);
    if (!managed || typeof id !== "string") return id;
    return (await applySignInGrant(tx, id, claims.app_role, claims.iss)) ? id : null;
  });
}

/** The person this Admin identity signs in as is switched off here. */
function switchedOff(claims: AssertionClaims): Promise<boolean> {
  return withReadSnapshot(async (tx) => !!(await one(tx, sql`
    SELECT 1 FROM principal p JOIN oidc_identity o ON o.principal_id = p.id
    WHERE o.issuer = ${claims.iss} AND o.subject = ${claims.sub} AND p.deactivated_at IS NOT NULL`)));
}

async function resolvePrincipal(tx: Tx, claims: AssertionClaims, managed: boolean): Promise<Id | null | SetupRequired> {
  const email = claims.email.trim().toLowerCase();
  const guest = claims.app_role === "guest";
  // A restricted assertion can never bootstrap the owner or bind to an existing full account. One this same
  // Admin identity already signs in as is no new binding.
  if (guest && !(await one(tx, sql`SELECT 1 FROM workspace LIMIT 1`))) return SETUP_REQUIRED;
  const eligible = (p: { kind: string; deactivated_at: unknown }, own = false) => signsIn(p) && (!guest || p.kind === "guest" || (managed && own));
  const remembered = await one<{ id: Id; kind: string; deactivated_at: unknown }>(tx, sql`
    SELECT p.id, p.kind, p.deactivated_at FROM oidc_identity o JOIN principal p ON p.id = o.principal_id
    WHERE o.issuer = ${claims.iss} AND o.subject = ${claims.sub}`);
  const first = await firstOwnerSignIn(tx, { email, name: claims.name, admitted: true });
  if (first.kind === "first_admin") return linkCodefoxIdentity(tx, claims, first.user, email);
  if (first.kind === "not_owner") return SETUP_REQUIRED;

  const ws = (await one<{ id: Id }>(tx, sql`SELECT id FROM workspace ORDER BY created_at LIMIT 1`))!;
  if (managed) await lockMembership(tx, ws.id);
  // Recorded in this transaction with the account it would have reached, never the address.
  const refused = async (subjectId: Id | null, reason: "account_disabled" | "other_identity" | "address_taken"): Promise<null> => {
    await recordSecurityEvent(tx, { kind: "sign_in.failed", channel: "ui", workspaceId: ws.id, subjectId, detail: { method: "codefox", reason } });
    return null;
  };
  if (claims.app_user_id && UUID.test(claims.app_user_id)) {
    const linked = await one<{ id: Id; kind: string; deactivated_at: unknown }>(tx, sql`
      SELECT id, kind, deactivated_at FROM principal WHERE id = ${claims.app_user_id}::uuid AND workspace_id = ${ws.id}`);
    // Admin's own link is authoritative: remember it here too, re-pointing a stale one.
    if (linked) return eligible(linked, linked.id === remembered?.id) ? linkCodefoxIdentity(tx, claims, linked.id, email, { repoint: true }) : refused(linked.id, "account_disabled");
  }
  if (remembered) return eligible(remembered, true) ? remembered.id : refused(remembered.id, "account_disabled");

  // Locked, so two identities at one address cannot both pass the "no other identity" check, which is a
  // statement of its own after the lock: one inside the locking SELECT reads from before the wait. Staff
  // only: a portal contact at this address is another identity.
  const known = await staffPrincipalByEmail(tx, ws.id, email, { forUpdate: true });
  if (known) {
    if (!eligible({ kind: known.kind, deactivated_at: known.deactivatedAt })) return refused(known.id, "account_disabled");
    const linkedElsewhere = await one(tx, sql`
      SELECT 1 FROM oidc_identity WHERE principal_id = ${known.id} AND issuer = ${claims.iss} AND subject <> ${claims.sub}`);
    // A second Admin identity at a linked person's address.
    if (linkedElsewhere) return refused(known.id, "other_identity");
    const ownName = ownerNameToTake(known, { email, name: claims.name }, env().SEED_OWNER_EMAIL, nameFromEmail(email));
    if (ownName) await tx.execute(sql`UPDATE principal SET name = ${ownName} WHERE id = ${known.id}`);
    return linkCodefoxIdentity(tx, claims, known.id, email);
  }

  const id = newId();
  try {
    // A savepoint: a staff address taken by a racing insert refuses this sign-in, and keeps its invitation.
    await tx.transaction(async (sp) => {
      const invitation = await claimInvitation(sp, email, claims.sub);
      const kind = guest || (!managed && invitation === "guest") ? "guest" : "member";
      const role = kind === "guest" ? null : managed ? claims.app_role : invitation ?? "member";
      await sp.execute(sql`
        INSERT INTO principal (id, workspace_id, kind, role, email, name)
        VALUES (${id}, ${ws.id}, ${kind}, ${role}, ${email}, ${claims.name?.trim() || nameFromEmail(email)})`);
      // As createPrincipal records its people.
      await recordSecurityEvent(sp, { kind: "principal.created", actorId: id, channel: "ui", workspaceId: ws.id, subjectId: id, detail: { kind, role, via: "codefox" } });
    });
  } catch (e) {
    if (pgCode(e) === "23505") return refused(null, "address_taken");
    throw e;
  }
  return linkCodefoxIdentity(tx, claims, id, email);
}

/** Only `app_user_id`, Admin's own link, may re-point an existing one. */
async function linkCodefoxIdentity(tx: Tx, claims: AssertionClaims, principalId: Id, email: string, opts: { repoint?: boolean } = {}): Promise<Id> {
  await tx.execute(sql`
    INSERT INTO oidc_identity (issuer, subject, principal_id, email)
    VALUES (${claims.iss}, ${claims.sub}, ${principalId}, ${email})
    ON CONFLICT (issuer, subject) DO ${opts.repoint ? sql`UPDATE SET principal_id = EXCLUDED.principal_id, email = EXCLUDED.email` : sql`NOTHING`}`);
  return principalId;
}
