import type { HeaderBag } from "@codefox/shared/http/client-ip.ts";
import { hashToken, safeEqual } from "@/common/crypto";
import { emailSignInConfig, entraConfig, env, googleOidcConfig } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { activeOwnerExists } from "@/modules/grants/service";
import { signInWithEmail, type EmailSignInResult } from "./email";
import { noteSignedIn, someoneLastSignedInBy, type SignInWay } from "./sign-in-record";

/**
 * The setup link: `/welcome?token=<ADMIN_SETUP_TOKEN>`, the way in to a console
 * that has no way in yet.
 *
 * **Why it exists.** Every other door needs something set up in somebody
 * else's console first: a mail sender, a Google client, a Microsoft app. A
 * fresh install has none, so its first Owner could not sign in to set any of
 * them up. The installer generates a token, prints this link, and the Owner
 * does the rest from the console.
 *
 * **What it is not.** It is not a second kind of account and it grants
 * nothing of its own. It stands in for one thing only, the proof that the
 * person holds the bootstrap mailbox, and then runs `signInWithEmail` for
 * `BOOTSTRAP_ADMIN_EMAIL`: the same admission door, the same refusals for a
 * suspended identity or organization, and the same once-only
 * `bootstrapIfFirstRun`. It never signs in any other address, never links a
 * provider account, and never makes an Owner where the mailed link would not.
 *
 * **When it works** (`setupWindowOpen`). Only while one of these holds:
 *
 *   (a) the console has no active Owner yet; or
 *   (b) no way to sign in is configured at all (no Google client, no Microsoft
 *       app, no mail sender), because then nobody could get back in; or
 *   (c) a way is configured, but nobody's most recent sign-in was by a way that
 *       is configured now (a mailed link that was used, Google, Microsoft).
 *       Configured is not working: an Owner who saved a mail sender with a
 *       mistyped key and signed out had no way back in. The
 *       record is `identities.last_login_method` (`sign-in-record.ts`).
 *
 * Once an Owner exists and somebody has signed in by a way that is still set
 * up, the link is refused for as long as that stays true. The link is not
 * single-use: its window is the rule above, which is what lets a mail scanner
 * or a chat preview fetch it without spending it.
 *
 * **The token never leaves the request it arrived in.** It is compared in
 * constant time and never logged, audited or written into a page. That last
 * one is why `/welcome` is a route handler and not a page: Next writes a page's
 * own address, query string included, into the HTML it serves, so a page at
 * `/welcome?token=…` would repeat the token whatever it drew. The handler
 * answers with a redirect and no document: to the confirm page, with a
 * ten-minute proof in an httpOnly cookie, or to the one plain refusal. The
 * sign-in is the POST behind that page's button, so a fetched link signs
 * nobody in, and no page, form or address after the first holds the token.
 */

/** How long a proof is good for: an email link's lifetime. */
const PROOF_TTL_MS = 10 * 60 * 1000;

/**
 * The proof's cookie. `__Host-` over HTTPS, as the session cookie is, and for
 * its reason: no sibling host can set one this origin would read.
 */
export function setupProofCookieName(): string {
  return env().APP_ORIGIN.startsWith("https://") ? "__Host-codefox_admin_setup" : "codefox_admin_setup";
}

/**
 * httpOnly, so no script on the page reads it. `lax`, stated: it rides the
 * redirect from the link to the confirm page, and a form posted from another
 * site does not carry it, so nobody else's page can press Continue. It lives
 * an hour, longer than the proof inside it, only so that a confirm page left
 * open too long can be told so (`expired`) and not that its link was used.
 */
export function setupProofCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: env().APP_ORIGIN.startsWith("https://"),
    path: "/",
    maxAge: 60 * 60,
  };
}

/**
 * Twenty tries per caller address in ten minutes, in this process: the buckets
 * the device, download and registration routes use. A 32-character random
 * token is not guessable at any rate, so this is not what keeps a guesser out;
 * it bounds the noise, and the database read a right token causes. Twenty
 * leaves room for a person who reloads the page or opens it in two browsers.
 */
const attempts = rateLimiter({ limit: 20, windowMs: 10 * 60 * 1000 });

/** Whether this caller has asked too often. Counts the ask. */
export function setupAttemptLimited(source: Request | HeaderBag, now: number = Date.now()): boolean {
  return attempts.limited(clientIp(source), now);
}

/** The token and the one address it signs in, or `null` when either is unset: no link at all. */
function setupLinkConfig(): { token: string; email: string } | null {
  const { ADMIN_SETUP_TOKEN, BOOTSTRAP_ADMIN_EMAIL } = env();
  if (!ADMIN_SETUP_TOKEN || !BOOTSTRAP_ADMIN_EMAIL) return null;
  return { token: ADMIN_SETUP_TOKEN, email: BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase() };
}

/** The one address the link signs in, for the confirm page; `null` when there is no link. */
export function setupLinkAddress(): string | null {
  return setupLinkConfig()?.email ?? null;
}

/** The doors other than this link that are set up: a Google client, a Microsoft app, a mail sender. */
export function signInWaysConfigured(): SignInWay[] {
  const ways: SignInWay[] = [];
  if (googleOidcConfig() !== null) ways.push("google");
  if (entraConfig() !== null) ways.push("entra");
  if (emailSignInConfig() !== null) ways.push("email");
  return ways;
}

/** Whether a door other than this link exists. */
export function signInWayConfigured(): boolean {
  return signInWaysConfigured().length > 0;
}

/** The three facts the window reads. `wayInUsed`: somebody's most recent sign-in was by a way that is configured now. */
export interface SetupWindowFacts {
  ownerExists: boolean;
  wayInConfigured: boolean;
  wayInUsed: boolean;
}

/** The window rule: shut only when there is an Owner and a configured way in that somebody has got in by. */
export function setupWindowOpen(facts: SetupWindowFacts): boolean {
  return !facts.ownerExists || !facts.wayInConfigured || !facts.wayInUsed;
}

/** Why the window is open, for the record of a use. Never the token. */
function openBecause(facts: SetupWindowFacts): string {
  if (!facts.ownerExists) return "no Owner yet";
  if (!facts.wayInConfigured) return "no way to sign in is set up";
  return "nobody has signed in another way yet";
}

/**
 * Whether the setup link would work right now. The sign-in page asks too, to
 * say so to an Owner whose other way in does not work yet.
 */
export async function setupLinkStillOpen(db: DbOrTx): Promise<boolean> {
  if (!setupLinkConfig()) return false;
  const ways = signInWaysConfigured();
  const wayInConfigured = ways.length > 0;
  // Each fact is read only while the ones before it leave the answer open: with no way in, nothing is read.
  const ownerExists = wayInConfigured ? await activeOwnerExists(db) : false;
  const wayInUsed = ownerExists ? await someoneLastSignedInBy(db, ways) : false;
  return setupWindowOpen({ ownerExists, wayInConfigured, wayInUsed });
}

/**
 * Whether `given` is the setup token.
 *
 * Both sides are hashed under this service's key before they are compared, so
 * the comparison runs over two digests of one length whatever was sent: neither
 * the token's length nor how much of a guess was right shows in the time taken.
 */
export function setupTokenMatches(given: unknown): boolean {
  const config = setupLinkConfig();
  if (!config || typeof given !== "string") return false;
  return safeEqual(hashToken(given, "setup_link"), hashToken(config.token, "setup_link"));
}

/** The proof for one expiry. The label keeps it apart from the digests `setupTokenMatches` compares. */
function proofFor(token: string, expires: number): string {
  return hashToken(`proof:${expires}:${token}`, "setup_link");
}

/**
 * What stands in for the token after the first request: `<expiry>.<digest>`,
 * a keyed digest of the token and an expiry ten minutes out. Only ever minted
 * for a request that presented the token inside an open window.
 */
export function mintSetupProof(now: number = Date.now()): string | null {
  const config = setupLinkConfig();
  if (!config) return null;
  const expires = now + PROOF_TTL_MS;
  return `${expires}.${proofFor(config.token, expires)}`;
}

/**
 * `ok` for a proof this console minted that has not expired, `expired` for one
 * it minted that has, `invalid` for anything else. The expiry is read only
 * after the digest has matched, so a made-up one says nothing.
 */
export function checkSetupProof(proof: unknown, now: number = Date.now()): "ok" | "expired" | "invalid" {
  const config = setupLinkConfig();
  const parts = typeof proof === "string" ? /^([0-9]{13,16})\.([0-9a-f]{64})$/.exec(proof) : null;
  if (!config || !parts) return "invalid";
  if (!safeEqual(parts[2]!, proofFor(config.token, Number(parts[1])))) return "invalid";
  return Number(parts[1]) > now ? "ok" : "expired";
}

export type SetupLinkResult =
  /** The window is shut, or there is no link. One answer for both. */
  | { ok: false; refusal: "setup_link_closed" }
  | EmailSignInResult;

/**
 * Sign the bootstrap address in, if the window is open.
 *
 * The caller has already checked the proof. The window is read again here, at
 * the moment of the sign-in, because the confirm page may have sat open while
 * an Owner was made or a provider was configured.
 */
export async function signInWithSetupLink(db: Db): Promise<SetupLinkResult> {
  const config = setupLinkConfig();
  if (!config) return { ok: false, refusal: "setup_link_closed" };

  const ways = signInWaysConfigured();
  const ownerExists = await activeOwnerExists(db);
  const facts: SetupWindowFacts = {
    ownerExists,
    wayInConfigured: ways.length > 0,
    wayInUsed: ownerExists ? await someoneLastSignedInBy(db, ways) : false,
  };
  if (!setupWindowOpen(facts)) return { ok: false, refusal: "setup_link_closed" };

  // The mailed link's own path, for the one address the installer named. Nothing
  // here creates, grants or admits: that function decides all three.
  const result = await signInWithEmail(db, config.email);
  if (!result.ok) return result;

  // Recorded as the setup link's, never as a mailed link's: this sign-in proves nothing about the mail sender, so
  // it must not be what shuts the window.
  await noteSignedIn(db, result.identity.id, "setup_link");

  await writeAudit(db, {
    actorIdentityId: result.identity.id,
    action: "console.setup_link_used",
    entityType: "identity",
    entityId: result.identity.id,
    // Why the link was open, and whether this made the first Owner. Never the token.
    after: { openBecause: openBecause(facts), firstOwner: result.bootstrapped },
  });

  return result;
}
