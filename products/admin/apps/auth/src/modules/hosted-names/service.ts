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
 * Hosted names: claim, verify, renew, release, expire.
 *
 * A name is tied to **proven control of an IPv4**, not to an account: the
 * renter is usually a stranger to Codefox. Claiming hands out a challenge;
 * verifying fetches it from the IP itself and only then writes the records and
 * mints the release secret, the name's one owner credential.
 *
 * Every outcome is audited (`hosted_name.*`, no actor — the caller has no
 * identity here, exactly like `cli_artifact.refused`). An act's audit row
 * commits in the same transaction as the act; a refusal's is best-effort.
 * Neither ever carries the challenge body, the token or a secret.
 */

export interface HostedNamesPorts {
  dns: HostedDns;
  fetch: ChallengeFetch;
  /** `hosted.codefox.ai`. */
  domain: string;
  /** Names verified per rolling seven days before claims answer `capacity`. */
  weeklyCap: number;
  /** Names live or pending at once before claims answer `capacity` — the zone's record limit. */
  liveCap: number;
  now?: () => Date;
  challengeTimeoutMs?: number;
  /** The label suffix's randomness. Tests only. */
  randomBytes?: (size: number) => Uint8Array;
}

/** How long a challenge is valid (contract §3). */
export const CHALLENGE_TTL_MS = 10 * 60_000;
/** Verifications per name. Each one is an outbound fetch to a caller-chosen address. */
export const MAX_VERIFY_ATTEMPTS = 5;
export const WEEK_MS = 7 * 24 * 60 * 60_000;
/**
 * How long a live name holds without its box renewing it (contract §5): the
 * most a server deleted outside foxden keeps its name, and so the window in
 * which whoever the cloud hands its IP to next could get a certificate for
 * it. The box renews every six hours, so a box (or this service) can be
 * unreachable for most of a week before a name lapses; past that, the name
 * goes. That is the bounded failure invariant 1 allows: nothing on the box
 * ever waits on a renewal.
 */
export const LEASE_MS = WEEK_MS;
/** Fresh labels tried when one collides with an existing row. */
const LABEL_TRIES = 5;

const ID_PATTERN = /^hn_[0-9a-z]{1,64}$/;

export type ClaimResult =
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

export type RenewResult =
  | { ok: true; leaseExpiresAt: Date }
  | { ok: false; error: "unauthorized" | "expired" | "released" };

export type TakedownResult =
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

// Claim

export async function claimHostedName(
  db: Db,
  ports: HostedNamesPorts,
  input: { name: unknown; ipv4: unknown; callerIp: string },
): Promise<ClaimResult> {
  const now = clock(ports);
  // Only a value of the right shape reaches the audit log; anything else
  // from an unauthenticated caller is recorded as "invalid".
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
      // A label (or, never in practice, a token) already taken: a fresh
      // suffix. Labels are never reused, so a released one collides too.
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

// Verify

/**
 * Why a row cannot be verified now, in the contract's order of precedence,
 * or null when it can. The atomic UPDATE in `verifyHostedName` carries the
 * same predicates; this names the one that refused it.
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

  // Spend an attempt first, atomically, with every precondition in the
  // WHERE: two concurrent verifies cannot both take the fifth attempt, and an
  // expired or settled row costs no fetch.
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
    // Null only if the row changed between the two statements (a concurrent
    // verify settled it), which is `not_pending` by then.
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
 * The proven half of verification: supersede, write, mark live, mint.
 *
 * A name proven for an IPv4 **replaces** every other live name on it — the
 * old one points at a box its owner no longer controls, and whoever holds the
 * box now could get a certificate for it. Their records go first, then ours.
 * Any DNS failure returns `dns_failed` with this row still pending, so the
 * next verify retries (while it has attempts and time left).
 *
 * The partial unique index allows one live name per IPv4. If another one
 * went live between our read and our write, the write fails on it and the
 * round repeats, superseding that one too.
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
      // Settled while we fetched. Live means a concurrent verify of this same
      // row won, and its records are the ones we just rewrote — leave them.
      // Released means an operator took it down: its records must not outlive it.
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

/** Runs one DNS write; a `DnsError` becomes an audited `dns_failed`, anything else is a bug and throws. */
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

// Release

/** SHA-256 of nothing in particular: compared against when there is no stored hash, so every path does one comparison. */
const NO_SECRET = sha256Hex("hosted-names:no-secret");

/**
 * Whether `presented` is the secret behind `stored`, in constant time. An
 * unknown label (no row), a name never verified (no hash) and a wrong secret
 * all take the same path and give the same `false`.
 */
export function releaseSecretMatches(stored: string | null | undefined, presented: string | null): boolean {
  const match = safeEqual(sha256Hex(presented ?? ""), stored ?? NO_SECRET);
  return match && Boolean(stored) && Boolean(presented);
}

/**
 * `DELETE /api/cli/hosted-names/<label>` — the owner gives the name back.
 *
 * An unknown label and a wrong secret are one answer, `unauthorized`: telling
 * them apart would make this an oracle for which names exist. The audit row
 * says which it was. Releasing an already-released name with its secret is
 * success, so a client that lost the first answer can retry. A DNS failure
 * leaves the name live, so the retry has something to do.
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

// Renew

/**
 * `POST /api/cli/hosted-names/<label>/renew`: the box keeps its name for
 * another `LEASE_MS` (contract §5). The release secret is the credential, as
 * for DELETE, and an unknown label and a wrong secret are the same
 * `unauthorized`.
 *
 * A lease that has already run out is never revived, even before the sweep
 * has released it: `expired` is final. That is what makes renewal and expiry
 * race-free: the UPDATE here requires `lease_expires_at > now` and the
 * sweep's requires `<= now`, so no instant satisfies both, and a sweep that
 * has removed the records can never find the row renewed behind it.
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

// Release by an operator, or by the lease running out

/**
 * Takedown: an operator releases a name, live or pending, by label — the
 * abuse lever (contract §5). Run with database access (`foxden-db`), never
 * reachable over HTTP. The records go first; a DNS failure leaves the row as
 * it was so the takedown can be retried.
 */
export async function releaseHostedName(
  db: Db,
  ports: { dns: HostedDns; now?: () => Date },
  input: {
    label: string;
    actorIdentityId?: string | null;
    note?: string;
    /**
     * `expired` is the sweep's: it releases only a live name whose lease has
     * run out, and leaves anything else (renewed, pending, released) alone.
     */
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
    // Pending too: a verify that wrote its records and then failed to commit
    // leaves records behind a pending row.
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

/** Names one sweep releases at most: each is a DNS call, and the next sweep takes the rest. */
export const EXPIRE_BATCH = 25;

/**
 * The sweep: every live name whose lease has run out goes, records first,
 * through `releaseHostedName`, the same path as a takedown, so a DNS failure
 * leaves the row live and the next sweep retries it. Run from the hosted-names
 * loop (`sweep.ts`); safe to run in more than one process at once, since a
 * second removal of a removed record is a no-op and the release is
 * conditional.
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
