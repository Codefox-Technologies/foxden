import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { asc, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db/client";
import { jobOutbox, sealCertificates } from "@/lib/db/schema";
import { enqueueJob, leaseJobs } from "@/lib/jobs/service";
import { ensureSealCertificate, sealKeyDecrypts } from "@/lib/seal/certs";
import { GET } from "./route";

// What aiReady() answers is the shared gateway-status probe's business (connected,
// and Admin holding a key for Corsac's model). This file only owns what the
// endpoint does with the answer, so the answer is set here directly.
const gateway = vi.hoisted(() => ({ configured: false }));
vi.mock("@/lib/ai/client", () => ({ aiReady: async () => gateway.configured }));
// The probe itself is lib/storage/index.test.ts's; here only what the endpoint says with its answer.
const store = vi.hoisted(() => ({ library: null as "reachable" | "unreachable" | null }));
vi.mock("@/lib/storage", () => ({
  filesReachable: async () => store.library !== "unreachable",
  libraryState: async () => store.library,
}));

async function healthzJobs(): Promise<number> {
  const res = await GET();
  const body = (await res.json()) as { jobs: number };
  return body.jobs;
}

describe("healthz jobs metric", () => {
  // Absolute counts below need an empty outbox; files run sequentially and
  // every suite that uses job_outbox seeds its own rows, so this is safe.
  beforeAll(async () => {
    await db.delete(jobOutbox);
  });

  afterAll(async () => {
    await db.delete(jobOutbox);
  });

  it("counts only due backlog: future-scheduled excluded, due and running included", async () => {
    // Scheduled-future sweep (the directlink.reap shape) — not backlog.
    await enqueueJob(db, "directlink.reap", {}, { runAt: new Date(Date.now() + 60 * 60_000) });
    expect(await healthzJobs()).toBe(0);

    // A due pending job IS backlog.
    await enqueueJob(db, "email.send", { to: "healthz@test.local" });
    expect(await healthzJobs()).toBe(1);

    // Leased (running) it stays backlog until completed.
    const leased = await leaseJobs(db, "healthz-test", 10);
    expect(leased).toHaveLength(1); // the future job must not lease either
    expect(await healthzJobs()).toBe(1);
  });
});

describe("healthz jobsDead vs jobsFailed", () => {
  beforeAll(async () => {
    await db.delete(jobOutbox);
  });
  afterAll(async () => {
    await db.delete(jobOutbox);
  });

  async function counts(): Promise<{ jobsDead: number; jobsFailed: number }> {
    const { jobsDead, jobsFailed } = (await (await GET()).json()) as {
      jobsDead: number;
      jobsFailed: number;
    };
    return { jobsDead, jobsFailed };
  }

  it("does not count a mid-backoff `failed` job as dead", async () => {
    // This is the whole point of the split. failJob writes `failed` whenever
    // attempts < max_attempts, so one seal.timestamp working through its
    // 11-attempt / ~24-34h window sits here the entire time with nothing
    // wrong. Counting it as dead made "alert on jobsDead > 0" unusable.
    const id = await enqueueJob(db, "seal.timestamp", { documentId: "doc_x" });
    await db.update(jobOutbox).set({ status: "failed", attempts: 3 }).where(eq(jobOutbox.id, id!));
    expect(await counts()).toEqual({ jobsDead: 0, jobsFailed: 1 });
  });

  it("counts a terminal `dead` job as dead", async () => {
    const id = await enqueueJob(db, "seal.timestamp", { documentId: "doc_y" });
    await db.update(jobOutbox).set({ status: "dead", attempts: 11 }).where(eq(jobOutbox.id, id!));
    expect(await counts()).toEqual({ jobsDead: 1, jobsFailed: 1 });
  });
});

describe("healthz secretOk", () => {
  // A box built with a DIFFERENT master secret, in the exact format
  // lib/crypto/secretbox.ts writes. Rewriting APP_SECRET at runtime cannot
  // reproduce this: both env() and the scrypt key are memoized at module
  // scope, so a changed variable is invisible until the process restarts —
  // which is itself the reason a wrong secret survives to the next seal.
  function boxUnderAnotherSecret(plaintext: string): string {
    const key = scryptSync("a-completely-different-master-secret", "corsac-secretbox", 32);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return `v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${ct.toString("base64")}`;
  }

  async function health(): Promise<{ ok: boolean; sealCert: boolean; secretOk: boolean }> {
    const res = await GET();
    return (await res.json()) as { ok: boolean; sealCert: boolean; secretOk: boolean };
  }

  it("is true when APP_SECRET opens the active seal key", async () => {
    await ensureSealCertificate(db); // first boot generates it; later calls read it
    expect(await sealKeyDecrypts(db)).toBe(true);
    expect((await health()).secretOk).toBe(true);
  });

  it("names a foreign secret as the cause, where sealCert only says something broke", async () => {
    const before = await activeEncryptedKey();
    await db
      .update(sealCertificates)
      .set({ encryptedKeyPem: boxUnderAnotherSecret("-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----") })
      .where(isNull(sealCertificates.activeTo));
    try {
      const body = await health();
      expect(body.secretOk).toBe(false);
      // sealCert goes false too — ensureSealCertificate decrypts the row it
      // returns, so it throws on a foreign box. That is exactly the problem
      // secretOk solves: sealCert:false is also what missing migrations, an
      // unreachable table and a failed keygen look like, and those have
      // nothing in common with a wrong master secret but the symptom.
      expect(body.sealCert).toBe(false);
    } finally {
      await db
        .update(sealCertificates)
        .set({ encryptedKeyPem: before })
        .where(isNull(sealCertificates.activeTo));
    }
  });

  async function activeEncryptedKey(): Promise<string> {
    const [row] = await db
      .select({ k: sealCertificates.encryptedKeyPem })
      .from(sealCertificates)
      .where(isNull(sealCertificates.activeTo))
      .orderBy(asc(sealCertificates.activeFrom))
      .limit(1);
    return row!.k;
  }
});

describe("healthz ai", () => {
  async function body(): Promise<{ ok: boolean; ai: unknown }> {
    const res = await GET();
    return (await res.json()) as { ok: boolean; ai: unknown };
  }

  afterAll(() => {
    gateway.configured = false;
  });

  it("reports whether the gateway would serve Corsac, and nothing else about it", async () => {
    gateway.configured = true;
    expect((await body()).ai).toEqual({ configured: true });
    gateway.configured = false;
    expect((await body()).ai).toEqual({ configured: false });
  });

  it("does not let an unconfigured gateway fail readiness", async () => {
    // Self-hosted is the ordinary case: no origin, no secret, no AI. A curl -f
    // wait loop must not block on it.
    await ensureSealCertificate(db);
    gateway.configured = false;
    expect((await body()).ok).toBe(true);
  });
});

describe("healthz build stamp", () => {
  it("reports the suite's build, release and builtAt beside version (read per request)", async () => {
    const keys = ["GIT_SHA", "BUILD_NUMBER", "BUILD_TIME", "APP_VERSION"] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      process.env.GIT_SHA = "abc123";
      process.env.BUILD_NUMBER = "42";
      process.env.BUILD_TIME = "2026-11-05T10:00:00Z";
      process.env.APP_VERSION = "0.1.0";
      const body = (await (await GET()).json()) as Record<string, unknown>;
      expect(body).toMatchObject({ version: "abc123", build: 42, release: "0.1.0.42", builtAt: "2026-11-05T10:00:00Z" });
    } finally {
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});

describe("healthz library", () => {
  afterAll(() => {
    store.library = null;
  });

  it("names Library and whether it answers, and stays up while it does not", async () => {
    await ensureSealCertificate(db);
    const read = async () => (await (await GET()).json()) as { ok: boolean; library: string; filesReachable: boolean };
    expect((await read()).library).toBe("not linked");
    store.library = "reachable";
    expect((await read()).library).toBe("reachable");
    store.library = "unreachable";
    const down = await read();
    // Liveness: the updater and every deploy gate on `ok`, so a Library that is down never fails it.
    expect(down).toMatchObject({ ok: true, library: "unreachable", filesReachable: false });
  });
});
