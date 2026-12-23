import {
  createPurposeKeys,
  generateToken,
  safeEqual,
  sha256Hex,
} from "@codefox/shared/crypto/purpose-keys.ts";
import { env } from "@/config/env";

/**
 * One key per purpose, derived from `APP_SECRET` (`@codefox/shared/crypto/purpose-keys.ts`).
 * The prefix must stay `codefox-auth:`. Fennec derives under `codefox-crm:`; if the two ever share a secret
 * value, only the prefixes stop a token minted by one from hashing to a valid row in the other.
 */
const SERVICE_PREFIX = "codefox-auth";

export type KeyPurpose =
  | "session"
  | "invite"
  /**
   * Single-use email sign-in links. Not `invite`: a shared key would make a leaked invite token redeemable as a
   * login for whoever it named.
   */
  | "email_login"
  | "signing"
  /**
   * PKCE authorization codes. Not `session`: a code travels in a redirect URL (history, `Referer`, proxy logs)
   * and must not hash into the space of a session token.
   */
  | "code"
  /**
   * Wrapping of a registered client's link secret at rest. Not `signing`: reading the keyring and forging a link
   * call must not be one compromise.
   */
  | "link"
  /**
   * Personal MCP keys. Not `session`: a key sits in a third-party client's config until revoked, and must never
   * be presentable as a console session cookie.
   */
  | "mcp"
  /**
   * The `device_code` that `foxden login` polls with. Not `code`: this is a bare bearer token bound to no
   * redirect URI, and must not hash into the authorization codes' space.
   */
  | "device"
  /**
   * The token `foxden login` stores. Not `session`: it sits in a file for weeks, and a stolen one must not be
   * presentable as a console session cookie.
   */
  | "cli"
  /**
   * Codes that download the CLI without an account (`cli_install_codes`). Not `cli`: a leaked one must not hash
   * into the space of a live operator credential.
   */
  | "install_code"
  /**
   * Wrapping of a Google Workspace directory's refresh token at rest
   * (`directory_connections.credential_encrypted`). A key of its own: that token reads a whole staff list.
   */
  | "directory"
  /**
   * Wrapping of a vendor's API key at rest (`llm_provider_keys.key_encrypted`). A key of its own: a vendor key
   * spends money.
   */
  | "llm_key"
  /**
   * Wrapping of an event subscription's signing secret (`event_subscriptions.secret_encrypted`). Admin must sign
   * with it, so it cannot be hashed.
   */
  | "event_subscription"
  /**
   * Signatures on single-use file URLs (`modules/suite-files/token.ts`). Not `session` or `mcp`: such a URL may
   * land in a terminal's history, and must not sign into the space of a real credential.
   */
  | "suite_file"
  /**
   * The setup link's token digests and the ten-minute proof (`modules/signin/setup-link.ts`), kept out of the
   * space of a session or a mailed link.
   */
  | "setup_link"
  /**
   * The browser's suite id (`modules/oidc/logout.ts`): an HMAC of the `codefox_browser` cookie, so a product
   * never holds the cookie. It is written into a product's database and a sign-out URL, and must never hash into
   * the space of a session token.
   */
  | "sid";

/**
 * Which APP_SECRET-derived key wrapped a secret at rest. Not a signing key's `kid`, which names the public
 * keypair in the JWKS. The two change independently, so `signing_keys` stores both.
 */
export const CURRENT_KEY_VERSION = 1;

const keys = createPurposeKeys<KeyPurpose>({
  secret: () => env().APP_SECRET,
  servicePrefix: SERVICE_PREFIX,
  keyVersion: CURRENT_KEY_VERSION,
});

export const { hashToken, encryptSecret, decryptSecret, purposeKey } = keys;
export { generateToken, safeEqual, sha256Hex };
