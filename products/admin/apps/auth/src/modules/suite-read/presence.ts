import { and, eq, gt, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { createAssertionClient } from "@codefox/shared/assertions/client.ts";
import { ASSERTION_CLOCK_SKEW_SECONDS } from "@codefox/shared/assertions/types.ts";
import { SESSION_TTL_MS } from "@codefox/shared/auth/db-session.ts";
import { presenceRequired, type SuitePresence, type SuiteReadRequester } from "@codefox/shared/contracts/suite-graph.ts";
import { SUITE_MCP_TOKEN_MAX_SECONDS, SUITE_MCP_TOKEN_TYP } from "@codefox/shared/mcp/suite-token.ts";
import { env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { authCodes, suiteSessionsEnded, suiteSessionsSeen } from "@/db/schema";
import { publishedJwks } from "@/modules/keys/service";
import { SCHEDULED_RUN_CLAIM } from "@/suite-mcp/token";
import { liveStandingRead } from "./standing";

/**
 * A product's own secret alone must never be enough to read a person's transcripts, so a requester that needs
 * presence says with every call who is there:
 * - `session`: Admin signed this person into this requester through that `sid`, no sign-out has ended it, AND
 * Admin itself saw that browser with the person within {@link SUITE_SESSION_ACTIVE_MS}. The requester stores
 * the `sid`, so the `sid` alone proves nothing.
 * - `call`: a call token Admin signed for this requester and person, at most {@link
 * CALL_PRESENCE_MAX_AGE_SECONDS} old. One minted for a scheduled run is nobody's live call and is taken as
 * `unattended`.
 * - `unattended`: the person keeps a live standing grant (`standing.ts`).
 * Checked before the floor, so a requester that cannot say who is there learns nothing more about the person.
 */

export const CALL_PRESENCE_MAX_AGE_SECONDS = 300;

/**
 * A product session's lifetime (`@codefox/shared/auth/db-session.ts`). Admin never sees a product renew its
 * session, so it counts from the sign-in.
 */
export const SUITE_SESSION_PRESENCE_MS = SESSION_TTL_MS;

/**
 * A product's bell reads the suite inbox every 30 seconds while its tab is showing, so one who closed the tab
 * stops being present a quarter of an hour later.
 */
export const SUITE_SESSION_ACTIVE_MS = 15 * 60_000;

/** A bell asks every 30 seconds. */
const SEEN_WRITE_EVERY_MS = 60_000;

/**
 * Called on every bell read; at most one write a minute per browser. A failure never fails the read it rides
 * on.
 */
export async function recordSuiteSessionSeen(db: DbOrTx, sid: string, identityId: string, now: Date = new Date()): Promise<void> {
  await db
    .insert(suiteSessionsSeen)
    .values({ sid, identityId, seenAt: now })
    .onConflictDoUpdate({
      target: suiteSessionsSeen.sid,
      set: { identityId, seenAt: now },
      setWhere: or(lt(suiteSessionsSeen.seenAt, new Date(now.getTime() - SEEN_WRITE_EVERY_MS)), sql`${suiteSessionsSeen.identityId} <> ${identityId}`),
    });
}

/** Never presence again. */
export async function purgeSuiteSessionsSeen(db: DbOrTx, now: Date = new Date()): Promise<number> {
  const gone = await db.delete(suiteSessionsSeen).where(lt(suiteSessionsSeen.seenAt, new Date(now.getTime() - 24 * 60 * 60_000))).returning({ sid: suiteSessionsSeen.sid });
  return gone.length;
}

export type PresenceDecision = { ok: true; unattended: boolean } | { ok: false; refused: "no_presence" | "no_standing_grant" };

const NOT_THERE: PresenceDecision = { ok: false, refused: "no_presence" };

export async function checkPresence(
  db: DbOrTx,
  input: { requester: SuiteReadRequester; identityId: string | null; appUserId: string; presence: SuitePresence | undefined; now: Date },
): Promise<PresenceDecision> {
  if (!presenceRequired(input.requester)) return { ok: true, unattended: false };
  const { presence, identityId } = input;
  if (!presence) return NOT_THERE;
  if (presence.kind === "unattended") {
    const held = identityId ? await liveStandingRead(db, identityId, input.requester) : null;
    return held ? { ok: true, unattended: true } : { ok: false, refused: "no_standing_grant" };
  }
  if (!identityId) return NOT_THERE;
  if (presence.kind === "session") {
    return (await sessionIsLive(db, { sid: presence.sid, identityId, requester: input.requester, now: input.now })) ? { ok: true, unattended: false } : NOT_THERE;
  }
  const call = await callIsTheirs(db, { token: presence.token, identityId, appUserId: input.appUserId, requester: input.requester, now: input.now });
  if (call === null) return NOT_THERE;
  if (call === "live") return { ok: true, unattended: false };
  // A scheduled run's call: nobody is there, so only the person's standing say-so lets it read as them.
  return (await liveStandingRead(db, identityId, input.requester)) ? { ok: true, unattended: true } : { ok: false, refused: "no_standing_grant" };
}

async function sessionIsLive(db: DbOrTx, input: { sid: string; identityId: string; requester: SuiteReadRequester; now: Date }): Promise<boolean> {
  const since = new Date(input.now.getTime() - SUITE_SESSION_PRESENCE_MS);
  const active = new Date(input.now.getTime() - SUITE_SESSION_ACTIVE_MS);
  const rows = await db
    .select({ id: authCodes.id })
    .from(authCodes)
    .leftJoin(suiteSessionsEnded, eq(suiteSessionsEnded.sid, authCodes.sid))
    .leftJoin(suiteSessionsSeen, and(eq(suiteSessionsSeen.sid, authCodes.sid), eq(suiteSessionsSeen.identityId, input.identityId)))
    .where(
      and(
        eq(authCodes.sid, input.sid),
        eq(authCodes.identityId, input.identityId),
        eq(authCodes.app, input.requester),
        // A code that became an assertion, which a replay never withdrew: a sign-in that happened.
        isNotNull(authCodes.assertionJti),
        isNull(authCodes.assertionRevokedAt),
        gt(authCodes.createdAt, since),
        isNull(suiteSessionsEnded.sid),
        // Seen by Admin lately: the sign-in itself, or a bell read from that browser since.
        or(gt(authCodes.createdAt, active), gt(suiteSessionsSeen.seenAt, active)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Unverified: read for its `iat` before any check, and for `run` only once the signature holds. */
function payloadOf(token: string): Record<string, unknown> | null {
  try {
    const payload: unknown = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
    return payload && typeof payload === "object" ? (payload as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Before any check: only to pick the verifier's clock and refuse an old one early. */
function claimedIat(token: string): number | null {
  const iat = payloadOf(token)?.iat;
  return typeof iat === "number" && Number.isSafeInteger(iat) ? iat : null;
}

/**
 * `live` for a person's own tool call, `scheduled` for one minted for a scheduled run (its signed `run`
 * claim), null otherwise.
 */
async function callIsTheirs(
  db: DbOrTx,
  input: { token: string; identityId: string; appUserId: string; requester: SuiteReadRequester; now: Date },
): Promise<"live" | "scheduled" | null> {
  const iat = claimedIat(input.token);
  const now = Math.floor(input.now.getTime() / 1000);
  if (iat === null || now - iat > CALL_PRESENCE_MAX_AGE_SECONDS || iat > now + ASSERTION_CLOCK_SKEW_SECONDS) return null;
  const verified = await createAssertionClient({
    issuer: env().APP_ORIGIN,
    appId: input.requester,
    typ: SUITE_MCP_TOKEN_TYP,
    // Read here, not fetched: the set a product reads at /.well-known/jwks.json.
    fetchImpl: (async () => Response.json({ keys: await publishedJwks(db, input.now) })) as unknown as typeof fetch,
    // Verified as of its own issue time, so a minute that ran out in a long call is not a refusal; the window,
    // checked again on the verified `iat` below, is how old it may be.
    clock: () => new Date(iat * 1000),
  }).verify(input.token);
  if (!verified.ok) return null;
  const { claims } = verified;
  const theirs =
    claims.iat === iat &&
    claims.exp - claims.iat <= SUITE_MCP_TOKEN_MAX_SECONDS &&
    claims.sub === input.identityId &&
    claims.app_user_id === input.appUserId;
  if (!theirs) return null;
  // The signature holds, so the payload is Admin's own.
  return payloadOf(input.token)?.run === SCHEDULED_RUN_CLAIM.run ? "scheduled" : "live";
}

/** So its id is never given to another sign-in. */
export async function suiteSessionEnded(db: DbOrTx, sid: string): Promise<boolean> {
  return (await db.select({ sid: suiteSessionsEnded.sid }).from(suiteSessionsEnded).where(eq(suiteSessionsEnded.sid, sid)).limit(1)).length > 0;
}

/**
 * Called by the suite sign-out for every `sid` it ends, so a product that still names one is never taken as
 * the person being there. Idempotent.
 */
export async function endSuiteSession(db: DbOrTx, sid: string): Promise<void> {
  if (!sid) return;
  await db.insert(suiteSessionsEnded).values({ sid }).onConflictDoNothing();
  await db.delete(suiteSessionsSeen).where(eq(suiteSessionsSeen.sid, sid));
}
