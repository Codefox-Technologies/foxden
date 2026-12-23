import { and, asc, count, eq, gt, lt, lte, ne, or, sql } from "drizzle-orm";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { generateToken, safeEqual, sha256Hex } from "@/common/crypto";
import { newId } from "@/common/ids";
import type { Db } from "@/db/client";
import { hostedNames } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import {
  challengeBodySha256,
  challengePath,
  checkChallenge,
  type ChallengeFetch,
  type ChallengeOutcome,
} from "./challenge";
import { DnsError, type HostedDns } from "./dns";
import { checkIpv4, checkName, fqdnFor, generateLabel, isLabelShaped, NAME_PATTERN } from "./policy";

/**
 * A name is tied to **proven control of an IPv4**, not to an account: verifying fetches the challenge from the
 * IP itself and only then writes the records and mints the release secret, the name's one owner credential.
 * An act's audit row commits in the act's transaction; a refusal's is best-effort. Neither ever carries the
 * challenge body, the token or a secret.
 */

export interface HostedNamesPorts {
  dns: HostedDns;
  fetch: ChallengeFetch;
  domain: string;
  /** Per rolling seven days, before claims answer `capacity`. */
  weeklyCap: number;
  /** Live or pending at once, because of the zone's record limit. */
  liveCap: number;
  now?: () => Date;
  challengeTimeoutMs?: number;
  /** Tests only. */
  randomBytes?: (size: number) => Uint8Array;
}

export const CHALLENGE_TTL_MS = 10 * 60_000;
/** Each one is an outbound fetch to a caller-chosen address. */
export const MAX_VERIFY_ATTEMPTS = 5;
export const WEEK_MS = 7 * 24 * 60 * 60_000;
/**
 * The window in which whoever next gets a deleted server's IP could get a certificate for its name. The box
 * renews every six hours, so either side can be unreachable for most of a week before a name lapses.
 */
export const LEASE_MS = WEEK_MS;
const LABEL_TRIES = 5;

const ID_PATTERN = /^hn_[0-9a-z]{1,64}$/;

type ClaimResult =
  | {
      ok: true;
      id: string;
      label: string;
      fqdn: string;
      challenge: { path: string; body: string };
      expiresAt: Date;
    }
  | { ok: false; error: "bad_request"; reason: "name" | "reserved_word" | "ipv4" }
  | { ok: false; error: "ip_not_public" }
  | { ok: false; error: "capacity" };

export type VerifyResult =
  | { ok: true; label: string; fqdn: string; ipv4: string; releaseSecret: string }
  | { ok: false; error: "not_found" | "not_pending" | "expired" | "rate_limited" | "dns_failed" }
  | {
      ok: false;
      error: "challenge_failed";
      ipv4: string;
      outcome: Exclude<ChallengeOutcome, { kind: "matched" }>;
    };

export type ReleaseResult =
  | { ok: true; alreadyReleased: boolean }
  | { ok: false; error: "unauthorized" | "dns_failed" };

type RenewResult =
  | { ok: true; leaseExpiresAt: Date }
  | { ok: false; error: "unauthorized" | "expired" | "released" };

type TakedownResult =
  | { ok: true; alreadyReleased: boolean }
  | { ok: false; error: "not_found" | "dns_failed" };

function clock(ports: { now?: () => Date }): Date {
  return ports.now?.() ?? new Date();
}

async function refused(db: Db, step: string, entityId: string, after: Record<string, unknown>): Promise<void> {
  await writeAudit(db, {
    actorIdentityId: null,
    action: "hosted_name.refused",
    entityType: "hosted_name",
    entityId,
    after: { step, ...after },
  }).catch(() => {});
}

export async function claimHostedName(
  db: Db,
  ports: HostedNamesPorts,
  input: { name: unknown; ipv4: unknown; callerIp: string },
): Promise<ClaimResult> {
  const now = clock(ports);
  // Only a value of the right shape reaches the audit log; anything else from an unauthenticated caller is
  // "invalid".
  const subject = typeof input.name === "string" && NAME_PATTERN.test(input.name) ? input.name : "invalid";
  const ip = input.callerIp;

  const name = checkName(input.name);
  if (!name.ok) {
    const reason = name.reason === "reserved" ? "reserved_word" : "name";
    await refused(db, "claim", subject, { ip, reason });
    return { ok: false, error: "bad_request", reason };
  }

  const address = checkIpv4(input.ipv4);
  if (!address.ok) {
    if (address.reason === "malformed") {
      await refused(db, "claim", subject, { ip, reason: "ipv4" });
      return { ok: false, error: "bad_request", reason: "ipv4" };
    }
    await refused(db, "claim", subject, { ip, reason: "ip_not_public", ipv4: input.ipv4 });
    return { ok: false, error: "ip_not_public" };
  }

  const [verifiedThisWeek] = await db
    .select({ n: count() })
    .from(hostedNames)
    .where(gt(hostedNames.verifiedAt, new Date(now.getTime() - WEEK_MS)));
  if ((verifiedThisWeek?.n ?? 0) >= ports.weeklyCap) {
    await refused(db, "claim", subject, { ip, reason: "capacity", cap: ports.weeklyCap });
    return { ok: false, error: "capacity" };
  }
  const [held] = await db
    .select({ n: count() })
    .from(hostedNames)
    // An expired pending row holds no records and never will.
    .where(or(eq(hostedNames.status, "live"), and(eq(hostedNames.status, "pending"), gt(hostedNames.expiresAt, now))));
  if ((held?.n ?? 0) >= ports.liveCap) {
    await refused(db, "claim", subject, { ip, reason: "capacity", liveCap: ports.liveCap });
    return { ok: false, error: "capacity" };
  }

  const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS);
  for (let attempt = 0; attempt < LABEL_TRIES; attempt++) {
    const id = newId("hn");
    const label = generateLabel(name.name, ports.randomBytes);
    const token = generateToken();
    const body = generateToken();
    try {
      await db.transaction(async (tx) => {
        await tx.insert(hostedNames).values({
          id,
          label,
          ipv4: address.ipv4,
          challengeToken: token,
          challengeBodySha256: challengeBodySha256(body),
          expiresAt,
          createdIp: ip,
          createdAt: now,
        });
        await writeAudit(tx, {
          actorIdentityId: null,
          action: "hosted_name.claimed",
          entityType: "hosted_name",
          entityId: id,
          after: { label, ipv4: address.ipv4, ip },
        });
      });
    } catch (error) {
      // Labels are never reused, so a released one collides too.
      if (isUniqueViolation(error)) continue;
      throw error;
    }
    return {
      ok: true,
      id,
      label,
      fqdn: fqdnFor(label, ports.domain),
      challenge: { path: challengePath(token), body },
      expiresAt,
    };
  }
  throw new Error(`hosted names: no free label for "${name.name}" after ${LABEL_TRIES} tries`);
}

/**
 * In order of precedence. The atomic UPDATE in `verifyHostedName` carries the same predicates; this names the
 * one that refused.
 */
export function whyNotVerifiable(
  row: { status: string; expiresAt: Date; verifyAttempts: number } | undefined,
  now: Date,
): "not_found" | "not_pending" | "expired" | "rate_limited" | null {
  if (!row) return "not_found";
  if (row.status !== "pending") return "not_pending";
  if (row.expiresAt.getTime() <= now.getTime()) return "expired";
  if (row.verifyAttempts >= MAX_VERIFY_ATTEMPTS) return "rate_limited";
  return null;
}

export async function verifyHostedName(
  db: Db,
  ports: HostedNamesPorts,
  input: { id: string; callerIp: string },
): Promise<VerifyResult> {
  const now = clock(ports);
  const ip = input.callerIp;

  if (!ID_PATTERN.test(input.id)) {
    await refused(db, "verify", "invalid", { ip, reason: "not_found" });
    return { ok: false, error: "not_found" };
  }

  // Spend an attempt first, atomically: two concurrent verifies cannot both take the fifth, and an expired or
  // settled row costs no fetch.
  const [spent] = await db
    .update(hostedNames)
    .set({ verifyAttempts: sql`${hostedNames.verifyAttempts} + 1` })
    .where(
      and(
        eq(hostedNames.id, input.id),
        eq(hostedNames.status, "pending"),
        gt(hostedNames.expiresAt, now),
        lt(hostedNames.verifyAttempts, MAX_VERIFY_ATTEMPTS),
      ),
    )
    .returning({
      id: hostedNames.id,
      label: hostedNames.label,
      ipv4: hostedNames.ipv4,
      challengeToken: hostedNames.challengeToken,
      challengeBodySha256: hostedNames.challengeBodySha256,
      verifyAttempts: hostedNames.verifyAttempts,
    });

  if (!spent) {
    const [row] = await db
      .select({ status: hostedNames.status, expiresAt: hostedNames.expiresAt, verifyAttempts: hostedNames.verifyAttempts })
      .from(hostedNames)
      .where(eq(hostedNames.id, input.id))
      .limit(1);
    // Null only when a concurrent verify settled the row between the two statements.
    const reason = whyNotVerifiable(row, now) ?? "not_pending";
    await refused(db, "verify", input.id, { ip, reason });
    return { ok: false, error: reason };
  }

  const outcome = await checkChallenge(
    ports.fetch,
    { ipv4: spent.ipv4, token: spent.challengeToken, expectedBodySha256: spent.challengeBodySha256 },
    { timeoutMs: ports.challengeTimeoutMs },
  );
  if (outcome.kind !== "matched") {
    await refused(db, "verify", spent.id, {
      ip,
      reason: "challenge_failed",
      seen: outcome.kind,
      ...(outcome.kind === "status" ? { status: outcome.status } : {}),
      attempt: spent.verifyAttempts,
    });
    return { ok: false, error: "challenge_failed", ipv4: spent.ipv4, outcome };
  }

  return goLive(db, ports, { id: spent.id, label: spent.label, ipv4: spent.ipv4 }, now, ip);
}

/**
 * A name proven for an IPv4 **replaces** every other live name on it, because its owner no longer controls the
 * box. Their records go first, then ours. A DNS failure leaves this row pending, so the next verify retries.
 * The unique index allows one live name per IPv4: if another went live meanwhile, the write fails on it and
 * the round repeats.
 */
async function goLive(
  db: Db,
  ports: HostedNamesPorts,
  row: { id: string; label: string; ipv4: string },
  now: Date,
  ip: string,
): Promise<VerifyResult> {
  for (let round = 0; round < 3; round++) {
    const others = await db
      .select({ id: hostedNames.id, label: hostedNames.label })
      .from(hostedNames)
      .where(and(eq(hostedNames.ipv4, row.ipv4), eq(hostedNames.status, "live"), ne(hostedNames.id, row.id)));

    for (const other of others) {
      const removed = await dnsStep(db, () => ports.dns.remove(other.label), row.id, ip, `supersede ${other.label}`);
      if (removed) return removed;
      await db.transaction(async (tx) => {
        const [released] = await tx
          .update(hostedNames)
          .set({ status: "released", releasedAt: now, releasedReason: "superseded" })
          .where(and(eq(hostedNames.id, other.id), eq(hostedNames.status, "live")))
          .returning({ id: hostedNames.id });
        if (released) {
          await writeAudit(tx, {
            actorIdentityId: null,
            action: "hosted_name.superseded",
            entityType: "hosted_name",
            entityId: other.id,
            after: { label: other.label, ipv4: row.ipv4, by: row.label, byId: row.id, ip },
          });
        }
      });
    }

    const written = await dnsStep(db, () => ports.dns.upsert(row.label, row.ipv4), row.id, ip, "write records");
    if (written) return written;

    const releaseSecret = generateToken();
    let live: boolean;
    try {
      live = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(hostedNames)
          .set({
            status: "live",
            verifiedAt: now,
            releaseSecretSha256: sha256Hex(releaseSecret),
            leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
          })
          .where(and(eq(hostedNames.id, row.id), eq(hostedNames.status, "pending")))
          .returning({ id: hostedNames.id });
        if (!updated) return false;
        await writeAudit(tx, {
          actorIdentityId: null,
          action: "hosted_name.verified",
          entityType: "hosted_name",
          entityId: row.id,
          after: { label: row.label, ipv4: row.ipv4, ip, superseded: others.map((o) => o.label) },
        });
        return true;
      });
    } catch (error) {
      if (isUniqueViolation(error)) continue;
      throw error;
    }

    if (!live) {
      // Settled while we fetched. Live: a concurrent verify of this row won, and its records are the ones just
      // written, so leave them. Released: an operator took it down, and its records must not outlive it.
      const [current] = await db
        .select({ status: hostedNames.status })
        .from(hostedNames)
        .where(eq(hostedNames.id, row.id))
        .limit(1);
      if (current?.status === "released") await ports.dns.remove(row.label).catch(() => {});
      await refused(db, "verify", row.id, { ip, reason: "not_pending" });
      return { ok: false, error: "not_pending" };
    }

    return { ok: true, label: row.label, fqdn: fqdnFor(row.label, ports.domain), ipv4: row.ipv4, releaseSecret };
  }
  throw new Error(`hosted names: ${row.label} lost the race for ${row.ipv4} three times`);
}

/** A `DnsError` becomes an audited `dns_failed`; anything else is a bug and throws. */
async function dnsStep(
  db: Db,
  write: () => Promise<void>,
  entityId: string,
  ip: string,
  what: string,
): Promise<{ ok: false; error: "dns_failed" } | null> {
  try {
    await write();
    return null;
  } catch (error) {
    if (!(error instanceof DnsError)) throw error;
    await refused(db, "verify", entityId, { ip, reason: "dns_failed", what, detail: error.message });
    return { ok: false, error: "dns_failed" };
  }
}

/** Compared against when there is no stored hash, so every path does one comparison. */
const NO_SECRET = sha256Hex("hosted-names:no-secret");

/**
 * In constant time. An unknown label, a name never verified and a wrong secret take the same path and give the
 * same `false`.
 */
export function releaseSecretMatches(stored: string | null | undefined, presented: string | null): boolean {
  const match = safeEqual(sha256Hex(presented ?? ""), stored ?? NO_SECRET);
  return match && Boolean(stored) && Boolean(presented);
}

/**
 * An unknown label and a wrong secret are one answer, or this is an oracle for which names exist; the audit
 * row says which. Releasing again with the right secret is success. A DNS failure leaves the name live, so a
 * retry has something to do.
 */
export async function releaseHostedNameWithSecret(
  db: Db,
  ports: { dns: HostedDns; now?: () => Date },
  input: { label: string; secret: string | null; callerIp: string },
): Promise<ReleaseResult> {
  const now = clock(ports);
  const ip = input.callerIp;
  const [row] = isLabelShaped(input.label)
    ? await db
        .select({
          id: hostedNames.id,
          label: hostedNames.label,
          ipv4: hostedNames.ipv4,
          status: hostedNames.status,
          releaseSecretSha256: hostedNames.releaseSecretSha256,
        })
        .from(hostedNames)
        .where(eq(hostedNames.label, input.label))
        .limit(1)
    : [];

  if (!releaseSecretMatches(row?.releaseSecretSha256, input.secret) || !row) {
    const reason = !row
      ? "unknown_label"
      : !input.secret
        ? "no_secret"
        : !row.releaseSecretSha256
          ? "never_verified"
          : "wrong_secret";
    await refused(db, "release", row?.id ?? (isLabelShaped(input.label) ? input.label : "invalid"), { ip, reason });
    return { ok: false, error: "unauthorized" };
  }

  if (row.status === "released") {
    await writeAudit(db, {
      actorIdentityId: null,
      action: "hosted_name.released",
      entityType: "hosted_name",
      entityId: row.id,
      after: { label: row.label, ip, already: true },
    }).catch(() => {});
    return { ok: true, alreadyReleased: true };
  }

  try {
    await ports.dns.remove(row.label);
  } catch (error) {
    if (!(error instanceof DnsError)) throw error;
    await refused(db, "release", row.id, { ip, reason: "dns_failed", detail: error.message });
    return { ok: false, error: "dns_failed" };
  }

  await db.transaction(async (tx) => {
    const [released] = await tx
      .update(hostedNames)
      .set({ status: "released", releasedAt: now, releasedReason: "owner" })
      .where(and(eq(hostedNames.id, row.id), ne(hostedNames.status, "released")))
      .returning({ id: hostedNames.id });
    await writeAudit(tx, {
      actorIdentityId: null,
      action: "hosted_name.released",
      entityType: "hosted_name",
      entityId: row.id,
      // Superseded between our read and this write: released either way.
      after: { label: row.label, ipv4: row.ipv4, ip, reason: "owner", already: !released },
    });
  });
  return { ok: true, alreadyReleased: false };
}

/**
 * An unknown label and a wrong secret are the same `unauthorized`. A lease that has run out is never revived,
 * even before the sweep: the UPDATE here requires `lease_expires_at > now` and the sweep's `<= now`, so the
 * two cannot race.
 */
export async function renewHostedName(
  db: Db,
  ports: { now?: () => Date },
  input: { label: string; secret: string | null; callerIp: string },
): Promise<RenewResult> {
  const now = clock(ports);
  const ip = input.callerIp;
  const [row] = isLabelShaped(input.label)
    ? await db
        .select({ id: hostedNames.id, status: hostedNames.status, releaseSecretSha256: hostedNames.releaseSecretSha256 })
        .from(hostedNames)
        .where(eq(hostedNames.label, input.label))
        .limit(1)
    : [];

  if (!releaseSecretMatches(row?.releaseSecretSha256, input.secret) || !row) {
    const reason = !row ? "unknown_label" : !input.secret ? "no_secret" : !row.releaseSecretSha256 ? "never_verified" : "wrong_secret";
    await refused(db, "renew", row?.id ?? (isLabelShaped(input.label) ? input.label : "invalid"), { ip, reason });
    return { ok: false, error: "unauthorized" };
  }

  const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);
  const renewed = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(hostedNames)
      .set({ leaseExpiresAt, renewedAt: now })
      .where(and(eq(hostedNames.id, row.id), eq(hostedNames.status, "live"), gt(hostedNames.leaseExpiresAt, now)))
      .returning({ id: hostedNames.id });
    if (!updated) return false;
    await writeAudit(tx, {
      actorIdentityId: null,
      action: "hosted_name.renewed",
      entityType: "hosted_name",
      entityId: row.id,
      after: { label: input.label, ip, leaseExpiresAt: leaseExpiresAt.toISOString() },
    });
    return true;
  });
  if (renewed) return { ok: true, leaseExpiresAt };

  const reason = row.status === "released" ? "released" : "expired";
  await refused(db, "renew", row.id, { ip, reason });
  return { ok: false, error: reason };
}

/**
 * Run with database access, never reachable over HTTP. The records go first; a DNS failure leaves the row as
 * it was, so it can be retried.
 */
export async function releaseHostedName(
  db: Db,
  ports: { dns: HostedDns; now?: () => Date },
  input: {
    label: string;
    actorIdentityId?: string | null;
    note?: string;
    /** `expired` is the sweep's: it releases only a live name whose lease has run out. */
    reason?: "takedown" | "expired";
  },
): Promise<TakedownResult> {
  const now = clock(ports);
  const reason = input.reason ?? "takedown";
  const [row] = isLabelShaped(input.label)
    ? await db
        .select({
          id: hostedNames.id,
          label: hostedNames.label,
          ipv4: hostedNames.ipv4,
          status: hostedNames.status,
          leaseExpiresAt: hostedNames.leaseExpiresAt,
        })
        .from(hostedNames)
        .where(eq(hostedNames.label, input.label))
        .limit(1)
    : [];
  if (!row) return { ok: false, error: "not_found" };
  if (row.status === "released") return { ok: true, alreadyReleased: true };
  if (reason === "expired" && !(row.status === "live" && row.leaseExpiresAt !== null && row.leaseExpiresAt <= now)) {
    return { ok: false, error: "not_found" };
  }

  try {
    // Pending too: a verify that wrote its records and failed to commit leaves records behind a pending row.
    await ports.dns.remove(row.label);
  } catch (error) {
    if (!(error instanceof DnsError)) throw error;
    await refused(db, reason === "expired" ? "expire" : "takedown", row.id, { reason: "dns_failed", detail: error.message });
    return { ok: false, error: "dns_failed" };
  }

  return db.transaction(async (tx) => {
    const [released] = await tx
      .update(hostedNames)
      .set({ status: "released", releasedAt: now, releasedReason: reason })
      .where(
        and(
          eq(hostedNames.id, row.id),
          ne(hostedNames.status, "released"),
          // A renewal cannot land on an expired lease, so this holds from the read to here.
          ...(reason === "expired" ? [lte(hostedNames.leaseExpiresAt, now)] : []),
        ),
      )
      .returning({ id: hostedNames.id });
    if (!released) return { ok: true, alreadyReleased: true } as const;
    await writeAudit(tx, {
      actorIdentityId: input.actorIdentityId ?? null,
      action: reason === "expired" ? "hosted_name.expired" : "hosted_name.taken_down",
      entityType: "hosted_name",
      entityId: row.id,
      after: { label: row.label, ipv4: row.ipv4, was: row.status, ...(input.note ? { note: input.note } : {}) },
    });
    return { ok: true, alreadyReleased: false } as const;
  });
}

/** Each is a DNS call, and the next sweep takes the rest. */
export const EXPIRE_BATCH = 25;

/**
 * Records first, so a DNS failure leaves the row live and the next sweep retries. Safe in more than one
 * process: removing a removed record is a no-op and the release is conditional.
 */
export async function expireHostedNames(
  db: Db,
  ports: { dns: HostedDns; now?: () => Date },
  limit = EXPIRE_BATCH,
): Promise<{ expired: string[]; failed: string[] }> {
  const now = clock(ports);
  const due = await db
    .select({ label: hostedNames.label })
    .from(hostedNames)
    .where(and(eq(hostedNames.status, "live"), lte(hostedNames.leaseExpiresAt, now)))
    .orderBy(asc(hostedNames.leaseExpiresAt))
    .limit(limit);
  const expired: string[] = [];
  const failed: string[] = [];
  for (const { label } of due) {
    const result = await releaseHostedName(db, { dns: ports.dns, now: () => now }, { label, reason: "expired" });
    if (result.ok && !result.alreadyReleased) expired.push(label);
    else if (!result.ok && result.error === "dns_failed") failed.push(label);
  }
  return { expired, failed };
}
