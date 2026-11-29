import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import type { ChallengeFetch } from "@/modules/hosted-names/challenge";
import type { HostedDns } from "@/modules/hosted-names/dns";
import type { HostedNamesPorts } from "@/modules/hosted-names/service";

/**
 * Hosted names against real Postgres, with the two outside worlds faked: the
 * DNS provider (a map of label → IPv4) and the claimant's box (a map of URL →
 * body). What only a database can show lives here — the atomic attempt spend,
 * supersession under the one-live-name-per-IPv4 index, the weekly cap's count,
 * labels never reused — each named for what it stops.
 *
 * Every row this suite writes carries `created_ip = MARKER`, and is removed
 * before and after the run.
 *
 * Requires migrations already applied to TEST_DATABASE_URL.
 */

const MARKER = "itest-hosted-names";
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** A public address nothing else in this run uses (5.0.0.0/8 is ordinary RIPE space). */
function freshIp(): string {
  const octet = () => 1 + Math.floor(Math.random() * 253);
  return `5.${octet()}.${octet()}.${octet()}`;
}

/** A server name no earlier run used: digits only, so no reserved word can appear in it. */
function freshName(): string {
  return `itest-${Math.floor(Math.random() * 1e9)}`;
}

function fakeDns() {
  const records = new Map<string, string>();
  const calls: string[] = [];
  let failNext: "upsert" | "remove" | null = null;
  let DnsErrorClass: (new (message: string, status?: number | null) => Error) | null = null;
  const dns: HostedDns = {
    async upsert(label, ipv4) {
      calls.push(`upsert ${label} ${ipv4}`);
      if (failNext === "upsert") {
        failNext = null;
        throw new DnsErrorClass!("GoDaddy answered 500 to PUT", 500);
      }
      records.set(label, ipv4);
    },
    async remove(label) {
      calls.push(`remove ${label}`);
      if (failNext === "remove") {
        failNext = null;
        throw new DnsErrorClass!("GoDaddy answered 500 to DELETE", 500);
      }
      records.delete(label);
    },
  };
  return {
    dns,
    records,
    calls,
    failNext(op: "upsert" | "remove") {
      failNext = op;
    },
    bind(errorClass: typeof DnsErrorClass) {
      DnsErrorClass = errorClass;
    },
  };
}

/** The claimant's box: serves exactly the challenges it was told to, 404 for anything else. */
function fakeBox() {
  const served = new Map<string, string>();
  const state = { fetches: 0 };
  const fetch: ChallengeFetch = async (url) => {
    state.fetches += 1;
    const body = served.get(url);
    return body === undefined ? new Response("not here", { status: 404 }) : new Response(`${body}\n`);
  };
  return {
    fetch,
    state,
    serve(ipv4: string, challenge: { path: string; body: string }) {
      served.set(`http://${ipv4}${challenge.path}`, challenge.body);
    },
  };
}

describe("hosted names against Postgres", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let orm: typeof import("drizzle-orm");
  let service: typeof import("@/modules/hosted-names/service");
  let DnsError: typeof import("@/modules/hosted-names/dns").DnsError;

  async function cleanup() {
    await sql`
      DELETE FROM audit_log
      WHERE entity_type = 'hosted_name'
        AND entity_id IN (SELECT id FROM hosted_names WHERE created_ip = ${MARKER})`;
    await sql`DELETE FROM hosted_names WHERE created_ip = ${MARKER}`;
  }

  function world(over: Partial<HostedNamesPorts> = {}) {
    const dns = fakeDns();
    dns.bind(DnsError);
    const box = fakeBox();
    const ports: HostedNamesPorts = {
      dns: dns.dns,
      fetch: box.fetch,
      domain: "hosted.codefox.ai",
      weeklyCap: 1_000_000,
      liveCap: 1_000_000,
      ...over,
    };
    return { dns, box, ports };
  }

  async function row(id: string) {
    const [found] = await db.select().from(schema.hostedNames).where(orm.eq(schema.hostedNames.id, id));
    return found!;
  }

  /** Claim and verify one name for `ipv4`, serving its challenge first. */
  async function liveName(w: ReturnType<typeof world>, ipv4: string, name = freshName()) {
    const claimed = await service.claimHostedName(db, w.ports, { name, ipv4, callerIp: MARKER });
    if (!claimed.ok) throw new Error(`claim refused: ${claimed.error}`);
    w.box.serve(ipv4, claimed.challenge);
    const verified = await service.verifyHostedName(db, w.ports, { id: claimed.id, callerIp: MARKER });
    if (!verified.ok) throw new Error(`verify refused: ${verified.error}`);
    return { claimed, verified };
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    orm = await import("drizzle-orm");
    service = await import("@/modules/hosted-names/service");
    ({ DnsError } = await import("@/modules/hosted-names/dns"));
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await sql.end();
  });

  it("claims, verifies, writes both records, and keeps only hashes of the body and the secret", async () => {
    const w = world();
    const ipv4 = freshIp();
    const name = freshName();
    const { claimed, verified } = await liveName(w, ipv4, name);

    expect(claimed.label).toMatch(new RegExp(`^${name}-[a-z]{4}$`));
    expect(claimed.fqdn).toBe(`${claimed.label}.hosted.codefox.ai`);
    expect(claimed.challenge.path).toMatch(/^\/\.well-known\/foxden-hosted\/[A-Za-z0-9_-]{43}$/);
    expect(verified).toMatchObject({ ok: true, label: claimed.label, fqdn: claimed.fqdn, ipv4 });
    if (!verified.ok) throw new Error("unreachable");
    expect(verified.releaseSecret).toMatch(/^[A-Za-z0-9_-]{43}$/);

    expect(w.dns.records.get(claimed.label)).toBe(ipv4);
    const stored = await row(claimed.id);
    expect(stored).toMatchObject({ status: "live", verifyAttempts: 1, ipv4, createdIp: MARKER });
    expect(stored.verifiedAt).toBeInstanceOf(Date);
    expect(stored.releaseSecretSha256).toBe(sha256(verified.releaseSecret));
    expect(stored.challengeBodySha256).toBe(sha256(claimed.challenge.body));
    // Neither secret is anywhere in the row or the audit trail.
    const audits = await db.select().from(schema.auditLog).where(orm.eq(schema.auditLog.entityId, claimed.id));
    expect(audits.map((a) => a.action).sort()).toEqual(["hosted_name.claimed", "hosted_name.verified"]);
    const everything = JSON.stringify({ stored, audits });
    expect(everything).not.toContain(verified.releaseSecret);
    expect(everything).not.toContain(claimed.challenge.body);
  });

  it("never reuses a label: a colliding suffix is retried, also against a released name", async () => {
    const w = world();
    const name = freshName();
    // Zero bytes spell "aaaa", ones spell "bbbb".
    const ports = { ...w.ports, randomBytes: (size: number) => new Uint8Array(size).fill(0) };

    const first = await service.claimHostedName(db, ports, { name, ipv4: freshIp(), callerIp: MARKER });
    expect(first).toMatchObject({ ok: true, label: `${name}-aaaa` });

    // Same suffix again: the unique index refuses it and the service tries a
    // fresh one — here the same bytes, so it must give up rather than loop.
    await expect(service.claimHostedName(db, ports, { name, ipv4: freshIp(), callerIp: MARKER })).rejects.toThrow(/no free label/);

    // Released, the label is still taken.
    const takedown = await service.releaseHostedName(db, { dns: w.dns.dns }, { label: `${name}-aaaa` });
    expect(takedown).toEqual({ ok: true, alreadyReleased: false });
    let calls = 0;
    const second = await service.claimHostedName(
      db,
      { ...w.ports, randomBytes: (size) => new Uint8Array(size).fill(calls++ === 0 ? 0 : 1) },
      { name, ipv4: freshIp(), callerIp: MARKER },
    );
    expect(second).toMatchObject({ ok: true, label: `${name}-bbbb` });
  });

  it("supersedes the first claimer of an IP when a second one proves control of it (attack: a recycled IP keeping the old owner's name)", async () => {
    const w = world();
    const ipv4 = freshIp();
    const first = await liveName(w, ipv4);
    const second = await liveName(w, ipv4);

    const old = await row(first.claimed.id);
    expect(old).toMatchObject({ status: "released", releasedReason: "superseded" });
    expect(old.releasedAt).toBeInstanceOf(Date);
    expect(w.dns.records.has(first.claimed.label)).toBe(false);
    expect(w.dns.records.get(second.claimed.label)).toBe(ipv4);
    expect(w.dns.calls).toContain(`remove ${first.claimed.label}`);
    // The old records went before the new ones were written.
    expect(w.dns.calls.indexOf(`remove ${first.claimed.label}`)).toBeLessThan(
      w.dns.calls.lastIndexOf(`upsert ${second.claimed.label} ${ipv4}`),
    );

    const live = await db
      .select({ id: schema.hostedNames.id })
      .from(schema.hostedNames)
      .where(orm.and(orm.eq(schema.hostedNames.ipv4, ipv4), orm.eq(schema.hostedNames.status, "live")));
    expect(live).toEqual([{ id: second.claimed.id }]);

    const audits = await db.select().from(schema.auditLog).where(orm.eq(schema.auditLog.entityId, first.claimed.id));
    expect(audits.map((a) => a.action)).toContain("hosted_name.superseded");

    // The first owner can still "release" with their secret: it is gone already, which is success.
    if (!first.verified.ok) throw new Error("unreachable");
    expect(
      await service.releaseHostedNameWithSecret(db, w.ports, {
        label: first.claimed.label,
        secret: first.verified.releaseSecret,
        callerIp: MARKER,
      }),
    ).toEqual({ ok: true, alreadyReleased: true });
    // And it never touched the new owner's records.
    expect(w.dns.records.get(second.claimed.label)).toBe(ipv4);
  });

  it("supersedes a name that went live on the same IP mid-verify, instead of leaving two (attack: racing two claims for one address)", async () => {
    const ipv4 = freshIp();
    const plain = world();
    const a = await service.claimHostedName(db, plain.ports, { name: freshName(), ipv4, callerIp: MARKER });
    const b = await service.claimHostedName(db, plain.ports, { name: freshName(), ipv4, callerIp: MARKER });
    if (!a.ok || !b.ok) throw new Error("claim refused");
    plain.box.serve(ipv4, a.challenge);
    plain.box.serve(ipv4, b.challenge);

    // While A writes its records, B completes a whole verification — after
    // A's supersede read, before A's mark-live write.
    let raced = false;
    const racing: HostedDns = {
      async upsert(label, ip) {
        if (!raced && label === a.label) {
          raced = true;
          const verifiedB = await service.verifyHostedName(db, plain.ports, { id: b.id, callerIp: MARKER });
          expect(verifiedB).toMatchObject({ ok: true });
        }
        await plain.dns.dns.upsert(label, ip);
      },
      remove: (label) => plain.dns.dns.remove(label),
    };

    const verifiedA = await service.verifyHostedName(db, { ...plain.ports, dns: racing }, { id: a.id, callerIp: MARKER });
    expect(verifiedA).toMatchObject({ ok: true, label: a.label });
    expect((await row(a.id)).status).toBe("live");
    expect(await row(b.id)).toMatchObject({ status: "released", releasedReason: "superseded" });
    expect(plain.dns.records.has(b.label)).toBe(false);
    expect(plain.dns.records.get(a.label)).toBe(ipv4);
  });

  it("caps verification at five attempts, and the sixth costs no fetch (attack: the verifier as a request cannon)", async () => {
    const w = world();
    const ipv4 = freshIp();
    const claimed = await service.claimHostedName(db, w.ports, { name: freshName(), ipv4, callerIp: MARKER });
    if (!claimed.ok) throw new Error("claim refused");

    for (let i = 0; i < 5; i++) {
      const result = await service.verifyHostedName(db, w.ports, { id: claimed.id, callerIp: MARKER });
      expect(result).toMatchObject({ ok: false, error: "challenge_failed", outcome: { kind: "status", status: 404 } });
    }
    expect(w.box.state.fetches).toBe(5);

    expect(await service.verifyHostedName(db, w.ports, { id: claimed.id, callerIp: MARKER })).toEqual({
      ok: false,
      error: "rate_limited",
    });
    expect(w.box.state.fetches).toBe(5);

    // Serving the right body now does not help: the name is spent.
    w.box.serve(ipv4, claimed.challenge);
    expect(await service.verifyHostedName(db, w.ports, { id: claimed.id, callerIp: MARKER })).toEqual({
      ok: false,
      error: "rate_limited",
    });
    expect((await row(claimed.id)).status).toBe("pending");
  });

  it("refuses an expired challenge without fetching it (attack: proving control long after the claim)", async () => {
    const claimedAt = new Date();
    const w = world({ now: () => claimedAt });
    const ipv4 = freshIp();
    const claimed = await service.claimHostedName(db, w.ports, { name: freshName(), ipv4, callerIp: MARKER });
    if (!claimed.ok) throw new Error("claim refused");
    expect(claimed.expiresAt.getTime() - claimedAt.getTime()).toBe(10 * 60_000);
    w.box.serve(ipv4, claimed.challenge);

    const later = { ...w.ports, now: () => new Date(claimedAt.getTime() + 10 * 60_000) };
    expect(await service.verifyHostedName(db, later, { id: claimed.id, callerIp: MARKER })).toEqual({ ok: false, error: "expired" });
    expect(w.box.state.fetches).toBe(0);
    expect(w.dns.calls).toEqual([]);
  });

  it("refuses new claims once the week's cap of verified names is reached (attack: exhausting codefox.ai's certificate allowance)", async () => {
    const [{ n }] = (await sql`
      SELECT count(*)::int AS n FROM hosted_names WHERE verified_at > now() - interval '7 days'`) as unknown as [{ n: number }];
    const w = world({ weeklyCap: n + 1 });

    await liveName(w, freshIp());
    expect(await service.claimHostedName(db, w.ports, { name: freshName(), ipv4: freshIp(), callerIp: MARKER })).toEqual({
      ok: false,
      error: "capacity",
    });
    // A cap of zero pauses new names outright.
    expect(
      await service.claimHostedName(db, { ...w.ports, weeklyCap: 0 }, { name: freshName(), ipv4: freshIp(), callerIp: MARKER }),
    ).toEqual({ ok: false, error: "capacity" });
  });

  it("caps the names held at once — live, or pending and unexpired — so the zone cannot fill (attack: claiming names until GoDaddy's record limit blocks codefox.ai's own records)", async () => {
    const w = world();
    const { and, count, eq, gt, or } = orm;
    const t = schema.hostedNames;
    const [held] = await db
      .select({ n: count() })
      .from(t)
      .where(or(eq(t.status, "live"), and(eq(t.status, "pending"), gt(t.expiresAt, new Date()))));
    const n = held?.n ?? 0;
    expect((await service.claimHostedName(db, { ...w.ports, liveCap: n + 1 }, { name: freshName(), ipv4: freshIp(), callerIp: MARKER })).ok).toBe(true);
    // That claim now holds the last place.
    expect(
      await service.claimHostedName(db, { ...w.ports, liveCap: n + 1 }, { name: freshName(), ipv4: freshIp(), callerIp: MARKER }),
    ).toEqual({ ok: false, error: "capacity" });
  });

  it("leaves the name pending when DNS fails, and verifying again completes it", async () => {
    const w = world();
    const ipv4 = freshIp();
    const claimed = await service.claimHostedName(db, w.ports, { name: freshName(), ipv4, callerIp: MARKER });
    if (!claimed.ok) throw new Error("claim refused");
    w.box.serve(ipv4, claimed.challenge);

    w.dns.failNext("upsert");
    expect(await service.verifyHostedName(db, w.ports, { id: claimed.id, callerIp: MARKER })).toEqual({
      ok: false,
      error: "dns_failed",
    });
    expect((await row(claimed.id)).status).toBe("pending");

    const retried = await service.verifyHostedName(db, w.ports, { id: claimed.id, callerIp: MARKER });
    expect(retried).toMatchObject({ ok: true, label: claimed.label });
    expect((await row(claimed.id)).status).toBe("live");
  });

  it("keeps the old name live and the new one pending when superseding fails at the DNS provider", async () => {
    const w = world();
    const ipv4 = freshIp();
    const first = await liveName(w, ipv4);
    const claimed = await service.claimHostedName(db, w.ports, { name: freshName(), ipv4, callerIp: MARKER });
    if (!claimed.ok) throw new Error("claim refused");
    w.box.serve(ipv4, claimed.challenge);

    w.dns.failNext("remove");
    expect(await service.verifyHostedName(db, w.ports, { id: claimed.id, callerIp: MARKER })).toEqual({
      ok: false,
      error: "dns_failed",
    });
    expect((await row(first.claimed.id)).status).toBe("live");
    expect((await row(claimed.id)).status).toBe("pending");
  });

  it("answers not_found and not_pending in the contract's terms", async () => {
    const w = world();
    expect(await service.verifyHostedName(db, w.ports, { id: "hn_doesnotexist", callerIp: MARKER })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(await service.verifyHostedName(db, w.ports, { id: "../../etc", callerIp: MARKER })).toEqual({
      ok: false,
      error: "not_found",
    });
    const { claimed } = await liveName(w, freshIp());
    expect(await service.verifyHostedName(db, w.ports, { id: claimed.id, callerIp: MARKER })).toEqual({
      ok: false,
      error: "not_pending",
    });
  });

  it("releases only with the right secret; an unknown label and a wrong secret are indistinguishable (attack: label enumeration)", async () => {
    const w = world();
    const ipv4 = freshIp();
    const { claimed, verified } = await liveName(w, ipv4);
    if (!verified.ok) throw new Error("unreachable");

    const wrong = await service.releaseHostedNameWithSecret(db, w.ports, { label: claimed.label, secret: "wrong", callerIp: MARKER });
    const unknown = await service.releaseHostedNameWithSecret(db, w.ports, {
      label: "nobody-here-abcd",
      secret: verified.releaseSecret,
      callerIp: MARKER,
    });
    const none = await service.releaseHostedNameWithSecret(db, w.ports, { label: claimed.label, secret: null, callerIp: MARKER });
    expect(wrong).toEqual({ ok: false, error: "unauthorized" });
    expect(unknown).toEqual(wrong);
    expect(none).toEqual(wrong);
    expect((await row(claimed.id)).status).toBe("live");

    // A DNS failure leaves it live, so the retry has something to do.
    w.dns.failNext("remove");
    expect(
      await service.releaseHostedNameWithSecret(db, w.ports, { label: claimed.label, secret: verified.releaseSecret, callerIp: MARKER }),
    ).toEqual({ ok: false, error: "dns_failed" });
    expect((await row(claimed.id)).status).toBe("live");

    expect(
      await service.releaseHostedNameWithSecret(db, w.ports, { label: claimed.label, secret: verified.releaseSecret, callerIp: MARKER }),
    ).toEqual({ ok: true, alreadyReleased: false });
    expect(await row(claimed.id)).toMatchObject({ status: "released", releasedReason: "owner" });
    expect(w.dns.records.has(claimed.label)).toBe(false);

    // Again: success, so a client that lost the first answer can retry.
    expect(
      await service.releaseHostedNameWithSecret(db, w.ports, { label: claimed.label, secret: verified.releaseSecret, callerIp: MARKER }),
    ).toEqual({ ok: true, alreadyReleased: true });
    // But still not with a wrong secret.
    expect(
      await service.releaseHostedNameWithSecret(db, w.ports, { label: claimed.label, secret: "wrong", callerIp: MARKER }),
    ).toEqual({ ok: false, error: "unauthorized" });
  });

  it("refuses to release a pending name by any secret — it has none yet", async () => {
    const w = world();
    const claimed = await service.claimHostedName(db, w.ports, { name: freshName(), ipv4: freshIp(), callerIp: MARKER });
    if (!claimed.ok) throw new Error("claim refused");
    expect(
      await service.releaseHostedNameWithSecret(db, w.ports, { label: claimed.label, secret: claimed.challenge.body, callerIp: MARKER }),
    ).toEqual({ ok: false, error: "unauthorized" });
  });

  it("takes a live name down for an operator, removing its records", async () => {
    const w = world();
    const { claimed } = await liveName(w, freshIp());
    expect(await service.releaseHostedName(db, { dns: w.dns.dns }, { label: claimed.label, note: "abuse report" })).toEqual({
      ok: true,
      alreadyReleased: false,
    });
    expect(await row(claimed.id)).toMatchObject({ status: "released", releasedReason: "takedown" });
    expect(w.dns.records.has(claimed.label)).toBe(false);
    expect(await service.releaseHostedName(db, { dns: w.dns.dns }, { label: claimed.label })).toEqual({
      ok: true,
      alreadyReleased: true,
    });
    expect(await service.releaseHostedName(db, { dns: w.dns.dns }, { label: "nobody-here-abcd" })).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("leases a name for seven days at verification, and a renewal with the secret pushes the lease on", async () => {
    const t0 = new Date();
    const w = world({ now: () => t0 });
    const { claimed, verified } = await liveName(w, freshIp());
    if (!verified.ok) throw new Error("unreachable");
    expect((await row(claimed.id)).leaseExpiresAt?.getTime()).toBe(t0.getTime() + service.LEASE_MS);

    const later = new Date(t0.getTime() + 6 * 60 * 60_000);
    const renewed = await service.renewHostedName(db, { now: () => later }, { label: claimed.label, secret: verified.releaseSecret, callerIp: MARKER });
    expect(renewed).toEqual({ ok: true, leaseExpiresAt: new Date(later.getTime() + service.LEASE_MS) });
    const stored = await row(claimed.id);
    expect(stored.leaseExpiresAt?.getTime()).toBe(later.getTime() + service.LEASE_MS);
    expect(stored.renewedAt?.getTime()).toBe(later.getTime());
  });

  it("renews only with the right secret; an unknown label and a wrong secret are indistinguishable (attack: keeping someone else's name alive)", async () => {
    const w = world();
    const { claimed, verified } = await liveName(w, freshIp());
    if (!verified.ok) throw new Error("unreachable");
    const before = (await row(claimed.id)).leaseExpiresAt;
    const wrong = await service.renewHostedName(db, {}, { label: claimed.label, secret: "wrong", callerIp: MARKER });
    const unknown = await service.renewHostedName(db, {}, { label: "nobody-here-abcd", secret: verified.releaseSecret, callerIp: MARKER });
    const none = await service.renewHostedName(db, {}, { label: claimed.label, secret: null, callerIp: MARKER });
    expect(wrong).toEqual({ ok: false, error: "unauthorized" });
    expect(unknown).toEqual(wrong);
    expect(none).toEqual(wrong);
    expect((await row(claimed.id)).leaseExpiresAt).toEqual(before);
  });

  it("releases a name whose box stopped renewing, records first, so a recycled IP's new owner cannot get a certificate for it (attack: a server deleted outside foxden)", async () => {
    const t0 = new Date();
    const w = world({ now: () => t0 });
    const ipv4 = freshIp();
    const { claimed, verified } = await liveName(w, ipv4);
    if (!verified.ok) throw new Error("unreachable");

    // The server is deleted in the cloud's console: nothing renews. Just before the lease ends, the sweep leaves it.
    const justBefore = new Date(t0.getTime() + service.LEASE_MS - 1);
    await service.expireHostedNames(db, { dns: w.dns.dns, now: () => justBefore }, 1_000);
    expect((await row(claimed.id)).status).toBe("live");
    expect(w.dns.records.get(claimed.label)).toBe(ipv4);

    // At the lease's end it goes: no A record left for the IP's next holder to answer HTTP-01 for.
    const lapsed = new Date(t0.getTime() + service.LEASE_MS);
    const swept = await service.expireHostedNames(db, { dns: w.dns.dns, now: () => lapsed }, 1_000);
    expect(swept.expired).toContain(claimed.label);
    expect(w.dns.records.has(claimed.label)).toBe(false);
    expect(await row(claimed.id)).toMatchObject({ status: "released", releasedReason: "expired" });
    const audits = await db.select().from(schema.auditLog).where(orm.eq(schema.auditLog.entityId, claimed.id));
    expect(audits.map((a) => a.action)).toContain("hosted_name.expired");
  });

  it("never revives a lease that ran out, even before the sweep came (attack: a late renewal racing the sweep that removed the records)", async () => {
    const t0 = new Date();
    const w = world({ now: () => t0 });
    const { claimed, verified } = await liveName(w, freshIp());
    if (!verified.ok) throw new Error("unreachable");
    const lapsed = new Date(t0.getTime() + service.LEASE_MS);

    expect(
      await service.renewHostedName(db, { now: () => lapsed }, { label: claimed.label, secret: verified.releaseSecret, callerIp: MARKER }),
    ).toEqual({ ok: false, error: "expired" });
    expect((await row(claimed.id)).leaseExpiresAt?.getTime()).toBe(lapsed.getTime());

    await service.expireHostedNames(db, { dns: w.dns.dns, now: () => lapsed }, 1_000);
    expect(
      await service.renewHostedName(db, { now: () => lapsed }, { label: claimed.label, secret: verified.releaseSecret, callerIp: MARKER }),
    ).toEqual({ ok: false, error: "released" });
  });

  it("keeps an expired name live when its records could not be removed, and the next sweep finishes it", async () => {
    const t0 = new Date();
    const w = world({ now: () => t0 });
    const { claimed } = await liveName(w, freshIp());
    const lapsed = new Date(t0.getTime() + service.LEASE_MS + 1);

    w.dns.failNext("remove");
    // Other suites' rows may be due too; this one's is the only remove that fails.
    const first = await service.expireHostedNames(db, { dns: w.dns.dns, now: () => lapsed }, 1_000);
    expect(first.failed).toContain(claimed.label);
    expect((await row(claimed.id)).status).toBe("live");
    expect(w.dns.records.has(claimed.label)).toBe(true);

    const second = await service.expireHostedNames(db, { dns: w.dns.dns, now: () => lapsed }, 1_000);
    expect(second.expired).toContain(claimed.label);
    expect(w.dns.records.has(claimed.label)).toBe(false);
  });

  it("never expires a renewed name through the takedown path", async () => {
    const t0 = new Date();
    const w = world({ now: () => t0 });
    const { claimed } = await liveName(w, freshIp());
    expect(
      await service.releaseHostedName(db, { dns: w.dns.dns, now: () => t0 }, { label: claimed.label, reason: "expired" }),
    ).toEqual({ ok: false, error: "not_found" });
    expect((await row(claimed.id)).status).toBe("live");
    expect(w.dns.records.has(claimed.label)).toBe(true);
  });

  it("makes a lease part of being live, as a database fact", async () => {
    const w = world();
    const { claimed } = await liveName(w, freshIp());
    let code = "";
    try {
      await db.update(schema.hostedNames).set({ leaseExpiresAt: null }).where(orm.eq(schema.hostedNames.id, claimed.id));
    } catch (error) {
      let current = error as { cause?: unknown; code?: string };
      while (current?.cause) current = current.cause as typeof current;
      code = current?.code ?? "";
    }
    expect(code).toBe("23514");
  });

  it("makes one live name per IPv4 a database fact, not a convention", async () => {
    const w = world();
    const ipv4 = freshIp();
    const { claimed } = await liveName(w, ipv4);
    const original = await row(claimed.id);
    let code = "";
    try {
      await db.insert(schema.hostedNames).values({
        ...original,
        id: `hn_itest${Math.floor(Math.random() * 1e9)}`,
        label: `${freshName()}-zzzz`,
        challengeToken: `t${Math.random()}`,
      });
    } catch (error) {
      let current = error as { cause?: unknown; code?: string };
      while (current?.cause) current = current.cause as typeof current;
      code = current?.code ?? "";
    }
    expect(code).toBe("23505");
  });
});
