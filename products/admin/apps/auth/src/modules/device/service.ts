import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { cliTokens, deviceCodes, identities, orgs } from "@/db/schema";

/**
 * `foxden login` — the device authorization grant (RFC 8628), server half.
 *
 * The CLI asks for a code, shows the human a short `user_code` and a URL, and
 * polls. The human opens the URL in a browser that is (or becomes) signed in
 * through this console's Google front door, types the code, approves. The next
 * poll collects a token.
 *
 * Every state transition here is an **atomic conditional UPDATE** — the
 * `where` clause carries the precondition, and a zero-row result IS the
 * refusal. Read-then-write would let two concurrent polls both collect a token
 * from one approval, which is the whole race this grant has.
 */

/** RFC 8628 §3.2. Ten minutes is long enough to go and find the browser. */
const DEVICE_CODE_TTL_MS = 10 * 60 * 1000;
/** The interval the CLI is told to poll at, and the floor `slow_down` enforces. */
export const POLL_INTERVAL_SECONDS = 5;
/**
 * Thirty days — see the note on `cliTokens`. Long because this is what makes a
 * scripted `foxden update` work unattended; safe because it grants no console
 * access and every use re-checks identity and org status.
 */
const CLI_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * No vowels, so a generated code is never a word — including the ones that
 * would make an operator screenshot it. No 0/O/1/I/L either: those are the
 * pairs people mistype reading a code off one screen and into another, and a
 * mistyped code is indistinguishable from a wrong one.
 */
const USER_CODE_ALPHABET = "BCDFGHJKMNPQRSTVWXYZ23456789";
const USER_CODE_LENGTH = 8;

export interface DeviceAuthorization {
  deviceCode: string;
  userCode: string;
  expiresAt: Date;
  intervalSeconds: number;
}

/**
 * The poll's answers, in RFC 8628's vocabulary. `slow_down` and
 * `authorization_pending` are both "keep going"; the other three are terminal.
 */
export type PollResult =
  | { status: "pending" }
  | { status: "slow_down" }
  | { status: "denied" }
  | { status: "expired" }
  | { status: "issued"; token: string; identityId: string; email: string; expiresAt: Date };

function randomUserCode(): string {
  // crypto.getRandomValues, not Math.random: this is the value a human sees
  // and the only thing standing between an attacker and approving THEIR login
  // in a victim's browser session.
  const bytes = new Uint8Array(USER_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => USER_CODE_ALPHABET[b % USER_CODE_ALPHABET.length]).join("");
}

/** `XXXX-XXXX` for display only — never what is stored or compared. */
export function formatUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/**
 * Accepts what a human actually types: lowercase, the hyphen, stray spaces.
 * Returns null for anything that is not a well-formed code, so the caller
 * refuses without a database round trip.
 */
export function normalizeUserCode(input: string): string | null {
  const cleaned = input.toUpperCase().replace(/[\s-]/g, "");
  if (cleaned.length !== USER_CODE_LENGTH) return null;
  for (const ch of cleaned) {
    if (!USER_CODE_ALPHABET.includes(ch)) return null;
  }
  return cleaned;
}

/**
 * Start a login. Returns the device code (the CLI's secret) and the user code
 * (the human's). Only hashes of the former are stored.
 *
 * The user code is unique while a row lives, and the unique index is what
 * enforces that — a collision retries rather than overwriting somebody else's
 * pending login.
 */
export async function startDeviceAuthorization(db: Db): Promise<DeviceAuthorization> {
  const deviceCode = generateToken();
  const expiresAt = new Date(Date.now() + DEVICE_CODE_TTL_MS);

  for (let attempt = 0; attempt < 5; attempt++) {
    const userCode = randomUserCode();
    try {
      await db.insert(deviceCodes).values({
        id: newId("dev"),
        deviceCodeHash: hashToken(deviceCode, "device"),
        userCode,
        expiresAt,
      });
      return { deviceCode, userCode, expiresAt, intervalSeconds: POLL_INTERVAL_SECONDS };
    } catch (error) {
      // Only a user_code collision is retryable. Anything else (a dead
      // connection, a constraint we did not anticipate) must surface.
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new Error("could not allocate a unique user code");
}

export interface PendingRequest {
  id: string;
  createdAt: Date;
  expiresAt: Date;
}

/**
 * The row behind a user code, if it is still awaiting a decision. Expired,
 * decided and consumed rows all read as `null` — the approval page must not
 * offer to approve something that cannot be approved.
 */
export async function findPendingByUserCode(
  db: DbOrTx,
  userCode: string,
): Promise<PendingRequest | null> {
  const rows = await db
    .select({
      id: deviceCodes.id,
      createdAt: deviceCodes.createdAt,
      expiresAt: deviceCodes.expiresAt,
    })
    .from(deviceCodes)
    .where(
      and(
        eq(deviceCodes.userCode, userCode),
        gt(deviceCodes.expiresAt, new Date()),
        isNull(deviceCodes.approvedAt),
        isNull(deviceCodes.deniedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Approve a pending request as `identityId`.
 *
 * The preconditions live in the WHERE clause, so a second approval of the same
 * code (a double-clicked button, a replayed form post) updates zero rows and
 * returns false rather than re-stamping a different approver onto it.
 */
export async function approve(db: Db, userCode: string, identityId: string): Promise<boolean> {
  const result = await db
    .update(deviceCodes)
    .set({ approvedAt: sql`now()`, identityId })
    .where(
      and(
        eq(deviceCodes.userCode, userCode),
        gt(deviceCodes.expiresAt, new Date()),
        isNull(deviceCodes.approvedAt),
        isNull(deviceCodes.deniedAt),
      ),
    )
    .returning({ id: deviceCodes.id });
  return result.length > 0;
}

/**
 * Deny a pending request — the answer to "I didn't start this", which is the
 * only defence against a phished code, so it is a first-class button and not
 * just "close the tab".
 */
export async function deny(db: Db, userCode: string): Promise<boolean> {
  const result = await db
    .update(deviceCodes)
    .set({ deniedAt: sql`now()` })
    .where(
      and(
        eq(deviceCodes.userCode, userCode),
        gt(deviceCodes.expiresAt, new Date()),
        isNull(deviceCodes.approvedAt),
        isNull(deviceCodes.deniedAt),
      ),
    )
    .returning({ id: deviceCodes.id });
  return result.length > 0;
}

/**
 * One poll from the CLI.
 *
 * Order matters: the too-fast check runs before the state read, so a client
 * hammering the endpoint is told to slow down without a decision being
 * disclosed at that rate. Then, in order: unknown/expired, denied, pending,
 * and finally the single-use collection.
 */
export async function poll(db: Db, deviceCode: string, label?: string): Promise<PollResult> {
  const hash = hashToken(deviceCode, "device");

  const rows = await db
    .select({
      id: deviceCodes.id,
      identityId: deviceCodes.identityId,
      approvedAt: deviceCodes.approvedAt,
      deniedAt: deviceCodes.deniedAt,
      consumedAt: deviceCodes.consumedAt,
      lastPolledAt: deviceCodes.lastPolledAt,
      expiresAt: deviceCodes.expiresAt,
    })
    .from(deviceCodes)
    .where(eq(deviceCodes.deviceCodeHash, hash))
    .limit(1);

  const row = rows[0];
  // An unknown code and an expired one answer identically. A different answer
  // would turn this endpoint into an oracle for which device codes exist.
  if (!row || row.expiresAt <= new Date()) return { status: "expired" };

  if (row.lastPolledAt) {
    const elapsedMs = Date.now() - row.lastPolledAt.getTime();
    if (elapsedMs < POLL_INTERVAL_SECONDS * 1000) {
      // Deliberately NOT recording this poll: a client that ignores slow_down
      // and polls in a tight loop would otherwise keep pushing its own window
      // forward and never be allowed through at all.
      return { status: "slow_down" };
    }
  }
  await db
    .update(deviceCodes)
    .set({ lastPolledAt: sql`now()` })
    .where(eq(deviceCodes.id, row.id));

  if (row.deniedAt) return { status: "denied" };
  if (!row.approvedAt || !row.identityId) return { status: "pending" };
  // A consumed row is spent, not pending: answering "expired" is what stops a
  // stolen device code from being polled again after the real CLI collected.
  if (row.consumedAt) return { status: "expired" };

  // Burn the row and mint in one transaction: if issuance fails, the approval
  // is not consumed, and the operator's next poll tries again rather than
  // being told to start over.
  return db.transaction(async (tx) => {
    const burned = await tx
      .update(deviceCodes)
      .set({ consumedAt: sql`now()` })
      .where(and(eq(deviceCodes.id, row.id), isNull(deviceCodes.consumedAt)))
      .returning({ id: deviceCodes.id });
    // Lost the race with a concurrent poll — the other one holds the token.
    if (burned.length === 0) return { status: "expired" } as const;

    const identity = await tx
      .select({
        id: identities.id,
        email: identities.email,
        status: identities.status,
        orgStatus: orgs.status,
      })
      .from(identities)
      .innerJoin(orgs, eq(identities.orgId, orgs.id))
      .where(eq(identities.id, row.identityId!))
      .limit(1);

    const who = identity[0];
    // Suspended between approving and collecting. Rare, and the answer is the
    // same as never having been approved: no token.
    if (!who || who.status !== "active" || who.orgStatus !== "active") {
      return { status: "denied" } as const;
    }

    const token = generateToken();
    const expiresAt = new Date(Date.now() + CLI_TOKEN_TTL_MS);
    await tx.insert(cliTokens).values({
      id: newId("clt"),
      tokenHash: hashToken(token, "cli"),
      identityId: who.id,
      label: label ?? null,
      expiresAt,
    });

    return { status: "issued", token, identityId: who.id, email: who.email, expiresAt } as const;
  });
}

export interface CliIdentity {
  identityId: string;
  email: string;
  name: string | null;
  orgId: string;
}

/**
 * Resolve a stored CLI token to the person behind it.
 *
 * Every condition is re-checked per call rather than baked into the token —
 * same rule as the console session, and it matters more here because this
 * token lives for thirty days on a laptop: a suspended person or a suspended
 * org must lose the CLI on their next command, not when the token lapses.
 */
export async function validateCliToken(db: DbOrTx, token: string): Promise<CliIdentity | null> {
  if (!token) return null;

  const rows = await db
    .select({
      tokenId: cliTokens.id,
      identityId: identities.id,
      email: identities.email,
      name: identities.name,
      status: identities.status,
      orgId: identities.orgId,
      orgStatus: orgs.status,
    })
    .from(cliTokens)
    .innerJoin(identities, eq(cliTokens.identityId, identities.id))
    .innerJoin(orgs, eq(identities.orgId, orgs.id))
    .where(
      and(
        eq(cliTokens.tokenHash, hashToken(token, "cli")),
        gt(cliTokens.expiresAt, new Date()),
        isNull(cliTokens.revokedAt),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  if (row.status !== "active" || row.orgStatus !== "active") return null;

  // Best-effort: a failed bookkeeping write must not fail the command.
  await db
    .update(cliTokens)
    .set({ lastUsedAt: sql`now()` })
    .where(eq(cliTokens.id, row.tokenId))
    .catch(() => {});

  return {
    identityId: row.identityId,
    email: row.email,
    name: row.name,
    orgId: row.orgId,
  };
}

/** `foxden logout` — revoke the one token that was presented. */
export async function revokeCliToken(db: DbOrTx, token: string): Promise<boolean> {
  if (!token) return false;
  const result = await db
    .update(cliTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(cliTokens.tokenHash, hashToken(token, "cli")), isNull(cliTokens.revokedAt)))
    .returning({ id: cliTokens.id });
  return result.length > 0;
}

/** Housekeeping, safe on any request path. Device codes are short-lived and
 * numerous; expired ones carry nothing worth keeping. */
export async function pruneExpiredDeviceCodes(db: DbOrTx): Promise<void> {
  await db.delete(deviceCodes).where(sql`${deviceCodes.expiresAt} < now() - interval '1 day'`);
}
