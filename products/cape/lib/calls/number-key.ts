import { createHmac, hkdfSync } from "node:crypto";
import { isE164 } from "@/lib/routing/e164";

/**
 * A caller's number is looked up through a hash keyed per tenant, never by the number itself. The tenant's key is derived from
 * `APP_SECRET`, so after rotating it run `scripts/caller-number-keys.ts --rekey`, or caller history starts afresh.
 */
const SALT = "cape/caller-number-key/v1";

export function numberKey(secret: string, tenantId: string, e164: string): Buffer {
  if (secret.length < 32) throw new Error("caller_number_key_secret_missing");
  if (!isE164(e164)) throw new Error("caller_number_key_not_e164");
  const key = Buffer.from(hkdfSync("sha256", secret, SALT, tenantId, 32));
  return createHmac("sha256", key).update(e164).digest();
}
