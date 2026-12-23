import "server-only";

/** Behind the `server-only` guard, so keys and plaintext can never reach a client bundle. */
export { encryptSecret, decryptSecret, CURRENT_KEY_VERSION } from "./crypto-core";
