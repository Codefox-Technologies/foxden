import { sql } from "drizzle-orm";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";
import type { InvitationMailer } from "@/modules/email/send";
import { GrantRefused, grantsForIdentity } from "@/modules/grants/service";
import { PersonAccessPartlySaved, savePersonAccess } from "@/modules/grants/person-access";
import { findByEmail } from "@/modules/identities/service";
import { MAX_PEOPLE, type BroughtIn, type Invitee } from "./people";
import { InvitationRefused, assertInvitable, createInvitation, markInvitationMailed, openInvitationFor } from "./service";

/**
 * Nothing is ever taken away or lowered here: a level a person already holds is left as it is.
 * **Mail leaves only when `send` is true and a sender was handed in**, and only the Owner's press of the
 * button that says it emails people sets `send`. Where no mail went out the answer carries the link; a link
 * that was emailed is not also returned.
 * Every person is their own outcome: one refusal never blocks the others, and the levels are checked for the
 * whole list before the first row is written.
 */

/**
 * A second Invite for the same address and levels inside this window is the same press twice: the invitation
 * stands. Otherwise the second would replace the first link while its mail is on its way.
 */
const SAME_PRESS_MS = 60_000;

const MAIL_ON_ITS_WAY_MS = 15_000;

const GIVE_UP_AFTER = 3;

interface BringInInput {
  people: readonly Invitee[];
  orgId: string;
  apps: ReadonlyArray<{ app: AppId; role: string }>;
  actorIdentityId: string;
  /** True only because a person pressed the button that says people are emailed. */
  send: boolean;
}

export { MAX_PEOPLE, parseAddresses, type BroughtIn, type Invitee } from "./people";

export async function bringPeopleIn(
  db: Db,
  input: BringInInput,
  /** The sender for this act, or null when this server has none (`invitationMailer`). */
  mailer: InvitationMailer | null,
  productName: (app: AppId) => string = (app) => app,
): Promise<BroughtIn[]> {
  if (input.people.length === 0) throw new InvitationRefused("invitation_not_found", "Name at least one email address.");
  if (input.people.length > MAX_PEOPLE) {
    throw new InvitationRefused("invitation_not_found", `That is ${input.people.length} people. Invite up to ${MAX_PEOPLE} at a time.`);
  }
  // A level nobody can be given refuses the act before anything is written.
  await assertInvitable(db, input.orgId, input.apps);

  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  const asked = input.send ? (mailer ? "send" : "no_sender") : "not_asked";
  let failedInARow = 0;
  const deliver = async (to: string, url: string, kind: "invitation" | "access", apps: BroughtIn["apps"], key: string): Promise<boolean> => {
    if (!mailer || failedInARow >= GIVE_UP_AFTER) return false;
    const sent = await mailer(to, url, { kind, products: apps.filter((entry) => entry.app !== "management").map((entry) => productName(entry.app)), key });
    if (sent.ok) {
      failedInARow = 0;
      return true;
    }
    failedInARow += 1;
    // The provider's words go to the server log, never to a screen or a tool's answer.
    console.error(`[invite] mail to @${to.slice(to.lastIndexOf("@") + 1)} did not go out: ${sent.detail ?? "unknown"}`);
    return false;
  };

  const out: BroughtIn[] = [];
  for (const person of input.people) {
    const email = person.email.trim().toLowerCase();
    const existing = await findByEmail(db, email);

    if (existing) {
      if (existing.kind === "agent") {
        out.push({ email, result: "refused", apps: [], mail: "none", note: "This is an agent's address. Give an agent access on its own record." });
        continue;
      }
      if (existing.orgId !== input.orgId) {
        out.push({ email, result: "refused", apps: [], mail: "none", note: "Already has an account in another organization. Change their access on their record." });
        continue;
      }
      if (existing.status !== "active") {
        out.push({ email, result: "refused", apps: [], mail: "none", note: "Suspended. Reinstate them on their record first; nothing was given or sent." });
        continue;
      }
      const held = new Set((await grantsForIdentity(db, existing.id)).map((grant) => grant.app));
      const given: BroughtIn["apps"] = [];
      const refusals: string[] = [];
      // Each through the People record's own save, so a product that refuses does not stop the rest. Admin's level
      // first: becoming an Owner gives every product.
      const missing = input.apps.filter((entry) => !held.has(entry.app)).sort((a, b) => Number(b.app === "management") - Number(a.app === "management"));
      for (const entry of missing) {
        try {
          const done = await savePersonAccess(db, { identityId: existing.id, levels: [[entry.app, entry.role]], actorIdentityId: input.actorIdentityId });
          given.push(...done.filter((row) => row.role !== ""));
        } catch (error) {
          if (error instanceof PersonAccessPartlySaved) {
            given.push(...error.done.filter((row) => row.role !== ""));
            refusals.push(`${productName(entry.app)}: ${error.refusal.message}`);
          } else if (error instanceof GrantRefused) {
            refusals.push(`${productName(entry.app)}: ${error.message}`);
          } else throw error;
        }
      }
      if (given.length === 0) {
        out.push(
          refusals.length > 0
            ? { email, result: "refused", apps: [], mail: "none", note: refusals.join(" ") }
            : { email, result: "unchanged", apps: [], mail: "none", note: "Already here, with all of this. A level they hold is changed on their record." },
        );
        continue;
      }
      let mail: BroughtIn["mail"] = asked === "send" ? "failed" : asked;
      if (asked === "send" && (await deliver(email, `${origin}/profile`, "access", given, `access:${existing.id}:${Math.floor(Date.now() / SAME_PRESS_MS)}`))) {
        mail = "sent";
        await writeAudit(db, { actorIdentityId: input.actorIdentityId, action: "identity.access_mailed", entityType: "identity", entityId: existing.id });
      }
      out.push({ email, result: "given", apps: given, mail, ...(refusals.length > 0 ? { note: `Not given: ${refusals.join(" ")}` } : {}) });
      continue;
    }

    // Looking and making are one step under a lock on the address, so two presses that arrive together cannot both
    // make a link. A link that was not mailed may still be asked for by mail at once, and that replaces it.
    let made: { invitation: Awaited<ReturnType<typeof createInvitation>> } | { unchanged: { mailed: boolean } };
    try {
      made = await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`codefox-admin:invite:${email}`}))`);
        const open = await openInvitationFor(tx, email);
        const age = open ? Date.now() - open.createdAt.getTime() : Infinity;
        // An unmailed link a few seconds old may be the first press's, its mail still on its way: it stands too.
        if (open && age < SAME_PRESS_MS && sameApps(open.apps, input.apps) && (open.mailedAt !== null || asked !== "send" || age < MAIL_ON_ITS_WAY_MS)) {
          return { unchanged: { mailed: open.mailedAt !== null } };
        }
        return { invitation: await createInvitation(tx, { email, orgId: input.orgId, name: person.name ?? null, apps: [...input.apps], actorIdentityId: input.actorIdentityId }) };
      });
    } catch (error) {
      if (!(error instanceof InvitationRefused)) throw error;
      out.push({ email, result: "refused", apps: [], mail: "none", note: error.message });
      continue;
    }
    if ("unchanged" in made) {
      out.push({
        email,
        result: "unchanged",
        apps: [...input.apps],
        mail: "none",
        note: made.unchanged.mailed
          ? "Invited and emailed a moment ago. Nothing was sent again."
          : "Invited a moment ago, and that link still works. Nothing was made or sent again; ask again in a minute.",
      });
      continue;
    }
    const { invitation } = made;
    const replacedEarlier = invitation.replaced.length > 0;
    if (asked === "send" && (await deliver(email, invitation.url, "invitation", [...input.apps], `invite:${invitation.id}`))) {
      await markInvitationMailed(db, invitation.id, input.actorIdentityId);
      out.push({ email, result: "invited", apps: [...input.apps], mail: "sent", replacedEarlier });
      continue;
    }
    out.push({ email, result: "invited", apps: [...input.apps], mail: asked === "send" ? "failed" : asked, url: invitation.url, replacedEarlier });
  }
  return out;
}

function sameApps(a: ReadonlyArray<{ app: string; role: string }>, b: ReadonlyArray<{ app: string; role: string }>): boolean {
  const key = (rows: ReadonlyArray<{ app: string; role: string }>) => rows.map((row) => `${row.app}:${row.role}`).sort().join(",");
  return key(a) === key(b);
}

/**
 * Each product's own word, copied to the same product and no other. Admin's own level is never copied: nobody
 * becomes an Owner by resemblance.
 */
export async function levelsLike(db: Db, identityId: string, offered: readonly AppId[]): Promise<Array<{ app: AppId; role: string }>> {
  const held = await grantsForIdentity(db, identityId);
  return held.filter((grant) => grant.app !== "management" && offered.includes(grant.app)).map(({ app, role }) => ({ app, role }));
}
