import { afterAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, inArray, sql as dsql } from "drizzle-orm";
import { POST as requestCodeRoute } from "@/app/api/s/[slug]/request-code/route";
import { POST as verifyRoute } from "@/app/api/s/[slug]/verify/route";
import { withIdempotency } from "@/lib/api/idempotency";
import { acceptConsent, completeCeremony, insertField, loadCeremony } from "@/lib/ceremony/actions";
import { NotFoundError } from "@/lib/ceremony/errors";
import { db } from "@/lib/db/client";
import { apiIdempotency, documents, fields, jobOutbox, recipients, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";
import { dispatchJob } from "@/lib/jobs/handlers";
import { deriveStatus } from "@/lib/lifecycle";
import { RateLimitedError } from "@/lib/rate-limit";
import {
  enqueueReapSweep,
  reapAbandoned,
  registerDirectLinkHandlers,
  requestDirectLinkCode,
  verifyAndCreate,
} from "./service";

/**
 * Direct links (spec §8): OTP-gated create-at-open. The public slug page
 * captures name+email, proves mailbox control with a code, and only then
 * does a document exist — bots create nothing. The consumed-OTP bridge
 * means the ceremony never demands a second code.
 */

const meta = { ip: "203.0.113.77", userAgent: "vitest" };

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

// The in-memory rate limiter has no reset seam — every test uses its own
// IPs and its own slug so token buckets never bleed across tests. The run
// tag keeps slugs/emails unique across runs against the same scratch DB.
let ipN = 0;
const nextIp = () => `192.0.2.${++ipN}`;
let slugN = 0;
const runTag = Date.now().toString(36);
const em = (label: string) => `dl-${label}-${runTag}@x.com`;

const ownerIds: string[] = [];
async function makeOwner(): Promise<{ id: string; email: string }> {
  const id = newId("usr");
  const email = `dl-owner-${id}@x.com`;
  await db.insert(users).values({ id, email, name: "Olive Owner", passwordHash: "x" });
  ownerIds.push(id);
  return { id, email };
}

// The auth suite bootstraps against an EMPTY users table — leave it as found.
afterAll(async () => {
  for (const id of ownerIds) {
    await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, id));
    await db.delete(users).where(eq(users.id, id));
  }
});

/** Template with one signer role ("Signer") + one required text field + a live slug. */
async function makeDirectTemplate(
  opts: { testMode?: boolean; otpRequired?: boolean; ownerId?: string | null } = {},
) {
  const { id } = await createDocument(db, {
    ownerId: opts.ownerId ?? null,
    title: "Waiver",
    kind: "template",
    testMode: opts.testMode,
    pdf: { bytes: await pdfBytes(), filename: "waiver.pdf" },
  });
  if (opts.otpRequired)
    await db.update(documents).set({ otpRequired: true }).where(eq(documents.id, id));
  const signer = await addRecipient(db, id, {
    name: "Role Signer", email: "role@x.com", role: "signer", roleName: "Signer",
  });
  await addField(db, id, {
    recipientId: signer.id, type: "text", page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.05, required: true,
  });
  const slug = `t8-${runTag}-${++slugN}`;
  await db.update(documents).set({ directLinkSlug: slug }).where(eq(documents.id, id));
  return { templateId: id, slug };
}

async function otpMailsTo(email: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(
      dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'emailType' = 'otp_code' and ${jobOutbox.payload}->>'to' = ${email}`,
    );
}

function codeFrom(mails: Array<{ payload: Record<string, unknown> }>): string {
  const match = /\b(\d{6})\b/.exec(String(mails.at(-1)!.payload.text));
  if (!match) throw new Error("no 6-digit code in the OTP mail");
  return match[1];
}

async function docOf(templateId: string) {
  const [doc] = await db.select().from(documents).where(eq(documents.templateId, templateId));
  return doc;
}

let signerN = 0;
/** Full request-code → verify loop against a fresh template; returns the created doc. */
async function createViaLink(opts: Parameters<typeof makeDirectTemplate>[0] = {}) {
  const t = await makeDirectTemplate(opts);
  const email = em(`signer-${++signerN}`);
  await requestDirectLinkCode(db, t.slug, { name: "Maya Signer", email, ip: nextIp() });
  const code = codeFrom(await otpMailsTo(email));
  const res = await verifyAndCreate(db, t.slug, {
    name: "Maya Signer", email, code, ip: nextIp(), userAgent: "vitest",
  });
  if (!("signingUrl" in res)) throw new Error("verifyAndCreate rejected the real code");
  const token = res.signingUrl.split("/sign/")[1];
  const doc = await docOf(t.templateId);
  return { ...t, email, token, doc, signingUrl: res.signingUrl };
}

describe("POST /api/s/{slug}/request-code with mail off", () => {
  it("refuses plainly and queues no code", async () => {
    const { slug } = await makeDirectTemplate();
    const email = em("mailoff");
    const ask = () =>
      requestCodeRoute(
        new Request(`http://localhost/api/s/${slug}/request-code`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": nextIp() },
          body: JSON.stringify({ name: "Maya", email }),
        }),
        { params: Promise.resolve({ slug }) },
      );
    const refused = await ask();
    expect(refused.status).toBe(503);
    expect(((await refused.json()) as { detail: string }).detail).toMatch(/does not send email/);
    expect(await otpMailsTo(email)).toHaveLength(0);
  });
});

describe("requestDirectLinkCode", () => {
  it("issues a 6-digit code to the captured email on a live slug", async () => {
    const { slug } = await makeDirectTemplate();
    const email = em("request");
    await requestDirectLinkCode(db, slug, { name: "Maya", email, ip: nextIp() });
    const mails = await otpMailsTo(email);
    expect(mails).toHaveLength(1);
    expect(mails[0].payload.subject).toBe("Your Corsac Sign code");
    expect(String(mails[0].payload.text)).toMatch(/\b\d{6}\b/);
  });

  it("throws NotFound for an unknown slug", async () => {
    await expect(
      requestDirectLinkCode(db, "nope00000000", { name: "X", email: em("x"), ip: nextIp() }),
    ).rejects.toThrow(NotFoundError);
  });

  it("rate-limits: the 11th call from one IP inside the window is refused", async () => {
    const { slug } = await makeDirectTemplate();
    const ip = nextIp();
    for (let i = 0; i < 10; i++)
      await requestDirectLinkCode(db, slug, { name: "M", email: em(`ip${i}`), ip });
    await expect(
      requestDirectLinkCode(db, slug, { name: "M", email: em("ip10"), ip }),
    ).rejects.toThrow(RateLimitedError);
  });

  it("rate-limits: the 31st call for one slug inside the window is refused", async () => {
    const { slug } = await makeDirectTemplate();
    for (let i = 0; i < 30; i++)
      await requestDirectLinkCode(db, slug, { name: "M", email: em(`slug${i}`), ip: nextIp() });
    await expect(
      requestDirectLinkCode(db, slug, { name: "M", email: em("slug30"), ip: nextIp() }),
    ).rejects.toThrow(/this link/);
  });
});

describe("verifyAndCreate", () => {
  it("wrong code → {verified:false} and creates NOTHING (§8: bots create nothing)", async () => {
    const { slug, templateId } = await makeDirectTemplate();
    const email = em("bot");
    await requestDirectLinkCode(db, slug, { name: "Bot", email, ip: nextIp() });
    const real = codeFrom(await otpMailsTo(email));
    const wrong = real === "000000" ? "111111" : "000000";
    const res = await verifyAndCreate(db, slug, {
      name: "Bot", email, code: wrong, ip: nextIp(), userAgent: "vitest",
    });
    expect(res).toEqual({ verified: false });
    expect(await db.select().from(documents).where(eq(documents.templateId, templateId)))
      .toHaveLength(0);
  });

  it("right code → pending direct_link doc, created+otp_verified chain, bridged ceremony, owner notice", async () => {
    const owner = await makeOwner();
    const { slug, templateId } = await makeDirectTemplate({ ownerId: owner.id });
    const email = em("maya");
    await requestDirectLinkCode(db, slug, { name: "Maya Signer", email, ip: nextIp() });
    const code = codeFrom(await otpMailsTo(email));
    const res = await verifyAndCreate(db, slug, {
      name: "Maya Signer", email, code, ip: nextIp(), userAgent: "vitest",
    });
    expect("signingUrl" in res).toBe(true);
    if (!("signingUrl" in res)) return;
    expect(res.signingUrl).toMatch(/^http:\/\/localhost:3000\/sign\/sgn_/);
    const token = res.signingUrl.split("/sign/")[1];

    const doc = await docOf(templateId);
    expect(doc.kind).toBe("document");
    expect(doc.distribution).toBe("direct_link");
    expect(doc.ownerId).toBe(owner.id);
    expect(doc.sentAt).not.toBeNull();
    expect(deriveStatus(doc)).toBe("pending");

    const recs = await db.select().from(recipients).where(eq(recipients.documentId, doc.id));
    expect(recs).toHaveLength(1);
    const signer = recs[0];
    expect(signer.name).toBe("Maya Signer");
    expect(signer.email).toBe(email);
    expect(signer.role).toBe("signer");
    expect(signer.authMethod).toBe("email_link_otp");
    expect(signer.sentAt).not.toBeNull();
    expect(signer.signingToken).toBe(token);

    // §7: the chain opens created + otp_verified EXACTLY — no `sent` event,
    // and the otp_verified subject is the SIGNING token (certificate mapping).
    const events = await listEvents(db, doc.id);
    expect(events.map((e) => e.type)).toEqual(["created", "otp_verified"]);
    expect(events[1].payload).toEqual({ subject: token });

    // Owner notice enqueued in the same transaction.
    const notices = (
      await db
        .select()
        .from(jobOutbox)
        .where(
          dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'emailType' = 'direct_link_opened'`,
        )
    ).filter((j) => j.payload.to === owner.email);
    expect(notices).toHaveLength(1);
    expect(String(notices[0].payload.subject)).toContain("Maya Signer");
    expect(String(notices[0].payload.subject)).toContain("Waiver");

    // The bridge: the REAL loadCeremony sees an active, OTP-verified ceremony
    // (no second code demanded) with consent still ahead.
    const state = await loadCeremony(db, token);
    expect(state.kind).toBe("active");
    if (state.kind !== "active") return;
    expect(state.otpRequired).toBe(true);
    expect(state.otpVerified).toBe(true);
    expect(state.consented).toBe(false);
  });

  it("inherits testMode (and otpRequired) from the template", async () => {
    const { doc } = await createViaLink({ testMode: true, otpRequired: true });
    expect(doc.testMode).toBe(true);
    expect(doc.otpRequired).toBe(true);
  });

  it("POST /api/s/{slug}/verify is per-IP limited (10 / 10 min), and the 429 lands before any DB work", async () => {
    const { slug, templateId } = await makeDirectTemplate();
    const ip = nextIp();
    const email = em("verify-limit");
    const call = (target: string) =>
      verifyRoute(
        new Request(`http://test.local/api/s/${target}/verify`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": ip },
          body: JSON.stringify({ name: "Maya Signer", email, code: "000000" }),
        }),
        { params: Promise.resolve({ slug: target }) },
      );

    for (let i = 0; i < 10; i++) {
      const res = await call(slug);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ verified: false }); // wrong code: nothing created
    }
    const limited = await call(slug);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("content-type")).toBe("application/problem+json");
    expect((await limited.json()).title).toBe("Too many requests");

    // The budget is spent before the slug is ever looked up: an unknown slug
    // 429s here instead of the 404 it would otherwise get.
    expect((await call(`no-such-slug-${runTag}`)).status).toBe(429);

    // The burst created nothing.
    expect(await docOf(templateId)).toBeUndefined();
  });

  it("full loop: the created ceremony completes via the real actions and seals", async () => {
    const { doc, token } = await createViaLink();
    await acceptConsent(db, token, meta); // requireOtpSatisfied passes via the bridge
    const state = await loadCeremony(db, token);
    if (state.kind !== "active") throw new Error(`expected active ceremony, got ${state.kind}`);
    const textField = state.fields.find((f) => f.type === "text")!;
    await insertField(db, token, { fieldId: textField.id, value: "Signed here" }, meta);
    await completeCeremony(db, token, meta);

    const events = await listEvents(db, doc.id);
    const done = events.find((e) => e.type === "recipient_completed")!;
    expect(done.authMethod).toBe("email_link_otp"); // the exercised method the certificate cites
    expect(events.some((e) => e.type === "completed")).toBe(true);
    const sealJobs = await db
      .select()
      .from(jobOutbox)
      .where(
        dsql`${jobOutbox.kind} = 'seal.terminal' and ${jobOutbox.payload}->>'documentId' = ${doc.id}`,
      );
    expect(sealJobs).toHaveLength(1);
  });
});

describe("reapAbandoned", () => {
  it("voids+tombstones only 49h-old zero-field pending direct-link docs; the handler re-enqueues once per window", async () => {
    const a = await createViaLink(); // abandoned, 49 h old → reaped
    const b = await createViaLink(); // 49 h old but a field was inserted → survives
    const c = await createViaLink(); // abandoned but fresh → survives
    const old = new Date(Date.now() - 49 * 3600e3);
    await db
      .update(documents)
      .set({ createdAt: old })
      .where(inArray(documents.id, [a.doc.id, b.doc.id]));
    await db
      .update(fields)
      .set({ value: "kept", insertedAt: new Date() })
      .where(eq(fields.documentId, b.doc.id));

    expect(await reapAbandoned(db)).toBe(1);

    const rowA = (await db.select().from(documents).where(eq(documents.id, a.doc.id)))[0];
    expect(rowA.voidedAt).not.toBeNull();
    expect(rowA.deletedAt).not.toBeNull(); // tombstoned in the same transaction
    const eventsA = await listEvents(db, a.doc.id);
    const voided = eventsA.find((e) => e.type === "voided")!;
    expect(voided.payload).toEqual({ reason: "Abandoned: no activity within 48 hours" });
    // The abandoned signer was a sentAt recipient — voidDocument notices them
    // (accepted ruling), and the voided doc heads for the seal pipeline.
    const voidNotices = (
      await db
        .select()
        .from(jobOutbox)
        .where(
          dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'emailType' = 'void_notice'`,
        )
    ).filter((j) => j.payload.to === a.email);
    expect(voidNotices).toHaveLength(1);

    for (const survivor of [b, c]) {
      const row = (await db.select().from(documents).where(eq(documents.id, survivor.doc.id)))[0];
      expect(row.voidedAt).toBeNull();
      expect(row.deletedAt).toBeNull();
    }

    // Self-re-enqueue is idempotent per hour-window (fixed clock → deterministic).
    const fixed = new Date("2030-01-01T00:30:00Z");
    await enqueueReapSweep(db, fixed);
    await enqueueReapSweep(db, fixed);
    const key = `directlink.reap:${Math.floor(fixed.getTime() / 3600e3) + 1}`;
    const seeded = await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, key));
    expect(seeded).toHaveLength(1);
    expect(seeded[0].runAt.getTime()).toBe(fixed.getTime() + 3600e3);

    // The registered handler reaps and re-enqueues the next sweep.
    registerDirectLinkHandlers();
    const w1 = Math.floor(Date.now() / 3600e3) + 1;
    await dispatchJob({
      id: "job_dlreaptest", kind: "directlink.reap", payload: {},
      attempts: 1, maxAttempts: 5, lockedBy: "t", leaseGeneration: 1, leaseExpiresAt: new Date(),
    });
    const w2 = Math.floor(Date.now() / 3600e3) + 1; // hour boundary tolerance
    const keys = [...new Set([w1, w2])].map((w) => `directlink.reap:${w}`);
    const requeued = await db
      .select()
      .from(jobOutbox)
      .where(inArray(jobOutbox.idempotencyKey, keys));
    expect(requeued).toHaveLength(1);
  });
});

describe("api_idempotency GC (housekeeping riding the reap tick)", () => {
  it("the handler deletes >24h-old rows; fresh keys still replay; a GC'd key re-executes", async () => {
    const post = (key: string) =>
      new Request("http://localhost/api/v1/documents", {
        method: "POST",
        headers: { "idempotency-key": key },
      });
    const body = Buffer.from('{"title":"gc"}');
    const oldKey = `idem-gc-old-${runTag}`;
    const freshKey = `idem-gc-fresh-${runTag}`;
    // Stored keys are namespaced per API key: `${apiKeyId}:${header}`.
    const keyId = "key_gc";
    const oldStored = `${keyId}:${oldKey}`;
    const freshStored = `${keyId}:${freshKey}`;
    let calls = 0;
    const handler = async () => {
      calls += 1;
      return Response.json({ seq: calls }, { status: 201 });
    };
    await withIdempotency(post(oldKey), body, keyId, handler);
    await withIdempotency(post(freshKey), body, keyId, handler);
    expect(calls).toBe(2);
    // Rig the first row past the 24 h GC horizon.
    await db
      .update(apiIdempotency)
      .set({ createdAt: new Date(Date.now() - 25 * 3600e3) })
      .where(eq(apiIdempotency.key, oldStored));

    registerDirectLinkHandlers();
    await dispatchJob({
      id: "job_idemgctest", kind: "directlink.reap", payload: {},
      attempts: 1, maxAttempts: 5, lockedBy: "t", leaseGeneration: 1, leaseExpiresAt: new Date(),
    });

    // Old row swept, fresh row intact.
    expect(await db.select().from(apiIdempotency).where(eq(apiIdempotency.key, oldStored)))
      .toHaveLength(0);
    expect(await db.select().from(apiIdempotency).where(eq(apiIdempotency.key, freshStored)))
      .toHaveLength(1);

    // The surviving key still replays its stored response — no re-run.
    const replay = await withIdempotency(post(freshKey), body, keyId, handler);
    expect(calls).toBe(2);
    expect(replay.status).toBe(201);
    expect(await replay.json()).toEqual({ seq: 2 });

    // A GC'd key re-executes the handler — the intended ~24h idempotency window.
    const rerun = await withIdempotency(post(oldKey), body, keyId, handler);
    expect(calls).toBe(3);
    expect(rerun.status).toBe(201);
    expect(await rerun.json()).toEqual({ seq: 3 });
  });
});
