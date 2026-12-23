import { askPeer, suiteCall } from "@codefox/shared/suite/call.ts";
import { contactWorthKnowing, leadFromCall } from "@codefox/shared/suite/fennec-messages.ts";
import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { offeredOrOwnCall } from "@/lib/agent/session";
import { displayCallerNumber } from "@/lib/calls/display";
import { visibleSql, type Viewer } from "@/lib/calls/query";
import { env, type Env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { contactView, fennecRecordUrl, offerContact, type ContactView } from "./contact-view";
import { matchesFor, soleContact } from "./lookup";
import { activeLink, capeOrigin, fennecPeer } from "./settings";
import { CUSTOMERS } from "@/lib/place-names";

/**
 * An unknown caller becomes a lead: where a call says "Not in Fennec", a person in Cape adds the caller
 * to Fennec as a lead, with the call's number, the name they typed if they asked for it, and a link back to the call.
 * Asked by Cape's server, never the browser, as `lead.from_call`, and
 * only for a client whose Fennec link is on: with no pair, or the client's switch off, nothing is offered or sent.
 */
/** A person pressed it and waits for the answer, so longer than a ringing card's lookup. */
const LEAD_BUDGET_MS = 10_000;
/** Asked beside the card, never in a call's way: the card is drawn and answered without it. Fennec may ask Arctic first. */
const KNOW_BUDGET_MS = 5_000;

export const CALL_ID = /^int_[A-Za-z0-9]{16}$/;
/** What "Add as a lead" takes: the call, and the caller's name when the person asked for it. */
export const leadInput = z.object({
  interactionId: z.string().regex(CALL_ID).describe("The call (int_…), from list_calls or list_my_offers."),
  name: z.string().trim().min(1).max(200).optional().describe("The caller's name, when you asked for it. Left out, the lead is named by its number."),
}).strict();

type Fetch = typeof fetch;
type Opts = { env?: Env; fetchImpl?: Fetch };
type Scope = { tenantId: string; clientId: string; e164: string | null };

/**
 * The call's client and number, for a person who may see the call: one she had a leg on (a lead or a manager: any
 * call, `visibleSql`), or one ringing for her now (`offeredOrOwnCall`). Null: no such call, or not hers to see.
 */
async function callScope(tenantId: string, viewer: Viewer, interactionId: string): Promise<Scope | null> {
  const [row] = await db.execute<{ client_id: string; e164: string | null; visible: boolean }>(sql`
    SELECT i.client_id, cn.e164, ${visibleSql(viewer)} AS visible FROM interactions i
    LEFT JOIN caller_numbers cn ON cn.interaction_id = i.id AND cn.number_class = 'presented'
    WHERE i.id = ${interactionId} AND i.tenant_id = ${tenantId}`);
  if (!row || !(row.visible || await offeredOrOwnCall(tenantId, viewer.id, interactionId))) return null;
  return { tenantId, clientId: row.client_id, e164: row.e164 };
}

/**
 * Who Fennec has on a call's number, for a card that holds no answer of its own (the wrap-up of a call she dialled, or
 * after a reload): people, nobody (`people` empty, so the caller can be added as a lead), or null while the client is
 * not linked, the number was withheld, or Fennec has not answered. `not_found`: not a call this person may see.
 */
export async function callFennecContact(tenantId: string, viewer: Viewer, interactionId: string, opts: Opts = {}): Promise<{ contact: ContactView | null } | "not_found"> {
  const scope = await callScope(tenantId, viewer, interactionId);
  if (!scope) return "not_found";
  const e = opts.env ?? env();
  if (!scope.e164 || !(await activeLink(db, scope.clientId, e))) return { contact: null };
  return { contact: offerContact(await matchesFor({ ...scope, e164: scope.e164 }, { env: e, fetchImpl: opts.fetchImpl })) };
}

/**
 * What is worth knowing before talking to a call's caller: what they have not answered, what is still to do for them
 * and what was last said, in Fennec's words. Asked in this person's name each time and never kept: Fennec answers
 * nothing to somebody who may not open it. Empty for two or more people on the number (never a guess between them),
 * and whenever there is nobody to ask or no answer.
 */
export async function callWorthKnowing(tenantId: string, viewer: Viewer & { email: string }, interactionId: string, opts: Opts = {}): Promise<{ know: string[] } | "not_found"> {
  const scope = await callScope(tenantId, viewer, interactionId);
  if (!scope) return "not_found";
  const e = opts.env ?? env();
  const peer = fennecPeer(e);
  if (!peer || !scope.e164 || !(await activeLink(db, scope.clientId, e))) return { know: [] };
  const contact = soleContact(await matchesFor({ ...scope, e164: scope.e164 }, { env: e, fetchImpl: opts.fetchImpl }));
  if (!contact) return { know: [] };
  const said = await suiteCall(contactWorthKnowing, { reader: viewer.email, contactIds: [contact.contactId] },
    { from: "cape", to: "fennec", peer, timeoutMs: KNOW_BUDGET_MS, fetchImpl: opts.fetchImpl });
  return { know: said.ok ? said.data.records[0]?.lines ?? [] : [] };
}

export type LeadRefusal = { ok: false; status: number; code: string; message: string };

/**
 * "Add as a lead": Fennec opens the lead (the same one on a second press for the same call), owned by the Fennec user
 * with this person's email when there is one. Then Fennec is asked about the number again, so the card, the calls list
 * and the next ring all name the lead; when that ask does not land in time the answer is the lead alone, by the name
 * typed (else the number), linking the lead on Cape's own Fennec origin. Logged here as `call.fennec_lead`; Fennec
 * keeps its own `lead.from_cape`.
 */
export async function addCallAsLead(tenantId: string, user: Viewer & { email: string }, input: { interactionId: string; name: string | null },
  meta: RequestMeta, opts: Opts = {}): Promise<{ ok: true; contact: ContactView; created: boolean } | LeadRefusal> {
  const scope = await callScope(tenantId, user, input.interactionId);
  if (!scope) return { ok: false, status: 404, code: "not_found", message: "That call is not one you can open." };
  const e = opts.env ?? env();
  const peer = fennecPeer(e);
  if (!peer || !(await activeLink(db, scope.clientId, e))) return { ok: false, status: 409, code: "fennec_link_off", message: `This client’s calls are not linked to ${CUSTOMERS}.` };
  if (!scope.e164) return { ok: false, status: 409, code: "number_withheld", message: "The caller withheld their number, so there is nothing to add them by." };
  const e164 = scope.e164;
  const answer = await askPeer(leadFromCall,
    { callId: input.interactionId, callUrl: `${capeOrigin(e)}/calls/${encodeURIComponent(input.interactionId)}`, e164, name: input.name, staffEmail: user.email },
    { from: "cape", to: "fennec", peer, timeoutMs: LEAD_BUDGET_MS, fetchImpl: opts.fetchImpl });
  if (!answer.ok) return { ok: false, status: 502, code: "fennec_unreachable", message: `${CUSTOMERS} did not answer. Try again in a moment.` };
  const lead = answer.data;
  await logAccess(db, { userId: user.id, action: "call.fennec_lead", subject: `call:${input.interactionId}`, meta,
    detail: { clientId: scope.clientId, leadId: lead.leadId, created: lead.created } });
  const named = contactView(await matchesFor({ ...scope, e164 }, { env: e, fetchImpl: opts.fetchImpl, force: true, maxAgeMs: 0 }).catch(() => null));
  return { ok: true, created: lead.created, contact: named ?? { people: [{ name: input.name ?? displayCallerNumber(e164), company: null,
    url: fennecRecordUrl(peer.origin, { contactId: lead.contactId, record: { kind: "lead", id: lead.leadId } }), kind: null, stage: null, owner: null, libraryUrl: null }] } };
}
