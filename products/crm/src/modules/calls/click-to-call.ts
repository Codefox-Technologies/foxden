import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { contacts, users } from "@/db/schema";
import { features } from "@/config/env";
import { normalizePhone } from "@/common/normalize";
import { blockedNumbers } from "./blocked-numbers";
import { cloudtalkBasicAuth, findAgentIdByEmail, makeCall } from "./cloudtalk";

/**
 * The client names a field, or a number that must match one on the record; the server reads the number off
 * the contact, so a crafted request cannot dial an arbitrary line. Do Not Call is enforced here.
 * `not_configured` and `no_agent` mean fall back to the ct+tel: desktop link; every other outcome is a
 * real call or a state the rep should see.
 */

/** Whitelisted, so only these dial. */
export const CALLABLE_FIELDS = ["phone", "directPhone", "hqPhone"] as const;
export type CallableField = (typeof CALLABLE_FIELDS)[number];

/**
 * Best first: the mobile, the direct line, then the switchboard. Nothing for a Do Not Call contact, and
 * never a number in `blocked`. This decides what is offered; the server checks again when a call is
 * placed.
 */
export function callableNumbers(contact: {
  phone: string | null;
  directPhone: string | null;
  hqPhone: string | null;
  doNotCall: boolean;
}, blocked: ReadonlySet<string>): Array<{ field: CallableField; e164: string }> {
  if (contact.doNotCall) return [];
  return CALLABLE_FIELDS.flatMap((field) => {
    const e164 = normalizePhone(contact[field]);
    return e164 && !blocked.has(e164) ? [{ field, e164 }] : [];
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
 * The feature is configured and the user has a CloudTalk agent id. When false the UI draws the ct+tel:
 * desktop link.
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
 * Pure. Do Not Call must be checked first: nothing dials past it. `fallback` means the UI opens the
 * ct+tel: desktop link.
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
 * The `field` named, or a `number` that must be one of the contact's own (compared as E.164), or both if
 * they agree. Nothing named is the mobile. A number that is not on the record is refused, never dialled.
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
  // Do Not Call refuses every number, so it answers before which number does.
  if (contact.doNotCall) return { ok: false, reason: "do_not_call" };
  const pick = pickNumber(contact, { field: named, number: input.number });
  if ("refuse" in pick) return { ok: false, reason: pick.refuse };
  const { field } = pick;
  // The number itself may be refused, whoever holds it.
  if ((await blockedNumbers(db, [contact[field]])).size) return { ok: false, reason: "do_not_call" };

  const [u] = await db
    .select({ agentId: users.cloudtalkAgentId, email: users.email })
    .from(users)
    .where(eq(users.id, input.actorUserId))
    .limit(1);

  // No Agent ID saved yet: find this person's CloudTalk agent by their email and keep it.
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
  if (!auth) return { ok: false, reason: "not_configured" };
  const res = await makeCall({ agentId: u!.agentId!, calleeNumber: decision.e164, auth });
  if (res.status === "ok") return { ok: true, dialled: { field, number: decision.e164 } };
  return { ok: false, reason: res.status, detail: res.detail };
}
