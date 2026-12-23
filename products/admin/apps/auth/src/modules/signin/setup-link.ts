import type { HeaderBag } from "@codefox/shared/http/client-ip.ts";
import { hashToken, safeEqual } from "@/common/crypto";
import { emailSignInConfig, entraConfig, env, foxdenPortalConfig, googleOidcConfig } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { writeAudit } from "@/modules/audit/service";
import { clientIp, rateLimiter } from "@/modules/device/rate-limit";
import { activeOwnerExists } from "@/modules/grants/service";
import { signInChoices } from "./doors";
import { signInWithEmail, type EmailSignInResult } from "./email";
import { noteSignedIn, someoneLastSignedInBy, type SignInWay } from "./sign-in-record";

/**
 * `/welcome?token=<ADMIN_SETUP_TOKEN>`: a new console's way in before any other is set up. It stands in only
 * for the proof of the bootstrap mailbox, then runs `signInWithEmail` for `BOOTSTRAP_ADMIN_EMAIL` with all its
 * refusals. It never signs in another address, links a provider or makes an Owner where the mailed link would
 * not.
 * **It works only while** (`setupWindowOpen`) the console has no active Owner; or no way to sign in is
 * configured; or one is, but nobody's most recent sign-in was by a configured way. Configured is not working:
 * a mistyped mail key would lock the Owner out. Not single-use, so a mail scanner that fetches it spends
 * nothing.
 * **The token never leaves the request it arrived in**: compared in constant time, never logged, audited or
 * written into a page. That is why `/welcome` is a route handler (Next writes a page's address into its HTML).
 * The sign-in is the POST behind the confirm page's button.
 */

const PROOF_TTL_MS = 10 * 60 * 1000;

/** `__Host-` over HTTPS, so no sibling host can set one this origin would read. */
export function setupProofCookieName(): string {
  return env().APP_ORIGIN.startsWith("https://") ? "__Host-codefox_admin_setup" : "codefox_admin_setup";
}

/**
 * httpOnly, and `lax` so it rides the redirect to the confirm page while a form posted from another site does
 * not carry it. It outlives the proof inside it only so a page left open too long can be told so (`expired`).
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
 * Per caller address, in this process. The random token is not guessable at any rate; this bounds the noise
 * and the database reads.
 */
const attempts = rateLimiter({ limit: 20, windowMs: 10 * 60 * 1000 });

export function setupAttemptLimited(source: Request | HeaderBag, now: number = Date.now()): boolean {
  return attempts.limited(clientIp(source), now);
}

/** `null` when either is unset: no link at all. */
function setupLinkConfig(): { token: string; email: string } | null {
  const { ADMIN_SETUP_TOKEN, BOOTSTRAP_ADMIN_EMAIL } = env();
  if (!ADMIN_SETUP_TOKEN || !BOOTSTRAP_ADMIN_EMAIL) return null;
  return { token: ADMIN_SETUP_TOKEN, email: BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase() };
}

/** `null` when there is no link. */
export function setupLinkAddress(): string | null {
  return setupLinkConfig()?.email ?? null;
}

export function signInWaysConfigured(): SignInWay[] {
  const ways: SignInWay[] = [];
  if (googleOidcConfig() !== null) ways.push("google");
  if (entraConfig() !== null) ways.push("entra");
  if (emailSignInConfig() !== null) ways.push("email");
  if (foxdenPortalConfig() !== null) ways.push("foxden");
  return ways;
}

/** A provider the Owner switched off gets nobody back in (`providerOpen`), so it must not shut the window. */
async function signInWaysOpen(db: DbOrTx): Promise<SignInWay[]> {
  const ways = signInWaysConfigured();
  if (ways.every((way) => way === "email" || way === "foxden")) return ways;
  const choices = await signInChoices(db);
  return ways.filter((way) => way === "email" || way === "foxden" || choices[way]);
}

/**
 * `wayInConfigured`: a way other than this link is configured and, for a provider, switched on. `wayInUsed`:
 * somebody's most recent sign-in was by one of those.
 */
interface SetupWindowFacts {
  ownerExists: boolean;
  wayInConfigured: boolean;
  wayInUsed: boolean;
}

/** Shut only when there is an Owner and a configured way in that somebody has got in by. */
export function setupWindowOpen(facts: SetupWindowFacts): boolean {
  return !facts.ownerExists || !facts.wayInConfigured || !facts.wayInUsed;
}

/** Never the token. */
function openBecause(facts: SetupWindowFacts): string {
  if (!facts.ownerExists) return "no Owner yet";
  if (!facts.wayInConfigured) return "no way to sign in is set up";
  return "nobody has signed in another way yet";
}

/** The sign-in page asks too, for an Owner whose other way in does not work yet. */
export async function setupLinkStillOpen(db: DbOrTx): Promise<boolean> {
  if (!setupLinkConfig()) return false;
  const ways = await signInWaysOpen(db);
  const wayInConfigured = ways.length > 0;
  // Each fact is read only while the ones before it leave the answer open.
  const ownerExists = wayInConfigured ? await activeOwnerExists(db) : false;
  const wayInUsed = ownerExists ? await someoneLastSignedInBy(db, ways) : false;
  return setupWindowOpen({ ownerExists, wayInConfigured, wayInUsed });
}

/**
 * Both sides are hashed first, so the comparison runs over two digests of one length: the time taken shows
 * neither the token's length nor how much of a guess was right.
 */
export function setupTokenMatches(given: unknown): boolean {
  const config = setupLinkConfig();
  if (!config || typeof given !== "string") return false;
  return safeEqual(hashToken(given, "setup_link"), hashToken(config.token, "setup_link"));
}

/** The label keeps it apart from the digests `setupTokenMatches` compares. */
function proofFor(token: string, expires: number): string {
  return hashToken(`proof:${expires}:${token}`, "setup_link");
}

/** `<expiry>.<digest>`. Only ever minted for a request that presented the token inside an open window. */
export function mintSetupProof(now: number = Date.now()): string | null {
  const config = setupLinkConfig();
  if (!config) return null;
  const expires = now + PROOF_TTL_MS;
  return `${expires}.${proofFor(config.token, expires)}`;
}

/** The expiry is read only after the digest has matched, so a made-up one says nothing. */
export function checkSetupProof(proof: unknown, now: number = Date.now()): "ok" | "expired" | "invalid" {
  const config = setupLinkConfig();
  const parts = typeof proof === "string" ? /^([0-9]{13,16})\.([0-9a-f]{64})$/.exec(proof) : null;
  if (!config || !parts) return "invalid";
  if (!safeEqual(parts[2]!, proofFor(config.token, Number(parts[1])))) return "invalid";
  return Number(parts[1]) > now ? "ok" : "expired";
}

type SetupLinkResult =
  /** The window is shut, or there is no link. One answer for both. */
  | { ok: false; refusal: "setup_link_closed" }
  | EmailSignInResult;

/**
 * The caller has checked the proof. The window is read again here, because the confirm page may have sat open
 * while an Owner was made or a provider configured.
 */
export async function signInWithSetupLink(db: Db): Promise<SetupLinkResult> {
  const config = setupLinkConfig();
  if (!config) return { ok: false, refusal: "setup_link_closed" };

  const ways = await signInWaysOpen(db);
  const ownerExists = await activeOwnerExists(db);
  const facts: SetupWindowFacts = {
    ownerExists,
    wayInConfigured: ways.length > 0,
    wayInUsed: ownerExists ? await someoneLastSignedInBy(db, ways) : false,
  };
  if (!setupWindowOpen(facts)) return { ok: false, refusal: "setup_link_closed" };

  // Nothing here creates, grants or admits: that function decides all three.
  const result = await signInWithEmail(db, config.email);
  if (!result.ok) return result;

  // Never recorded as a mailed link's: this sign-in proves nothing about the mail sender, so it must not shut
  // the window.
  await noteSignedIn(db, result.identity.id, "setup_link");

  await writeAudit(db, {
    actorIdentityId: result.identity.id,
    action: "console.setup_link_used",
    entityType: "identity",
    entityId: result.identity.id,
    // Never the token.
    after: { openBecause: openBecause(facts), firstOwner: result.bootstrapped },
  });

  return result;
}
