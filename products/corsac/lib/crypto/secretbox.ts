import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import { env } from "@/lib/config/env";

/** At-rest secrets sealed under APP_SECRET; the box itself is shared, the salt
 *  domain-separates this product's boxes from every other product's. */
export const { encryptSecret, decryptSecret } = createSecretbox({
  secret: () => env().APP_SECRET,
  salt: "corsac-secretbox",
});
