import { hmacHex } from "@codefox/shared/contracts/hmac.ts";
import { safeEqual } from "@/common/crypto";
import { env } from "@/config/env";

/**
 * Commission is money, so who submitted a referral is decided by a token Fennec minted, never by a hidden
 * form field, which the partner can read and change. `base64url(partnerId.partnerUserId.expiry) + "." +
 * hmac`, the key derived from `APP_SECRET` under its own purpose, so it cannot be swapped with a portal
 * session or an invite. An edited or expired token does not verify, and a missing one gives a lead with no
 * credit. It names the partner's user too, for the audit row.
 */

/** Long enough to fill in a form, short enough that a link left in a tab is dead. */
export const INTAKE_TOKEN_TTL_MS = 15 * 60_000;

interface IntakeIdentity {
  partnerId: string;
  partnerUserId: string;
}

type IntakeVerdict =
  | { ok: true; identity: IntakeIdentity }
  /** `reason` is recorded on the lead, never shown to the submitter. */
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

  // Signature before shape, and constant-time: nothing is read out of the payload until it verifies.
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
