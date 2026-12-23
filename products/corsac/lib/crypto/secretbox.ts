import { createSecretbox } from "@codefox/shared/crypto/secretbox.ts";
import { env } from "@/lib/config/env";

/** The salt keeps this product's boxes apart from every other product's. */
export const { encryptSecret, decryptSecret } = createSecretbox({
  secret: () => env().APP_SECRET,
  salt: "corsac-secretbox",
});
