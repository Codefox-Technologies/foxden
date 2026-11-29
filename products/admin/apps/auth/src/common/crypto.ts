import {
  createPurposeKeys,
  generateToken,
  safeEqual,
  sha256Hex,
} from "@codefox/shared/crypto/purpose-keys.ts";
import { env } from "@/config/env";

/**
 * Independent keys per purpose, derived from one `APP_SECRET` (house
 * convention: one secret never serves two purposes directly). The derivation,
 * the keyed token hash and the at-rest box live once in
 * `@codefox/shared/crypto/purpose-keys.ts`; this file is the wiring.
 *
 * The prefix is `codefox-auth:` and must stay that way. Fennec derives its keys
 * under `codefox-crm:` from *its* `APP_SECRET`; if the two services ever share
 * a secret value (a copy-pasted `.env`, a shared vault entry), the distinct
 * prefixes are the only thing stopping an invite token minted by Fennec from
 * hashing to a valid invite row here. See the cross-service test in
 * `packages/shared/tests/purpose-keys.test.ts`.
 */
const SERVICE_PREFIX = "codefox-auth";

export type KeyPurpose =
  /** Opaque server-side sessions for the console's own admins. */
  | "session"
  /** Invitation tokens handed to an admin as a URL (delivery is out-of-band). */
  | "invite"
  /**
   * Single-use email sign-in links. Separate from `invite` although both are
   * opaque tokens delivered to an address: an invitation only ever *creates* an
   * identity in an org, while a sign-in link *authenticates as* an existing
   * one. One key for both would make a leaked invite token redeemable as a
   * login for whoever the invitation named.
   */
  | "email_login"
  /** AES-256-GCM wrapping of signing private keys at rest. */
  | "signing"
  /**
   * PKCE authorization codes. Separate from `session` although both hash an
   * opaque bearer token, because a code travels in a redirect URL — browser
   * history, `Referer`, every proxy log on the path — and a shared key would
   * mean a leaked code hashes into the same space as a console session token.
   */
  | "code"
  /**
   * AES-256-GCM wrapping of a registered client's `POST /api/link` HMAC secret
   * at rest. Not `signing`: that purpose wraps the Ed25519 private keys, and
   * one key unwrapping both would make "read the keyring" and "forge a link
   * call" the same compromise.
   */
  | "link"
  /**
   * Personal API keys for this service's own MCP server.
   *
   * Separate from `session` although both hash an opaque bearer token, and the
   * separation is the whole safety margin: a console session lives in an
   * httpOnly cookie for hours, while an MCP key is pasted into a third-party
   * client's config file and lives until somebody revokes it. One key for both
   * would make a leaked MCP key presentable as a console session cookie —
   * which is a browser-shaped seat at every page in this console.
   */
  | "mcp"
  /**
   * The `foxden login` device grant's `device_code` — the secret the CLI polls
   * with while a human approves in a browser.
   *
   * Separate from `code` even though both are short-lived and single-use: a
   * PKCE code is bound to a redirect URI and a code_verifier the CLI never
   * has, while this one is a bare bearer token polled from a laptop. One key
   * for both would let a leaked device code hash into the authorization-code
   * space.
   */
  | "device"
  /**
   * The token `foxden login` ends up storing on an operator's machine.
   *
   * Not `session`, and the reasoning is the same as `mcp`'s: a console session
   * is an httpOnly cookie that lives hours, this sits in a file on a laptop
   * for weeks. A shared key would make a stolen CLI token presentable as a
   * console session cookie — a seat at every page in this console.
   */
  | "cli"
  /**
   * Install codes — the credential someone outside Codefox presents to
   * download the CLI before they have any account here (`cli_install_codes`).
   *
   * Not `cli`, although both are opaque strings a person carries: a CLI token
   * authenticates an identity that already exists and re-checks that identity
   * on every use, while an install code is handed to a stranger by email and
   * buys nothing but release bytes. One key for both would make a leaked
   * install code hash into the same space as a live operator credential.
   */
  | "install_code"
  /**
   * AES-256-GCM wrapping of a Google Workspace directory's refresh token at
   * rest (`directory_connections.credential_encrypted`).
   *
   * Not `link` or `signing`: that token reads a customer's whole staff list,
   * and a key shared with either would make "read the keyring" or "forge a
   * link call" and "read every connected directory" one compromise.
   */
  | "directory"
  /**
   * AES-256-GCM wrapping of a model vendor's API key pasted on the AI
   * gateway page (`llm_provider_keys.key_encrypted`).
   *
   * Not `directory` or `link`: a vendor key spends money on Codefox's
   * account, and a key shared with either would make "read a connected
   * directory" and "run up the AI bill" one compromise.
   */
  | "llm_key"
  /**
   * AES-256-GCM wrapping of an event subscription's signing secret
   * (`event_subscriptions.secret_encrypted`). Admin must sign with it, so it
   * cannot be hashed; a key of its own keeps "read the vendor keys" and "forge
   * a delivery to an agent" from being one compromise.
   */
  | "event_subscription"
  /**
   * The signatures on the `foxden` gateway's single-use file upload and download URLs
   * (`modules/suite-files/token.ts`). Not `session` or `mcp`: such a URL is handed to an agent's shell
   * and may land in a terminal's history, and a key shared with either would let a leaked transfer
   * link hash or sign into the space of a credential that opens the console or the gateway.
   */
  | "suite_file"
  /**
   * The setup link (`modules/signin/setup-link.ts`): the digests its token is compared by, and the
   * ten-minute proof the confirm page carries in place of the token. A purpose of its own, so that
   * proof, which is written into a page, never hashes into the space of a session or a mailed link.
   */
  | "setup_link"
  /**
   * The browser's suite id (`sid`) a product is told at sign-in and named by in a sign-out
   * (`modules/oidc/logout.ts`): an HMAC of this browser's random `codefox_browser` cookie, so a product
   * never holds the cookie itself. A purpose of its own because a `sid` is written into a product's
   * database and a sign-out URL, and must never hash into the space of a session token.
   */
  | "sid";

/**
 * Which derivation wrapped a secret at rest. This is a *different axis* from a
 * signing key's `kid`:
 *
 *   - `kid`  identifies which Ed25519 keypair signed an assertion. Public,
 *            published in JWKS, rotated when the signing key rotates.
 *   - `keyVersion` identifies which APP_SECRET-derived AES key encrypted that
 *            keypair's private half in the database. Never leaves the box, and
 *            changes only when the wrapping scheme or secret does.
 *
 * Conflating them is how a rotation locks you out of your own keyring: rotating
 * `kid` would appear to require re-wrapping, and re-wrapping would appear to
 * require re-publishing. They are independent, so `signing_keys` stores both.
 */
export const CURRENT_KEY_VERSION = 1;

const keys = createPurposeKeys<KeyPurpose>({
  secret: () => env().APP_SECRET,
  servicePrefix: SERVICE_PREFIX,
  keyVersion: CURRENT_KEY_VERSION,
});

export const { hashToken, encryptSecret, decryptSecret, purposeKey } = keys;
export { generateToken, safeEqual, sha256Hex };
