import { hmacHex } from "@codefox/shared/contracts/hmac.ts";
import { safeEqual } from "@/common/crypto";
import { env } from "@/config/env";

/**
 * Which partner submitted a referral — decided by Fennec, from a token Fennec
 * itself minted (Phase 3, S-3).
 *
 * ## Why not a hidden form field
 *
 * The obvious build is Pampas' `hiddenFields`: give each partner a link carrying
 * `partner_id=ptr_123` and read it back off the response. It works on the first
 * try, and it is wrong, because **a hidden field is hidden from the page, not
 * from the person**. It is a query parameter. The partner can read it, change
 * it, and send a referral credited to a different partner — or to one they
 * invent. Commission is money, and money attributed by a value the counterparty
 * controls is not attribution, it is a suggestion.
 *
 * Phase 2's scoping law already refuses this shape for reads: "`partnerId` comes
 * from the session and never from the request." A hidden form field is a
 * request. This is the same law applied to a write.
 *
 * ## What the token is
 *
 * `base64url(partnerId.partnerUserId.expiry) + "." + hmac(that, key)`, where the
 * key is derived from `APP_SECRET` under its own purpose — so it is not
 * interchangeable with a portal session or an invite, and Pampas never holds it.
 * A partner who edits any byte produces a signature that does not verify; one
 * who replays yesterday's produces an expired one; one who removes it produces a
 * lead with no credit at all.
 *
 * It carries the partner USER as well as the partner firm, because the audit row
 * has a column for exactly that (`audit_events.actor_partner_user_id`, added in
 * Phase 2 for this) and "a person at Stratix" is a better answer than "Stratix".
 *
 * Deliberately NOT an env var of its own. `PARTNER_INTAKE_SECRET` in the draft
 * would be one more variable to set on every box, one more thing to be unset,
 * and one more fail-closed path to explain — while `APP_SECRET` is already
 * required, already 32+ characters, and already the root of every other keyed
 * token here.
 */

/** Fifteen minutes: long enough to fill a form in, short enough that a link left in a tab is dead. */
export const INTAKE_TOKEN_TTL_MS = 15 * 60_000;

interface IntakeIdentity {
  partnerId: string;
  partnerUserId: string;
}

type IntakeVerdict =
  | { ok: true; identity: IntakeIdentity }
  /**
   * `reason` is recorded on the lead, never shown to the submitter — it is the
   * difference between "a partner left the tab open over lunch" and "somebody is
   * probing", and both are worth a look.
   */
  | { ok: false; reason: "missing" | "malformed" | "bad_signature" | "expired" };

function key(): Buffer {
  return Buffer.from(hmacHex(env().APP_SECRET, "codefox-crm:partner-intake"), "hex");
}

function sign(payload: string): string {
  return hmacHex(key(), payload);
}

export function mintIntakeToken(identity: IntakeIdentity, now = new Date()): string {
  const payload = `${identity.partnerId}.${identity.partnerUserId}.${now.getTime() + INTAKE_TOKEN_TTL_MS}`;
  return `${Buffer.from(payload, "utf8").toString("base64url")}.${sign(payload)}`;
}

export function verifyIntakeToken(
  token: string | null | undefined,
  now = new Date(),
): IntakeVerdict {
  if (!token) return { ok: false, reason: "missing" };
  const cut = token.lastIndexOf(".");
  if (cut <= 0) return { ok: false, reason: "malformed" };
  const encoded = token.slice(0, cut);
  const signature = token.slice(cut + 1);

  let payload: string;
  try {
    payload = Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return { ok: false, reason: "malformed" };
  }

  // Signature BEFORE shape, and constant-time: the payload is attacker-supplied
  // until this passes, so nothing is read out of it first.
  if (!safeEqual(sign(payload), signature)) return { ok: false, reason: "bad_signature" };

  const parts = payload.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [partnerId, partnerUserId, expiry] = parts as [string, string, string];
  const expiresAt = Number(expiry);
  if (!partnerId || !partnerUserId || !Number.isSafeInteger(expiresAt)) {
    return { ok: false, reason: "malformed" };
  }
  if (now.getTime() > expiresAt) return { ok: false, reason: "expired" };

  return { ok: true, identity: { partnerId, partnerUserId } };
}
