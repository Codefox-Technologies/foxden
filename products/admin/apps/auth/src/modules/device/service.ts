import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { generateToken, hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { Db, DbOrTx } from "@/db/client";
import { cliTokens, deviceCodes, identities, orgs } from "@/db/schema";

/**
 * The device grant's server half (RFC 8628). Every state transition is an **atomic conditional UPDATE** whose
 * `where` carries the precondition, so a zero-row result IS the refusal: read-then-write would let two polls
 * collect a token from one approval.
 */

const DEVICE_CODE_TTL_MS = 10 * 60 * 1000;
/** Also the floor `slow_down` enforces. */
export const POLL_INTERVAL_SECONDS = 5;
/**
 * Long, so a scripted `foxden update` works unattended. It grants no console access, and every use checks
 * identity and org status again.
 */
const CLI_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** No vowels, so a code is never a word, and no 0/O/1/I/L, which people mistype. */
const USER_CODE_ALPHABET = "BCDFGHJKMNPQRSTVWXYZ23456789";
const USER_CODE_LENGTH = 8;

interface DeviceAuthorization {
  deviceCode: string;
  userCode: string;
  expiresAt: Date;
  intervalSeconds: number;
}

/** RFC 8628's words. `slow_down` and `authorization_pending` mean keep going; the other three are terminal. */
export type PollResult =
  | { status: "pending" }
  | { status: "slow_down" }
  | { status: "denied" }
  | { status: "expired" }
  | { status: "issued"; token: string; identityId: string; email: string; expiresAt: Date };

function randomUserCode(): string {
  // Not Math.random: this code is all that stops an attacker getting THEIR login approved in a victim's session.
  const bytes = new Uint8Array(USER_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => USER_CODE_ALPHABET[b % USER_CODE_ALPHABET.length]).join("");
}

/** For display only, never what is stored or compared. */
export function formatUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Accepts what a human types: lowercase, the hyphen, stray spaces. Null refuses without a database read. */
export function normalizeUserCode(input: string): string | null {
  const cleaned = input.toUpperCase().replace(/[\s-]/g, "");
  if (cleaned.length !== USER_CODE_LENGTH) return null;
  for (const ch of cleaned) {
    if (!USER_CODE_ALPHABET.includes(ch)) return null;
  }
  return cleaned;
}

/**
 * Only a hash of the device code is stored. The unique index keeps a user code unique while a row lives, so a
 * collision retries and never overwrites somebody else's pending login.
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
      // Only a user_code collision is retryable. Anything else must surface.
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new Error("could not allocate a unique user code");
}

interface PendingRequest {
  id: string;
  createdAt: Date;
  expiresAt: Date;
}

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
 * The preconditions are in the WHERE clause, so a second approval of the same code updates nothing and never
 * stamps a different approver.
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

/** The answer to "I didn't start this", the only defence against a phished code. */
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
 * The too-fast check runs before the state read, so a client hammering the endpoint learns no decision at that
 * rate.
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
  // An unknown code and an expired one answer identically, or this is an oracle for which device codes exist.
  if (!row || row.expiresAt <= new Date()) return { status: "expired" };

  if (row.lastPolledAt) {
    const elapsedMs = Date.now() - row.lastPolledAt.getTime();
    if (elapsedMs < POLL_INTERVAL_SECONDS * 1000) {
      // This poll is NOT recorded: a client polling in a tight loop would push its own window forward for ever.
      return { status: "slow_down" };
    }
  }
  await db
    .update(deviceCodes)
    .set({ lastPolledAt: sql`now()` })
    .where(eq(deviceCodes.id, row.id));

  if (row.deniedAt) return { status: "denied" };
  if (!row.approvedAt || !row.identityId) return { status: "pending" };
  // A consumed row is spent, not pending, so a stolen device code cannot be polled again after the real CLI
  // collected.
  if (row.consumedAt) return { status: "expired" };

  // Burn and mint in one transaction: if issuance fails, the approval is not consumed and the next poll tries
  // again.
  return db.transaction(async (tx) => {
    const burned = await tx
      .update(deviceCodes)
      .set({ consumedAt: sql`now()` })
      .where(and(eq(deviceCodes.id, row.id), isNull(deviceCodes.consumedAt)))
      .returning({ id: deviceCodes.id });
    // Lost the race with a concurrent poll, which holds the token.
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
    // Suspended between approving and collecting: no token, as if never approved.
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

interface CliIdentity {
  identityId: string;
  email: string;
  name: string | null;
  orgId: string;
}

/**
 * Every condition is checked again on each call: a suspended person or org must lose the CLI on their next
 * command, not when a thirty-day token lapses.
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

export async function revokeCliToken(db: DbOrTx, token: string): Promise<boolean> {
  if (!token) return false;
  const result = await db
    .update(cliTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(cliTokens.tokenHash, hashToken(token, "cli")), isNull(cliTokens.revokedAt)))
    .returning({ id: cliTokens.id });
  return result.length > 0;
}

export async function pruneExpiredDeviceCodes(db: DbOrTx): Promise<void> {
  await db.delete(deviceCodes).where(sql`${deviceCodes.expiresAt} < now() - interval '1 day'`);
}
