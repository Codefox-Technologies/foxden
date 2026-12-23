import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { requireUiApproval } from "@/lib/access/capabilities";
import { findClientAccount } from "@/lib/clients/accounts";
import { addClientContact } from "@/lib/clients/contacts";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, pgCode, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { peopleAdminUrl } from "@/lib/config/env";
import { noPlaceIn, refusedBy } from "@/lib/people/copy";
import { CUSTOMERS, fennecCompany } from "./peer";

/**
 * The one thing Sechura keeps of a Fennec company is its id. A manager links, unlinks and brings contacts
 * in, in the app and recently signed in, never a machine. Nothing is brought in by itself: a contact is
 * someone outside the firm being let in.
 */
const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);
const NO_ANSWER = `${CUSTOMERS} did not answer just now. Try again in a moment.`;
const noAccess = () => invalid(noPlaceIn(CUSTOMERS, !!peopleAdminUrl()));

/** The id of the Fennec company an account is linked to, or null. */
export async function fennecCompanyIdOf(tx: Tx, accountId: Id): Promise<string | null> {
  const r = await one<{ fennec_company_id: string | null }>(tx, sql`SELECT fennec_company_id FROM client_account WHERE id = ${accountId}`);
  return r?.fennec_company_id ?? null;
}

/** One company is one account. */
export async function linkFennecCompany(actor: Actor, input: { account: string; companyId: string }): Promise<void> {
  requireUiApproval(actor);
  // Asked of Fennec, never taken from the form.
  const answer = await fennecCompany(actor, input.companyId, false);
  if (!answer) throw invalid(NO_ANSWER);
  if (answer.state === "refused") throw invalid(refusedBy(CUSTOMERS));
  if (answer.state === "no_access") throw noAccess();
  if (answer.state === "gone") throw invalid(`${CUSTOMERS} has no such company any more. Search again.`);
  const ws = actor.principal.workspaceId;
  const taken = (name: string) => invalid(`${answer.company.name} is already linked to the client account ${name}.`);
  try {
    await withCommandTx(async (tx) => {
      requireUiApproval(actor);
      const a = await findClientAccount(tx, ws, input.account);
      if (!a) throw notFound("client account");
      if (a.archivedAt) throw invalid(`${a.name} is archived: restore it before linking it.`);
      const other = await one<{ name: string }>(tx, sql`
        SELECT name FROM client_account WHERE workspace_id = ${ws} AND fennec_company_id = ${answer.company.id} AND id <> ${a.id}`);
      if (other) throw taken(other.name);
      await tx.execute(sql`UPDATE client_account SET fennec_company_id = ${answer.company.id} WHERE id = ${a.id}`);
    });
  } catch (e) {
    // Two managers linking two accounts to one company at once: the index decides.
    if (pgCode(e) === "23505") throw taken("another account");
    throw e;
  }
}

export async function unlinkFennecCompany(tx: Tx, actor: Actor, input: { account: string }): Promise<void> {
  requireUiApproval(actor);
  const a = await findClientAccount(tx, actor.principal.workspaceId, input.account);
  if (!a) throw notFound("client account");
  await tx.execute(sql`UPDATE client_account SET fennec_company_id = NULL WHERE id = ${a.id}`);
}

/**
 * Each exactly as "Add contact" would, added and not invited. Names and addresses are Fennec's own answer,
 * asked again here, never the form's. Somebody already a contact, or whose address is not one plain
 * mailbox, is left out and counted.
 */
export async function importFennecContacts(actor: Actor, input: { account: string; contactIds: string[] }): Promise<{ added: number; skipped: number }> {
  requireUiApproval(actor);
  const ws = actor.principal.workspaceId;
  const companyId = await withReadSnapshot(async (tx) => {
    const a = await findClientAccount(tx, ws, input.account);
    if (!a) throw notFound("client account");
    return fennecCompanyIdOf(tx, a.id);
  });
  if (!companyId) throw invalid(`This account is not linked to a company in ${CUSTOMERS}.`);
  const answer = await fennecCompany(actor, companyId, true);
  if (!answer) throw invalid(NO_ANSWER);
  if (answer.state === "refused") throw invalid(refusedBy(CUSTOMERS));
  if (answer.state === "no_access") throw noAccess();
  if (answer.state === "gone") throw invalid(`${CUSTOMERS} has no such company any more.`);
  const picked = new Set(input.contactIds);
  const people = answer.people.filter((p) => picked.has(p.contactId));
  if (!people.length) throw invalid("Choose at least one person to bring in.");
  return withCommandTx(async (tx) => {
    let added = 0;
    for (const p of people) {
      try {
        await addClientContact(tx, actor, { account: input.account, name: p.name, email: p.email });
        added += 1;
      } catch (e) {
        // Refused before anything is written: the rest go on.
        if (!isDomainError(e) || e.code !== "validation" || e.details?.field === "account") throw e;
      }
    }
    return { added, skipped: people.length - added };
  });
}
