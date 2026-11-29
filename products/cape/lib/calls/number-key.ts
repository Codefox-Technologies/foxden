import { createHmac, hkdfSync } from "node:crypto";
import { isE164 } from "@/lib/routing/e164";

/**
 * `02` PD-4: lookups by a caller's number go through a keyed hash with a
 * per-tenant secret, never the number itself. The tenant's key is HKDF-SHA256
 * of `APP_SECRET` (salt and info fixed below); the lookup value is
 * HMAC-SHA256 of the E.164 under it. Two tenants' keys for the same number
 * differ, and nothing outside `caller_numbers` holds one (the log never does).
 *
 * Rotating `APP_SECRET` changes every key: run `scripts/caller-number-keys.ts
 * --rekey` afterwards (`lib/calls/rekey.ts`), or caller history starts afresh
 * from the rotation.
 */
const SALT = "cape/caller-number-key/v1";

export function numberKey(secret: string, tenantId: string, e164: string): Buffer {
  if (secret.length < 32) throw new Error("caller_number_key_secret_missing");
  if (!isE164(e164)) throw new Error("caller_number_key_not_e164");
  const key = Buffer.from(hkdfSync("sha256", secret, SALT, tenantId, 32));
  return createHmac("sha256", key).update(e164).digest();
}
