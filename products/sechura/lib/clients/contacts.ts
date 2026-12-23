import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { requireCapability, requireUiApproval } from "@/lib/access/capabilities";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { sendMail } from "@/lib/email/transport";
import { portalLinkMessage } from "@/lib/portal/auth/email";
import { recheckPortalHost } from "@/lib/portal/auth/hosts";
import { canonicalPortalOrigin } from "@/lib/portal/auth/request";
import { issuePortalLink, portalLinkUrl } from "@/lib/portal/auth/magic-link";
import { portalFirmName, portalSettings } from "@/lib/portal/auth/settings";
import { mailboxKey, normalizeAddress } from "@/lib/principals/mailbox";
import { findClientAccount } from "./accounts";
import { assertMayInvite, limitInvites } from "./lead";

/**
 * Each contact belongs to exactly one account: a person at two customers is two principals, and may share
 * an address with a staff member. Only an admin, in the app, recently signed in, adds or changes one; a
 * board's owner may invite one already added (lead.ts). Contacts never appear on staff surfaces and never
 * reach the staff access path.
 */
export interface ClientContact {
  id: Id; accountId: Id; accountKey: string; accountName: string;
  name: string; email: string; active: boolean; hasPassword: boolean; createdAt: Date;
}

const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);

const SELECT = sql`
  SELECT p.id, p.name, p.email, p.deactivated_at, p.created_at, a.id AS account_id, a.key AS account_key, a.name AS account_name,
         EXISTS (SELECT 1 FROM portal_password pw WHERE pw.principal_id = p.id) AS has_password
  FROM principal p JOIN client_account a ON a.id = p.client_account_id`;
const fromRow = (r: Record<string, unknown>): ClientContact => ({
  id: r.id as Id, accountId: r.account_id as Id, accountKey: r.account_key as string, accountName: r.account_name as string,
  name: r.name as string, email: r.email as string, active: r.deactivated_at === null, hasPassword: r.has_password as boolean,
  createdAt: toDate(r.created_at)!,
});

async function contactOf(tx: Tx, workspaceId: Id, principalId: Id): Promise<ClientContact> {
  const r = await one<Record<string, unknown>>(tx, sql`${SELECT} WHERE p.id = ${principalId} AND p.workspace_id = ${workspaceId} AND p.kind = 'client'`);
  if (!r) throw notFound("contact");
  return fromRow(r);
}

/** Admins only, in the app: addresses are personal data, never for a machine channel. */
export async function listClientContacts(tx: Tx, actor: Actor, accountKey: string): Promise<ClientContact[]> {
  requireCapability(actor, "members.manage");
  const a = await findClientAccount(tx, actor.principal.workspaceId, accountKey);
  if (!a) throw notFound("client account");
  const r = await rows<Record<string, unknown>>(tx, sql`${SELECT} WHERE p.client_account_id = ${a.id} AND p.kind = 'client' ORDER BY lower(p.name), p.id`);
  return r.map(fromRow);
}

export async function addClientContact(tx: Tx, actor: Actor, input: { account: string; name: string; email: string }): Promise<ClientContact> {
  requireUiApproval(actor);
  const ws = actor.principal.workspaceId;
  const a = await findClientAccount(tx, ws, input.account);
  if (!a) throw invalid(`There's no client account "${input.account}".`, { field: "account" });
  if (a.archivedAt) throw invalid(`${a.name} is archived: restore it before adding contacts.`, { field: "account" });
  return contactOf(tx, ws, await insertContact(tx, ws, a, input, false));
}

async function insertContact(tx: Tx, ws: Id, a: { id: Id; name: string }, input: { name: string; email: string }, deactivated: boolean): Promise<Id> {
  const name = input.name?.trim() ?? "";
  if (!name || name.length > 200) throw invalid("A contact needs a name of 1 to 200 characters.", { field: "name" });
  // One plain mailbox: a contact is a potential approver, so the address is exactly what mail is sent to,
  // never a list or a display name.
  const email = normalizeAddress(input.email ?? "");
  if (!email) throw invalid("That isn't one plain email address (no name, list or comment).", { field: "email" });
  // Two spellings that reach one mailbox (a +tag, Gmail's dots, an IDN domain) are one contact. The account
  // row is locked so two adds can't both pass.
  await tx.execute(sql`SELECT 1 FROM client_account WHERE id = ${a.id} FOR UPDATE`);
  const key = mailboxKey(email);
  const existing = await rows<{ email: string }>(tx, sql`SELECT email FROM principal WHERE client_account_id = ${a.id} AND kind = 'client'`);
  if (existing.some((e) => mailboxKey(e.email) === key))
    throw invalid(`${a.name} already has a contact at that mailbox.`, { field: "email" });
  const id = newId();
  await tx.execute(sql`
    INSERT INTO principal (id, workspace_id, kind, role, email, name, client_account_id, deactivated_at)
    VALUES (${id}, ${ws}, 'client', NULL, ${email}, ${name}, ${a.id}, ${deactivated ? sql`now()` : null})`);
  return id;
}

/** Deactivating ends the contact's portal sessions at once; reactivating needs a live account. */
export async function setClientContactActive(tx: Tx, actor: Actor, input: { principalId: Id; active: boolean }): Promise<void> {
  requireUiApproval(actor);
  const c = await contactOf(tx, actor.principal.workspaceId, input.principalId);
  if (input.active) {
    const a = await one<{ archived: boolean }>(tx, sql`SELECT archived_at IS NOT NULL AS archived FROM client_account WHERE id = ${c.accountId}`);
    if (a?.archived) throw invalid(`${c.accountName} is archived: restore it first.`);
  }
  await tx.execute(sql`UPDATE principal SET deactivated_at = ${input.active ? null : sql`now()`} WHERE id = ${c.id}`);
  if (!input.active) await tx.execute(sql`DELETE FROM portal_session WHERE principal_id = ${c.id}`);
}

/**
 * Lasts 7 days, once. Only while the portal is on. The link is built from the portal's canonical origin,
 * never from anything a request said.
 */
export async function inviteClientContact(actor: Actor, input: { principalId: Id }): Promise<void> {
  await withReadSnapshot((tx) => assertMayInvite(tx, actor, input.principalId));
  limitInvites(actor);
  // Checked again before a link is built for it: a host that no longer points here is unverified, and the
  // next one (or BASE_URL) is used.
  for (;;) {
    const o = await withReadSnapshot((tx) => canonicalPortalOrigin(tx, actor.principal.workspaceId));
    if (!o.hostId || (await recheckPortalHost(o.hostId))) break;
  }
  const message = await withCommandTx(async (tx) => {
    await assertMayInvite(tx, actor, input.principalId);
    const ws = actor.principal.workspaceId;
    const c = await contactOf(tx, ws, input.principalId);
    if (!c.active) throw invalid(`${c.name} is deactivated.`);
    if ((await one<{ archived: boolean }>(tx, sql`SELECT archived_at IS NOT NULL AS archived FROM client_account WHERE id = ${c.accountId}`))?.archived)
      throw invalid(`${c.accountName} is archived: restore it before inviting its contacts.`);
    const settings = await portalSettings(tx, ws, { lock: true }); // A switch-off spends this invitation too.
    if (!settings.enabled) throw invalid("The client portal is off. Turn it on before inviting anyone.", { reason: "portal_off" });
    const origin = await canonicalPortalOrigin(tx, ws);
    const token = await issuePortalLink(tx, { workspaceId: ws, email: c.email, kind: "invite", hostId: origin.hostId });
    return portalLinkMessage({ to: c.email, url: portalLinkUrl(origin, token), kind: "invite", firm: await portalFirmName(tx, ws, settings), words: settings.words });
  });
  if (!(await sendMail(message)).sent) throw invalid(MAIL_OFF_COPY);
}
