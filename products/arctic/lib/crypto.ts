import "server-only";

/**
 * Server-only entry point for at-rest secret encryption (Google Calendar tokens).
 * All logic lives in ./crypto-core (pure, unit-testable); this module re-exports it
 * behind the `server-only` guard so token keys / plaintext can never be bundled
 * into a client component.
 */
export { encryptSecret, decryptSecret, CURRENT_KEY_VERSION } from "./crypto-core";
