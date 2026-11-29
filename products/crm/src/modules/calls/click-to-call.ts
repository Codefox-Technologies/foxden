import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { contacts, users } from "@/db/schema";
import { features } from "@/config/env";
import { normalizePhone } from "@/common/normalize";
import { cloudtalkBasicAuth, findAgentIdByEmail, makeCall } from "./cloudtalk";

/**
 * Click-to-call orchestration. The client says "call this contact's <field>" (or
 * names one of the contact's numbers, which must match one on the record); the
 * server reads the actual number off the contact (never a client-supplied number
 * — so a crafted request can't dial an arbitrary line through the rep's CloudTalk),
 * enforces Do-Not-Call server-side, normalizes to E.164, and rings via CloudTalk.
 *
 * `not_configured` / `no_agent` are the two "fall back to the ct+tel: desktop
 * link" outcomes (the API path isn't available for this rep); everything else is
 * either a real call or a state the rep should see (offline / busy / DNC).
 */

/** The three phone columns a contact carries — whitelisted, so only these dial. */
export const CALLABLE_FIELDS = ["phone", "directPhone", "hqPhone"] as const;
export type CallableField = (typeof CALLABLE_FIELDS)[number];

/**
 * The numbers a person can be rung on, best first — the mobile, the direct line,
 * then the switchboard — each normalised as it would be dialled. Nothing at all
 * for a Do-Not-Call contact. The server still re-checks when a call is placed;
 * this decides what is offered.
 */
export function callableNumbers(contact: {
  phone: string | null;
  directPhone: string | null;
  hqPhone: string | null;
  doNotCall: boolean;
}): Array<{ field: CallableField; e164: string }> {
  if (contact.doNotCall) return [];
  return CALLABLE_FIELDS.flatMap((field) => {
    const e164 = normalizePhone(contact[field]);
    return e164 ? [{ field, e164 }] : [];
  });
}

export type StartCallResult =
  | { ok: true; dialled: { field: CallableField; number: string } }
  | {
      ok: false;
      reason:
        | "do_not_call"
        | "number_not_on_record"
        | "field_number_mismatch"
        | "no_number"
        | "invalid_number"
        | "no_agent"
        | "not_configured"
        | "agent_offline"
        | "agent_busy"
        | "rate_limited"
        | "error";
      detail?: string;
    };

/**
 * Whether the API click-to-call path is usable for a user — the feature is
 * configured AND they've set their CloudTalk agent id. When false the UI renders
 * the ct+tel: desktop-app link instead of the ring-me button.
 */
export async function cloudtalkApiReady(db: DbOrTx, userId: string): Promise<boolean> {
  if (!features.cloudtalkCall()) return false;
  const [u] = await db
    .select({ agentId: users.cloudtalkAgentId })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return Boolean(u?.agentId);
}

type CallDecision =
  | { action: "dial"; e164: string }
  | { action: "refuse"; reason: "do_not_call" | "no_number" | "invalid_number" }
  | { action: "fallback"; reason: "not_configured" | "no_agent" };

/**
 * Pure call policy — Do-Not-Call is checked FIRST (it's the hard flag; nothing
 * dials past it), then the number must exist and normalize, then the API must be
 * configured and the rep must have an agent id. `refuse` = don't call; `fallback`
 * = the API path isn't available, so the UI opens the ct+tel: desktop link. Kept
 * pure and separate so the ordering is locked by a test.
 */
export function decideCall(input: {
  doNotCall: boolean;
  rawNumber: string | null | undefined;
  apiConfigured: boolean;
  agentId: string | null | undefined;
}): CallDecision {
  if (input.doNotCall) return { action: "refuse", reason: "do_not_call" };
  if (!input.rawNumber) return { action: "refuse", reason: "no_number" };
  const e164 = normalizePhone(input.rawNumber);
  if (!e164) return { action: "refuse", reason: "invalid_number" };
  if (!input.apiConfigured) return { action: "fallback", reason: "not_configured" };
  if (!input.agentId) return { action: "fallback", reason: "no_agent" };
  return { action: "dial", e164 };
}

/**
 * Which of the contact's numbers a request means: the `field` it names, or a raw
 * `number` that must be one of the contact's own (compared as E.164), or both if
 * they agree. Nothing named is the mobile. A number that is not on the record is
 * refused, never dialled: that is the rule at the top of this file.
 */
export function pickNumber(
  contact: Record<CallableField, string | null>,
  input: { field?: CallableField; number?: string },
): { field: CallableField } | { refuse: "number_not_on_record" | "field_number_mismatch" } {
  if (input.number === undefined) return { field: input.field ?? "phone" };
  const wanted = normalizePhone(input.number);
  const matches = wanted ? CALLABLE_FIELDS.filter((f) => normalizePhone(contact[f]) === wanted) : [];
  if (matches.length === 0) return { refuse: "number_not_on_record" };
  if (!input.field) return { field: matches[0]! };
  return matches.includes(input.field) ? { field: input.field } : { refuse: "field_number_mismatch" };
}

export async function startCall(
  db: DbOrTx,
  input: { actorUserId: string; contactId: string; field?: CallableField; number?: string },
): Promise<StartCallResult> {
  const named = CALLABLE_FIELDS.includes(input.field as CallableField) ? (input.field as CallableField) : undefined;

  const [contact] = await db
    .select({
      phone: contacts.phone,
      directPhone: contacts.directPhone,
      hqPhone: contacts.hqPhone,
      doNotCall: contacts.doNotCall,
    })
    .from(contacts)
    .where(eq(contacts.id, input.contactId))
    .limit(1);
  if (!contact) return { ok: false, reason: "no_number" };
  // Do-Not-Call refuses every number, so it answers before which-number does.
  if (contact.doNotCall) return { ok: false, reason: "do_not_call" };
  const pick = pickNumber(contact, { field: named, number: input.number });
  if ("refuse" in pick) return { ok: false, reason: pick.refuse };
  const { field } = pick;

  const [u] = await db
    .select({ agentId: users.cloudtalkAgentId, email: users.email })
    .from(users)
    .where(eq(users.id, input.actorUserId))
    .limit(1);

  // No Agent ID saved yet: find this person's CloudTalk agent by their email
  // and keep it, so nobody has to type it into Settings before their first call
  // (Bastian: a call placed as him failed with "no_agent").
  if (u && !u.agentId && features.cloudtalkCall()) {
    const auth = cloudtalkBasicAuth();
    const found = auth ? await findAgentIdByEmail(u.email, auth) : null;
    if (found) {
      await db.update(users).set({ cloudtalkAgentId: found }).where(eq(users.id, input.actorUserId));
      u.agentId = found;
    }
  }

  const decision = decideCall({
    doNotCall: contact.doNotCall,
    rawNumber: contact[field],
    apiConfigured: features.cloudtalkCall(),
    agentId: u?.agentId,
  });
  if (decision.action !== "dial") return { ok: false, reason: decision.reason };

  const auth = cloudtalkBasicAuth();
  if (!auth) return { ok: false, reason: "not_configured" }; // defensive: config raced away
  const res = await makeCall({ agentId: u!.agentId!, calleeNumber: decision.e164, auth });
  if (res.status === "ok") return { ok: true, dialled: { field, number: decision.e164 } };
  return { ok: false, reason: res.status, detail: res.detail };
}
