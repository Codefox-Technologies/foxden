/**
 * Verifying an outsider's address (design §8.4, §11.3, §16): a six-digit code sent by email, entered on
 * the link's page, for a share or for a room (0023: a code belongs to exactly one of the two, and a
 * room's names the invitee it is for, or none for someone inviting themselves). Each limit is an
 * operator setting (`shareSettings()`):
 *
 * - a code works for `LIBRARY_VERIFY_CODE_MINUTES`, once, and stops after `LIBRARY_VERIFY_CODE_TRIES`
 *   entries (each entry spends a try in the statement that checks it, so two racing entries cannot both
 *   have the last one);
 * - one address is sent at most `LIBRARY_VERIFY_CODES_PER_ADDRESS` codes an hour, and one link at most
 *   `LIBRARY_VERIFY_CODES_PER_LINK`, whoever asks (ratelimit.ts). A link is a share, or one invitee's link to a
 *   room; the people inviting themselves at a room's own link share a count three times that (`scopeKey`);
 * - asking again replaces the code before it, so only the newest works.
 *
 * The code and the reading of an entry are the suite's (`@codefox/shared/auth/email-otp.ts`). The rest is
 * Library's own on purpose: there is no lockout (a code simply stops after its tries), each try is spent in
 * the statement that checks it, and every limit is an operator setting, so the suite's §9 orchestration
 * does not apply.
 *
 * The code is stored as a keyed digest (`share-code`, secrets.ts), and reaches the delivery lane sealed
 * (`share-mail`): no database read yields a working code. Without email configured nothing is sent and
 * nothing that needs a code is offered.
 */
import { generateOtpCode, otpEntry } from "@codefox/shared/auth/email-otp.ts";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";
import { and, desc, eq, gt, isNull, lt, sql, type SQL } from "drizzle-orm";
import { email as mailConfig, shareSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { shareCodes } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { overLimit, recordAttempt } from "./ratelimit";
import { outsiderKeys, sealForMail } from "./secrets";

/** One address, in the form it is compared and stored in (./address.ts, pure, so a client screen reads it too). */
import { normaliseAddress } from "./address";
export { normaliseAddress };

const digest = (id: string, code: string) => outsiderKeys.hashToken(`${id}:${code}`, "share-code");

export type CodeAsked = { ok: true; email: string } | { ok: false; reason: "no-mail" | "invalid" | "rate-limited"; message: string };

/** What a code opens: a share, or a room (for one of its invitees, or for someone inviting themselves). */
export type CodeScope = { kind: "share"; id: string; organisationId: string } | { kind: "room"; roomId: string; inviteeId: string | null; organisationId: string };

const shareScope = (share: { id: string; organisationId?: string }): CodeScope => ({ kind: "share", id: share.id, organisationId: share.organisationId ?? "" });
/**
 * What a scope's hourly count of codes is kept against. A share is one link. In a room each invitee's codes are
 * counted on their own, so one person asking again and again spends only their own, never the room's; the codes for
 * people inviting themselves at the room's link (no invitee yet) share one count of their own, with a higher ceiling
 * (`joinCodesPerLinkHourly`), which no invitee's codes draw on.
 */
const scopeKey = (scope: CodeScope) => (scope.kind === "share" ? scope.id : scope.inviteeId ? `${scope.roomId}:${scope.inviteeId}` : `${scope.roomId}:join`);
const scopeLimit = (scope: CodeScope, limits: ReturnType<typeof shareSettings>) => (scope.kind === "room" && !scope.inviteeId ? limits.joinCodesPerLinkHourly : limits.codesPerLinkHourly);
const inScope = (scope: CodeScope): SQL =>
  scope.kind === "share"
    ? eq(shareCodes.shareId, scope.id)
    : and(eq(shareCodes.roomId, scope.roomId), scope.inviteeId ? eq(shareCodes.inviteeId, scope.inviteeId) : isNull(shareCodes.inviteeId))!;
/** The delivery that mails a scope's code: a share's (./email.ts's handler) or a room's (lib/outbox/handlers/rooms.ts). */
const mailKind = (scope: CodeScope) => (scope.kind === "share" ? "library.deliver.email.code" : "library.deliver.email.room-code");

/** Sends a code for this scope to `address`, in the caller's transaction (the mail is a delivery it enqueues). */
export async function requestCodeIn(tx: DbOrTx, scope: CodeScope, address: string, now = new Date()): Promise<CodeAsked> {
  if (!mailConfig()) return { ok: false, reason: "no-mail", message: "This Vulpes Library cannot send email right now, so it cannot check your address. Ask the person who shared this." };
  const to = normaliseAddress(address);
  if (!to) return { ok: false, reason: "invalid", message: "Enter your email address." };
  const limits = shareSettings();
  // The counts are read and then written, so each is held for the transaction first (the link's, then the address's,
  // always in that order): a burst of requests at once is counted one by one, and cannot all pass under the limit.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`code-link:${scopeKey(scope)}`}, 0))`);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`code-address:${to}`}, 0))`);
  if ((await overLimit(tx, "code-address", to, limits.codesPerAddressHourly, now)) || (await overLimit(tx, "code-link", scopeKey(scope), scopeLimit(scope, limits), now)))
    return { ok: false, reason: "rate-limited", message: "Too many codes have been asked for. Try again in an hour." };
  await recordAttempt(tx, "code-address", to, now);
  await recordAttempt(tx, "code-link", scopeKey(scope), now);
  // Only the newest code works.
  await tx.update(shareCodes).set({ usedAt: now }).where(and(inScope(scope), eq(shareCodes.email, to), isNull(shareCodes.usedAt)));
  const id = newId("shc");
  const code = generateOtpCode(6);
  const owner = scope.kind === "share" ? { shareId: scope.id } : { roomId: scope.roomId, inviteeId: scope.inviteeId };
  await tx.insert(shareCodes).values({ id, organisationId: scope.organisationId, ...owner, email: to, codeHash: digest(id, code), expiresAt: new Date(now.getTime() + limits.codeTtlMs) });
  await enqueueDelivery(tx, mailKind(scope), { organisationId: scope.organisationId, codeId: id, sealed: sealForMail(code) }, { idempotencyKey: `code:${id}` });
  return { ok: true, email: to };
}

/** Sends a code for this share to `address`, in the caller's transaction (the mail is a delivery it enqueues). */
export const requestCode = (tx: DbOrTx, share: { id: string; organisationId: string }, address: string, now = new Date()): Promise<CodeAsked> => requestCodeIn(tx, shareScope(share), address, now);

export type CodeChecked = { ok: true; email: string } | { ok: false; reason: "wrong" | "spent"; message: string };

/** Checks an entered code against the newest one sent to `address` in this scope; a right one is spent. */
export async function checkCodeIn(db: DbOrTx, scope: CodeScope, address: string, entered: string, now = new Date()): Promise<CodeChecked> {
  const to = normaliseAddress(address);
  const spent: CodeChecked = { ok: false, reason: "spent", message: "That code has expired or been used too many times. Ask for a new one." };
  if (!to) return spent;
  const [latest] = await db
    .select({ id: shareCodes.id })
    .from(shareCodes)
    .where(and(inScope(scope), eq(shareCodes.email, to), isNull(shareCodes.usedAt)))
    .orderBy(desc(shareCodes.createdAt))
    .limit(1);
  if (!latest) return spent;
  // The try is spent before the code is compared, in one statement that refuses once none are left.
  const [tried] = await db
    .update(shareCodes)
    .set({ tries: sql`${shareCodes.tries} + 1` })
    .where(and(eq(shareCodes.id, latest.id), isNull(shareCodes.usedAt), gt(shareCodes.expiresAt, now), lt(shareCodes.tries, shareSettings().codeTries)))
    .returning({ tries: shareCodes.tries, codeHash: shareCodes.codeHash });
  if (!tried) return spent;
  const code = otpEntry(entered, 6);
  if (!code || !safeEqual(digest(latest.id, code), tried.codeHash)) {
    const left = shareSettings().codeTries - tried.tries;
    return left > 0
      ? { ok: false, reason: "wrong", message: `That code is not right. ${left === 1 ? "One more try" : `${left} more tries`} with this code.` }
      : spent;
  }
  const [used] = await db.update(shareCodes).set({ usedAt: now }).where(and(eq(shareCodes.id, latest.id), isNull(shareCodes.usedAt))).returning({ id: shareCodes.id });
  return used ? { ok: true, email: to } : spent;
}

/** Checks an entered code against the newest one sent to `address` for this share; a right one is spent. */
export const checkCode = (db: DbOrTx, share: { id: string }, address: string, entered: string, now = new Date()): Promise<CodeChecked> => checkCodeIn(db, shareScope(share), address, entered, now);

/** Codes a day past their end (the delivery lane's sweep). */
export async function sweepCodes(db: DbOrTx, now = new Date()): Promise<number> {
  const gone = await db.delete(shareCodes).where(lt(shareCodes.expiresAt, new Date(now.getTime() - 86_400_000))).returning({ id: shareCodes.id });
  return gone.length;
}
