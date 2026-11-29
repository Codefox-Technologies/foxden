import { createHash } from "node:crypto";
import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq, sql as dsql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import {
  artifactRevisions,
  auditEvents,
  documents,
  emailBounces,
  jobOutbox,
  users,
} from "@/lib/db/schema";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument } from "@/lib/documents/service";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { newId } from "@/lib/ids";
import { dispatchJob } from "@/lib/jobs/handlers";
import { enqueueJob } from "@/lib/jobs/service";
import { ensureSealCertificate } from "@/lib/seal/certs";
import { putObject } from "@/lib/storage";
import { MAX_ATTACHMENT_BYTES, runCompletionEmail } from "./completion-job";
import { registerEmailHandlers } from "./send-job";

/**
 * The `email.completion` handler against real documents and stored
 * objects: fan-out with per-party idempotency keys, the 15-minute
 * timestamp wait (2-minute recheck), the deadline fallback to revision 1,
 * and the oversize link-only fallback. The sealed state (revision rows,
 * certificate, verification token) is seeded directly — the seal pipeline
 * that produces it is proven in lib/seal/pipeline.int.test.ts.
 */

const FRESH_MS = 15 * 60_000;

const ownerIds: string[] = [];
const bouncedEmails: string[] = [];
// The auth suite bootstraps against an EMPTY users table — leave it as found.
// email_bounces is instance-global: leave none behind for later suites.
afterAll(async () => {
  for (const id of ownerIds) {
    await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, id));
    await db.delete(users).where(eq(users.id, id));
  }
  for (const email of bouncedEmails) {
    await db.delete(emailBounces).where(eq(emailBounces.email, email));
  }
});

async function makeOwner(): Promise<{ id: string; email: string }> {
  const id = newId("usr");
  const email = `owner-${id}@x.com`;
  await db.insert(users).values({ id, email, name: "Olive Owner", passwordHash: "x" });
  ownerIds.push(id);
  return { id, email };
}

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

type PartySpec = { name: string; email: string; role: "signer" | "cc" };

interface SealedDoc {
  docId: string;
  title: string;
  rev1Key: string;
  rev2Key?: string;
  certKey: string;
  vtoken: string;
  parties: Awaited<ReturnType<typeof addRecipient>>[];
}

/**
 * A document in the exact state runCompletionEmail consumes: recipients,
 * then revision 1 (optionally 2) with stored bytes, the certificate
 * object, and the verification token — the state the real transitions and
 * runTerminalSeal/runTimestamp commit. Recipients go in while the doc is
 * still a draft (addRecipient's precondition).
 */
async function sealedDoc(
  opts: {
    ownerId?: string | null;
    title?: string;
    timestamped?: boolean;
    artifactBytes?: Buffer;
    recipients?: PartySpec[];
  } = {},
): Promise<SealedDoc> {
  const title = opts.title ?? "Completion Email NDA";
  const { id: docId } = await createDocument(db, {
    ownerId: opts.ownerId ?? null,
    title,
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  const parties = [];
  for (const spec of opts.recipients ?? []) parties.push(await addRecipient(db, docId, spec));
  const artifact = opts.artifactBytes ?? Buffer.from(`%PDF-sealed-${docId}`);
  const rev1Key = `artifacts/${docId}/r1-test.pdf`;
  await putObject(rev1Key, artifact);
  await db.insert(artifactRevisions).values({
    id: newId("art"),
    documentId: docId,
    revision: 1,
    kind: "sealed",
    sha256: createHash("sha256").update(artifact).digest("hex"),
    fileKey: rev1Key,
  });
  let rev2Key: string | undefined;
  if (opts.timestamped) {
    const r2 = Buffer.concat([artifact, Buffer.from("+DocTimeStamp")]);
    rev2Key = `artifacts/${docId}/r2-test.pdf`;
    await putObject(rev2Key, r2);
    await db.insert(artifactRevisions).values({
      id: newId("art"),
      documentId: docId,
      revision: 2,
      kind: "timestamped",
      sha256: createHash("sha256").update(r2).digest("hex"),
      fileKey: rev2Key,
    });
  }
  const certKey = `certificates/${docId}-test.pdf`;
  await putObject(certKey, Buffer.from(`%PDF-cert-${docId}`));
  const vtoken = `vtok-${docId}`;
  await db
    .update(documents)
    .set({ certificateFileKey: certKey, verificationToken: vtoken, completedAt: new Date() })
    .where(eq(documents.id, docId));
  return { docId, title, rev1Key, rev2Key, certKey, vtoken, parties };
}

function payloadFor(docId: string, opts: { awaitTimestamp?: boolean; deadlineInMs?: number } = {}) {
  return {
    documentId: docId,
    awaitTimestamp: opts.awaitTimestamp ?? false,
    deadlineAt: new Date(Date.now() + (opts.deadlineInMs ?? FRESH_MS)).toISOString(),
  };
}

async function jobsFor(docId: string, kind: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = ${kind} and ${jobOutbox.payload}->>'documentId' = ${docId}`)
    .orderBy(jobOutbox.createdAt, jobOutbox.id);
}

type AttachmentKeys = { filename: string; fileKey: string }[] | undefined;

describe("email.completion job", () => {
  it("1. fans out to owner + every recipient (CCs included) with revision-2 + certificate attached", async () => {
    const owner = await makeOwner();
    const doc = await sealedDoc({
      ownerId: owner.id,
      title: "Board Pack",
      timestamped: true,
      recipients: [
        { name: "Ada", email: "ada@x.com", role: "signer" },
        { name: "Bob", email: "bob@x.com", role: "signer" },
        { name: "Cass", email: "cc@x.com", role: "cc" },
      ],
    });
    const [ada, bob, cc] = doc.parties;

    await runCompletionEmail(db, payloadFor(doc.docId, { awaitTimestamp: true }));

    const sends = await jobsFor(doc.docId, "email.send");
    expect(sends).toHaveLength(4);
    expect(new Set(sends.map((j) => j.idempotencyKey))).toEqual(
      new Set([
        `completion-email:${doc.docId}:owner`,
        `completion-email:${doc.docId}:${ada.id}`,
        `completion-email:${doc.docId}:${bob.id}`,
        `completion-email:${doc.docId}:${cc.id}`,
      ]),
    );
    expect(new Set(sends.map((j) => j.payload.to))).toEqual(
      new Set([owner.email, "ada@x.com", "bob@x.com", "cc@x.com"]),
    );

    const seal = await ensureSealCertificate(db);
    const verifyUrl = `${env().BASE_URL}/verify/${doc.vtoken}`;
    for (const j of sends) {
      expect(j.payload.emailType).toBe("completion");
      expect(j.payload.attachmentKeys as AttachmentKeys).toEqual([
        { filename: "Board Pack (signed).pdf", fileKey: doc.rev2Key },
        { filename: "Board Pack (certificate).pdf", fileKey: doc.certKey },
      ]);
      expect(String(j.payload.text)).toContain(verifyUrl);
      expect(String(j.payload.text)).toContain(
        `(SHA-256), for your records: ${seal.fingerprintSha256}`,
      );
      expect(String(j.payload.html)).toContain(verifyUrl);
      expect(String(j.payload.html)).toContain(seal.fingerprintSha256);
    }
  });

  it("1b. a sender who also signed gets one completion email, the owner's", async () => {
    const owner = await makeOwner();
    const doc = await sealedDoc({
      ownerId: owner.id,
      timestamped: true,
      recipients: [
        { name: "Ada", email: "ada@x.com", role: "signer" },
        { name: "The sender", email: owner.email.toUpperCase(), role: "signer" },
      ],
    });
    const [ada] = doc.parties;

    await runCompletionEmail(db, payloadFor(doc.docId, { awaitTimestamp: true }));

    const sends = await jobsFor(doc.docId, "email.send");
    expect(new Set(sends.map((j) => j.idempotencyKey))).toEqual(
      new Set([`completion-email:${doc.docId}:owner`, `completion-email:${doc.docId}:${ada.id}`]),
    );
  });

  it("2. revision 1 only + awaitTimestamp + fresh deadline: no sends, one 2-minute recheck", async () => {
    const doc = await sealedDoc({ recipients: [{ name: "Ada", email: "ada@x.com", role: "signer" }] });
    const payload = payloadFor(doc.docId, { awaitTimestamp: true });

    const before = Date.now();
    await runCompletionEmail(db, payload);

    expect(await jobsFor(doc.docId, "email.send")).toHaveLength(0);
    const rechecks = await jobsFor(doc.docId, "email.completion");
    expect(rechecks).toHaveLength(1);
    expect(rechecks[0].payload).toEqual(payload); // same deadline carried forward
    expect(rechecks[0].idempotencyKey).toBeNull(); // fan-out keys are the idempotency
    const runAt = rechecks[0].runAt.getTime();
    expect(runAt).toBeGreaterThanOrEqual(before + 110_000);
    expect(runAt).toBeLessThanOrEqual(Date.now() + 130_000);
  });

  it("3. revision 1 only + expired deadline: sends with revision 1 attached", async () => {
    const doc = await sealedDoc({
      title: "Late TSA",
      recipients: [{ name: "Ada", email: "ada@x.com", role: "signer" }],
    });

    await runCompletionEmail(db, payloadFor(doc.docId, { awaitTimestamp: true, deadlineInMs: -1000 }));

    expect(await jobsFor(doc.docId, "email.completion")).toHaveLength(0); // no further waiting
    const sends = await jobsFor(doc.docId, "email.send");
    expect(sends).toHaveLength(1);
    expect(sends[0].payload.attachmentKeys as AttachmentKeys).toEqual([
      { filename: "Late TSA (signed).pdf", fileKey: doc.rev1Key },
      { filename: "Late TSA (certificate).pdf", fileKey: doc.certKey },
    ]);
  });

  it("4. awaitTimestamp: false (test mode / TSA off): sends immediately with revision 1", async () => {
    const doc = await sealedDoc({ recipients: [{ name: "Ada", email: "ada@x.com", role: "signer" }] });

    await runCompletionEmail(db, payloadFor(doc.docId));

    expect(await jobsFor(doc.docId, "email.completion")).toHaveLength(0);
    const sends = await jobsFor(doc.docId, "email.send");
    expect(sends).toHaveLength(1);
    expect((sends[0].payload.attachmentKeys as AttachmentKeys)?.[0]?.fileKey).toBe(doc.rev1Key);
  });

  it("5. oversize artifact: no attachmentKeys, link-only wording, verify URL still present", async () => {
    const doc = await sealedDoc({
      artifactBytes: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1, 0x25),
      recipients: [{ name: "Ada", email: "ada@x.com", role: "signer" }],
    });

    await runCompletionEmail(db, payloadFor(doc.docId));

    const sends = await jobsFor(doc.docId, "email.send");
    expect(sends).toHaveLength(1);
    expect(sends[0].payload.attachmentKeys).toBeUndefined();
    const text = String(sends[0].payload.text);
    expect(text).toContain("too large to attach");
    expect(text).toContain("does not expire");
    expect(text).not.toContain("are attached");
    expect(text).toContain(`${env().BASE_URL}/verify/${doc.vtoken}`);
  });

  it("6. re-running after a mid-fan-out crash duplicates nothing", async () => {
    const owner = await makeOwner();
    const doc = await sealedDoc({
      ownerId: owner.id,
      recipients: [{ name: "Ada", email: "ada@x.com", role: "signer" }],
    });
    const [ada] = doc.parties;

    // A previous run already committed Ada's send before "crashing".
    await enqueueJob(
      db,
      "email.send",
      { documentId: doc.docId, to: "ada@x.com", emailType: "completion" },
      { idempotencyKey: `completion-email:${doc.docId}:${ada.id}` },
    );

    await runCompletionEmail(db, payloadFor(doc.docId));
    const sends = await jobsFor(doc.docId, "email.send");
    expect(sends).toHaveLength(2); // owner + Ada, nothing duplicated
    expect(new Set(sends.map((j) => j.idempotencyKey))).toEqual(
      new Set([`completion-email:${doc.docId}:owner`, `completion-email:${doc.docId}:${ada.id}`]),
    );

    // Crash after commit, before job completion: a full re-run adds nothing.
    await runCompletionEmail(db, payloadFor(doc.docId));
    expect((await jobsFor(doc.docId, "email.send")).map((j) => j.id)).toEqual(
      sends.map((j) => j.id),
    );
  });

  it("7. the email.send handler resolves attachmentKeys into real attachment bytes", async () => {
    const signedBytes = Buffer.from(`%PDF-final-${newId("art")}`);
    const certBytes = Buffer.from(`%PDF-cert-${newId("art")}`);
    const signedKey = `artifacts/resolve-test/${newId("art")}.pdf`;
    const certKey = `certificates/resolve-test-${newId("art")}.pdf`;
    await putObject(signedKey, signedBytes);
    await putObject(certKey, certBytes);

    // The payload as it comes back out of jsonb: plain JSON, no Buffers.
    const payload = JSON.parse(
      JSON.stringify({
        to: "ada@x.com",
        subject: "Completed: Resolve Test",
        html: "<p>done</p>",
        text: "done",
        emailType: "completion",
        attachmentKeys: [
          { filename: "Resolve Test (signed).pdf", fileKey: signedKey },
          { filename: "Resolve Test (certificate).pdf", fileKey: certKey },
        ],
      }),
    ) as Record<string, unknown>;

    registerEmailHandlers();
    clearSentMailbox();
    await dispatchJob({
      id: newId("job"),
      kind: "email.send",
      payload,
      attempts: 1,
      maxAttempts: 5,
      lockedBy: "vitest",
      leaseGeneration: 1,
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });

    expect(sentMailbox).toHaveLength(1); // EMAIL_BACKEND=none suppresses into the mailbox
    const sent = sentMailbox[0];
    expect(sent.attachments).toHaveLength(2);
    expect(sent.attachments![0].filename).toBe("Resolve Test (signed).pdf");
    expect(sent.attachments![0].content.equals(signedBytes)).toBe(true);
    expect(sent.attachments![1].filename).toBe("Resolve Test (certificate).pdf");
    expect(sent.attachments![1].content.equals(certBytes)).toBe(true);
  });
});

/** Dispatch one email.send job through the real handler (jsonb-shaped payload). */
async function dispatchSend(payload: Record<string, unknown>): Promise<void> {
  registerEmailHandlers();
  await dispatchJob({
    id: newId("job"),
    kind: "email.send",
    payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown>,
    attempts: 1,
    maxAttempts: 5,
    lockedBy: "vitest",
    leaseGeneration: 1,
    leaseExpiresAt: new Date(Date.now() + 60_000),
  });
}

function sendPayload(over: Record<string, unknown>): Record<string, unknown> {
  return { subject: "s", html: "<p>h</p>", text: "h", emailType: "invite", ...over };
}

async function suppressedEventsFor(docId: string) {
  return db
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(and(eq(auditEvents.documentId, docId), eq(auditEvents.type, "email_suppressed")))
    .orderBy(auditEvents.seq);
}

async function markBounced(email: string, bounceType: string | null = "hard"): Promise<void> {
  bouncedEmails.push(email);
  await db.insert(emailBounces).values({ email, bounceType });
}

describe("email.send guards (§8 test mode, §9 bounce gating)", () => {
  it("test-mode doc to a non-user address: suppressed, job completes, email_suppressed appended", async () => {
    const doc = await sealedDoc({
      recipients: [{ name: "Ada", email: "ada-guard-tm@x.com", role: "signer" }],
    });
    await db.update(documents).set({ testMode: true }).where(eq(documents.id, doc.docId));
    const [ada] = doc.parties;

    clearSentMailbox();
    await dispatchSend(
      sendPayload({ documentId: doc.docId, recipientId: ada.id, to: "ada-guard-tm@x.com" }),
    );

    expect(sentMailbox).toHaveLength(0); // sendMail never invoked
    const events = await suppressedEventsFor(doc.docId);
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({
      recipientId: ada.id,
      emailType: "invite",
      reason: "test_mode",
    });
  });

  it("test-mode doc to an instance user's email (any case): delivered, no suppression", async () => {
    const owner = await makeOwner();
    const doc = await sealedDoc({ ownerId: owner.id });
    await db.update(documents).set({ testMode: true }).where(eq(documents.id, doc.docId));

    clearSentMailbox();
    await dispatchSend(
      sendPayload({ documentId: doc.docId, to: owner.email.toUpperCase(), emailType: "completion" }),
    );

    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].to).toBe(owner.email.toUpperCase());
    // Neither guard fired. The int env has no mail backend, and that is what the chain records.
    expect((await suppressedEventsFor(doc.docId)).map((e) => e.payload.reason)).toEqual(["mail_off"]);
  });

  it("non-test doc to a non-user address: delivered (guard never over-suppresses)", async () => {
    const doc = await sealedDoc({
      recipients: [{ name: "Ada", email: "ada-guard-live@x.com", role: "signer" }],
    });
    const [ada] = doc.parties;

    clearSentMailbox();
    await dispatchSend(
      sendPayload({ documentId: doc.docId, recipientId: ada.id, to: "ada-guard-live@x.com" }),
    );

    expect(sentMailbox).toHaveLength(1);
    // Neither guard fired. The int env has no mail backend, and that is what the chain records.
    expect((await suppressedEventsFor(doc.docId)).map((e) => e.payload.reason)).toEqual(["mail_off"]);
  });

  it("bounced address (lowercased row, mixed-case send): suppressed with reason bounced", async () => {
    await markBounced("bounced-guard@x.com");
    const doc = await sealedDoc({
      recipients: [{ name: "Bo", email: "Bounced-Guard@X.com", role: "signer" }],
    });
    const [bo] = doc.parties;

    clearSentMailbox();
    await dispatchSend(
      sendPayload({ documentId: doc.docId, recipientId: bo.id, to: "Bounced-Guard@X.com" }),
    );

    expect(sentMailbox).toHaveLength(0);
    const events = await suppressedEventsFor(doc.docId);
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({ recipientId: bo.id, emailType: "invite", reason: "bounced" });
  });

  it("bounce gate wins over the test-mode gate (order pinned)", async () => {
    await markBounced("bounced-first@x.com");
    const doc = await sealedDoc({
      recipients: [{ name: "Bo", email: "bounced-first@x.com", role: "signer" }],
    });
    await db.update(documents).set({ testMode: true }).where(eq(documents.id, doc.docId));
    const [bo] = doc.parties;

    clearSentMailbox();
    await dispatchSend(
      sendPayload({ documentId: doc.docId, recipientId: bo.id, to: "bounced-first@x.com" }),
    );

    expect(sentMailbox).toHaveLength(0);
    const events = await suppressedEventsFor(doc.docId);
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ reason: "bounced" });
  });

  it("no documentId (pre-creation OTP) to a bounced address: suppressed silently, no audit", async () => {
    await markBounced("bounced-otp@x.com");
    const before = await db.select({ id: auditEvents.id }).from(auditEvents)
      .where(eq(auditEvents.type, "email_suppressed"));

    clearSentMailbox();
    await dispatchSend(sendPayload({ to: "bounced-otp@x.com", emailType: "otp_code" }));

    expect(sentMailbox).toHaveLength(0); // bounce gate still honored
    const after = await db.select({ id: auditEvents.id }).from(auditEvents)
      .where(eq(auditEvents.type, "email_suppressed"));
    expect(after).toHaveLength(before.length); // no chain to append to — no audit
  });
});
