import { and, eq, exists, isNull, or } from "drizzle-orm";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { doorLetIn, doorRead, doorShutOut, type DoorPersonSaid } from "@codefox/shared/suite/client-door-messages.ts";
import { env, features } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { companies, contacts, leads, users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { libraryOrgId } from "./pair";

/**
 * The client door, from the client's page: which of its people can sign in and see what is shared with them. Library
 * keeps the list and the sign-in; who may let somebody in or shut them out is decided here, on every press: the
 * client's owner, a Team lead or whoever manages Fennec.
 */

const READ_TIMEOUT_MS = 4_000;
const CHANGE_TIMEOUT_MS = 10_000;

export type ClientDoor =
  /** No Library is paired, or it is a build with no door. */
  | { state: "off" }
  | { state: "silent" }
  | { state: "open"; address: string; mail: boolean; people: DoorPersonSaid[] };

function door(): { orgId: string; peer: Peer } | null {
  const { LIBRARY_ORIGIN: origin, LIBRARY_FENNEC_SECRET: secret } = env();
  const orgId = libraryOrgId();
  return features.libraryPair() && origin && secret && orgId ? { orgId, peer: { origin, secret } } : null;
}

export async function clientDoor(companyId: string): Promise<ClientDoor> {
  const to = door();
  if (!to) return { state: "off" };
  const said = await suiteCall(doorRead, { orgId: to.orgId, companyId }, { from: "fennec", to: "library", peer: to.peer, timeoutMs: READ_TIMEOUT_MS });
  if (said.ok) return { state: "open", ...said.data };
  return { state: said.why === "no_door" ? "off" : "silent" };
}

/** The colleague, when they may let this client's people in and shut them out; else null. */
export async function mayRunDoor(dbx: DbOrTx, companyId: string, userId: string): Promise<{ email: string; name: string } | null> {
  const [row] = await dbx
    .select({ email: users.email, name: users.name, role: users.role, seesTeam: users.seesTeam, owns: companies.accountOwnerId })
    .from(users)
    .innerJoin(companies, eq(companies.id, companyId))
    .where(and(eq(users.id, userId), eq(users.kind, "person"), isNull(users.disabledAt)));
  return row && (row.role === "admin" || row.seesTeam || row.owns === userId) ? { email: row.email, name: row.name } : null;
}

export type DoorChange = { ok: true; notice: string } | { ok: false; error: string };

const NOT_YOURS = "Only this client's owner or a Team lead lets its people in and shuts them out.";
const UNKNOWN = "Documents did not answer, so it is not known whether that was done. Reload the page to see who can sign in.";

export async function letClientIn(db: Db, input: { companyId: string; contactId: string; userId: string }): Promise<DoorChange> {
  const to = door();
  if (!to) return { ok: false, error: "Documents is not connected." };
  const by = await mayRunDoor(db, input.companyId, input.userId);
  if (!by) return { ok: false, error: NOT_YOURS };
  // Read from the record, never from the form: the address let in is the one everybody sees on their page.
  const [found] = await db
    .select({ id: contacts.id, first: contacts.firstName, last: contacts.lastName, email: contacts.normalizedEmail, company: companies.name })
    .from(contacts)
    .innerJoin(companies, eq(companies.id, input.companyId))
    .where(
      and(
        eq(contacts.id, input.contactId),
        isNull(contacts.archivedAt),
        or(eq(contacts.companyId, input.companyId), exists(db.select({ id: leads.id }).from(leads).where(and(eq(leads.contactId, contacts.id), eq(leads.companyId, input.companyId))))),
      ),
    );
  if (!found) return { ok: false, error: "That person is not at this client any more." };
  if (!found.email) return { ok: false, error: "They have no email address. Add one to their record first." };
  const name = [found.first, found.last].filter(Boolean).join(" ").trim() || found.email;
  const said = await suiteCall(doorLetIn, { orgId: to.orgId, company: { id: input.companyId, name: found.company }, contact: { id: found.id, name, email: found.email }, by }, { from: "fennec", to: "library", peer: to.peer, timeoutMs: CHANGE_TIMEOUT_MS });
  if (!said.ok) return { ok: false, error: UNKNOWN };
  if (said.data.state === "no_mail") return { ok: false, error: "Documents cannot send email yet, and signing in takes a code by email." };
  if (said.data.state === "bad_address") return { ok: false, error: `${found.email} is not an address a code can be sent to. Correct it on their record first.` };
  await writeAudit(db, { actorUserId: input.userId, action: "company.client_let_in", entityType: "company", entityId: input.companyId, after: { contactId: found.id } });
  return { ok: true, notice: `${name} can sign in. An email with the address is on its way to them.` };
}

export async function shutClientOut(db: Db, input: { companyId: string; personId: string; userId: string }): Promise<DoorChange> {
  const to = door();
  if (!to) return { ok: false, error: "Documents is not connected." };
  const by = await mayRunDoor(db, input.companyId, input.userId);
  if (!by) return { ok: false, error: NOT_YOURS };
  const said = await suiteCall(doorShutOut, { orgId: to.orgId, companyId: input.companyId, personId: input.personId, by }, { from: "fennec", to: "library", peer: to.peer, timeoutMs: CHANGE_TIMEOUT_MS });
  if (!said.ok) return { ok: false, error: UNKNOWN };
  if (said.data.state === "already") return { ok: true, notice: "They could not sign in any more." };
  await writeAudit(db, { actorUserId: input.userId, action: "company.client_shut_out", entityType: "company", entityId: input.companyId, after: { doorPersonId: input.personId } });
  const links = said.data.rooms + said.data.pages;
  return { ok: true, notice: `They are signed out.${links ? ` ${links === 1 ? "One room or page" : `${links} rooms and pages`} shared with their address stopped opening for them.` : ""}` };
}
