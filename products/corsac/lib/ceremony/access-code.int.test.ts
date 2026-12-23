import { describe, expect, it, vi } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { GET as pdfRoute } from "@/app/api/sign/[token]/pdf/route";
import { POST as accessCodeRoute } from "@/app/api/sign/[token]/access-code/route";
import { verifyChain } from "@/lib/audit/log";
import { OtpLockedError } from "@/lib/otp";
import { db } from "@/lib/db/client";
import { auditEvents, otpCodes, recipientAccessCodes, recipients } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import {
  addRecipient,
  getRecipient,
  setRecipientAccessCode,
  type RecipientRow,
} from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { buildCertificateData } from "@/lib/seal/certificate";
import { runTerminalSeal } from "@/lib/seal/pipeline";
import { hashAccessCode } from "@/lib/access-code";
import {
  acceptConsent,
  completeCeremony,
  insertField,
  loadCeremony,
  recordViewed,
  submitAccessCode,
} from "./actions";
import { OtpRequiredError } from "./errors";

/** Read by the case that needs https. */
const served = vi.hoisted(() => ({ at: null as string | null }));
vi.mock("@/lib/config/env", async (original) => {
  const real = await original<typeof import("@/lib/config/env")>();
  return { ...real, env: () => (served.at ? { ...real.env(), BASE_URL: served.at } : real.env()) };
});

const CODE = "Blue-Otter-42";
const meta = { ip: "203.0.113.9", userAgent: "vitest" };
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function makeDoc(): Promise<string> {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "Access code NDA",
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "nda.pdf" },
  });
  return id;
}

async function sentWithCode(code: string = CODE) {
  const docId = await makeDoc();
  const ada = await addRecipient(db, docId, {
    name: "Ada",
    email: `ada-${docId}@x.com`,
    role: "signer",
    accessCode: code,
  });
  const field = await addField(db, docId, {
    recipientId: ada.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05, required: true,
  });
  await sendDocument(db, docId);
  return { docId, ada: (await getRecipient(db, ada.id))!, fieldId: field.id };
}

const token = (r: RecipientRow) => r.signingToken!;

async function eventsOf(docId: string, type: string) {
  return (await listEvents(db, docId)).filter((e) => e.type === type);
}

function pdfRequest(cookie?: string) {
  return new Request("http://localhost/api/sign/x/pdf", {
    headers: cookie ? { cookie: `corsac_ceremony=${cookie}` } : {},
  });
}

describe("access code storage", () => {
  it("marks the signer, keeps only a keyed hash in a side table, and audits it without the code", async () => {
    const { docId, ada } = await sentWithCode();
    expect(ada.authMethod).toBe("email_link_code");

    const [row] = await db.select().from(recipientAccessCodes).where(eq(recipientAccessCodes.recipientId, ada.id));
    expect(row.codeHash).toBe(hashAccessCode(ada.id, CODE));
    expect(JSON.stringify(row)).not.toContain(CODE);
    // The recipient row (which reaches the browser and the API) carries no hash.
    expect(JSON.stringify(ada)).not.toContain(row.codeHash);

    const set = await eventsOf(docId, "access_code_set");
    expect(set).toHaveLength(1);
    expect(set[0].payload).toEqual({ recipientId: ada.id, reset: false });
    const all = await db.select().from(auditEvents).where(eq(auditEvents.documentId, docId));
    expect(JSON.stringify(all)).not.toContain(CODE);
  });

  it("refuses a code that is too short or too long, and one on a CC recipient", async () => {
    const docId = await makeDoc();
    await expect(
      addRecipient(db, docId, { name: "A", email: "a@x.com", role: "signer", accessCode: "abc" }),
    ).rejects.toThrow(/4 to 32/);
    await expect(
      addRecipient(db, docId, { name: "A", email: "a@x.com", role: "signer", accessCode: "x".repeat(33) }),
    ).rejects.toThrow(/4 to 32/);
    await expect(
      addRecipient(db, docId, { name: "C", email: "c@x.com", role: "cc", accessCode: CODE }),
    ).rejects.toThrow(/signers/);
    await expect(
      addRecipient(db, docId, { name: "A", email: "a@x.com", role: "signer", authMethod: "email_link_code" }),
    ).rejects.toThrow(/4 to 32/);
  });
});

describe("the signing page's access code gate", () => {
  it("shows no fields and refuses every mutation and the PDF until the code is entered", async () => {
    const { docId, ada, fieldId } = await sentWithCode();
    const state = await loadCeremony(db, token(ada), "cer_browser_a");
    if (state.kind !== "active") throw new Error("expected active");
    expect(state.accessCodeRequired).toBe(true);
    expect(state.accessCodeVerified).toBe(false);
    expect(state.fields).toEqual([]);

    await expect(acceptConsent(db, token(ada), { ...meta, otpSession: "cer_browser_a" })).rejects.toBeInstanceOf(
      OtpRequiredError,
    );
    await expect(
      insertField(db, token(ada), { fieldId, signaturePng: PNG_1PX, signatureMode: "type" }, meta),
    ).rejects.toBeInstanceOf(OtpRequiredError);
    // The render beacon cannot mark the document viewed behind the gate.
    await expect(recordViewed(db, token(ada), meta)).rejects.toBeInstanceOf(OtpRequiredError);
    expect(await eventsOf(docId, "viewed")).toHaveLength(0);

    const res = await pdfRoute(pdfRequest(), { params: Promise.resolve({ token: token(ada) }) });
    expect(res.status).toBe(403);
  });

  it("a right code opens the document for that browser only", async () => {
    const { docId, ada } = await sentWithCode();
    expect(await submitAccessCode(db, token(ada), CODE, "cer_browser_a")).toEqual({ verified: true });

    const mine = await loadCeremony(db, token(ada), "cer_browser_a");
    if (mine.kind !== "active") throw new Error("expected active");
    expect(mine.accessCodeVerified).toBe(true);
    expect(mine.fields).toHaveLength(1);

    // A forwarded link opens in another browser, which has no proof.
    const theirs = await loadCeremony(db, token(ada), "cer_browser_b");
    if (theirs.kind !== "active") throw new Error("expected active");
    expect(theirs.accessCodeVerified).toBe(false);
    await expect(acceptConsent(db, token(ada), { ...meta, otpSession: "cer_browser_b" })).rejects.toBeInstanceOf(
      OtpRequiredError,
    );

    const ok = await pdfRoute(pdfRequest("cer_browser_a"), { params: Promise.resolve({ token: token(ada) }) });
    expect(ok.status).toBe(200);
    const no = await pdfRoute(pdfRequest("cer_browser_b"), { params: Promise.resolve({ token: token(ada) }) });
    expect(no.status).toBe(403);

    // Audit: recipient_authenticated, method access_code, never the code.
    const authed = await eventsOf(docId, "recipient_authenticated");
    expect(authed).toHaveLength(1);
    expect(authed[0].payload).toEqual({ recipientId: ada.id, method: "access_code" });
    const all = await db.select().from(auditEvents).where(eq(auditEvents.documentId, docId));
    expect(JSON.stringify(all)).not.toContain(CODE);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("a wrong code is refused, with exactly one aggregated lockout event on the 5th failure", async () => {
    const { docId, ada } = await sentWithCode();
    for (let i = 1; i <= 4; i++) {
      expect(await submitAccessCode(db, token(ada), `wrong-${i}`, "cer_a")).toEqual({ verified: false });
    }
    expect(await eventsOf(docId, "access_code_failed")).toHaveLength(0);
    expect(await submitAccessCode(db, token(ada), "wrong-5", "cer_a")).toEqual({ verified: false });

    const failed = await eventsOf(docId, "access_code_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0].payload).toEqual({ recipientId: ada.id, attempts: 5 });

    // Locked: the RIGHT code is refused too, and nothing is verified.
    await expect(submitAccessCode(db, token(ada), CODE, "cer_a")).rejects.toBeInstanceOf(OtpLockedError);
    const state = await loadCeremony(db, token(ada), "cer_a");
    if (state.kind !== "active") throw new Error("expected active");
    expect(state.accessCodeVerified).toBe(false);
    expect(await eventsOf(docId, "recipient_authenticated")).toHaveLength(0);
    const all = await db.select().from(auditEvents).where(eq(auditEvents.documentId, docId));
    expect(JSON.stringify(all)).not.toContain("wrong-");
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("a wrong-length guess counts as a failed attempt, and the route reports the lockout as 429", async () => {
    const { ada } = await sentWithCode();
    const call = (code: string) =>
      accessCodeRoute(
        new Request("http://localhost/api/sign/x/access-code", {
          method: "POST",
          body: JSON.stringify({ code }),
        }),
        { params: Promise.resolve({ token: token(ada) }) },
      );
    for (let i = 0; i < 5; i++) {
      const res = await call(i === 0 ? "a" : `nope-${i}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ verified: false });
    }
    expect((await call(CODE)).status).toBe(429);
  });

  it("the right code sets the ceremony cookie once", async () => {
    const { ada } = await sentWithCode();
    const res = await accessCodeRoute(
      new Request("http://localhost/api/sign/x/access-code", {
        method: "POST",
        body: JSON.stringify({ code: CODE }),
      }),
      { params: Promise.resolve({ token: token(ada) }) },
    );
    expect(await res.json()).toEqual({ verified: true });
    expect(res.headers.get("set-cookie")).toMatch(/^corsac_ceremony=cer_.+HttpOnly/);
  });

  it("inside another site's frame, the cookie is one the browser sends back there", async () => {
    const { ada } = await sentWithCode();
    served.at = "https://sign.test";
    const res = await accessCodeRoute(
      new Request("https://sign.test/api/sign/x/access-code", {
        method: "POST",
        body: JSON.stringify({ code: CODE, embedded: true }),
      }),
      { params: Promise.resolve({ token: token(ada) }) },
    );
    served.at = null;
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly.+Secure; SameSite=None; Partitioned$/);
  });
});

describe("resetting a code", () => {
  it("replaces the code, clears lockout and drops proof from earlier browsers", async () => {
    const { docId, ada } = await sentWithCode();
    expect(await submitAccessCode(db, token(ada), CODE, "cer_a")).toEqual({ verified: true });
    for (let i = 0; i < 5; i++) await submitAccessCode(db, token(ada), `bad-${i}`, "cer_b");
    await expect(submitAccessCode(db, token(ada), CODE, "cer_b")).rejects.toBeInstanceOf(OtpLockedError);

    // A signer who has already viewed the document can still have a reset.
    await db.update(recipients).set({ viewedAt: new Date() }).where(eq(recipients.id, ada.id));
    await setRecipientAccessCode(db, ada.id, "New code 99");

    const before = await loadCeremony(db, token(ada), "cer_a");
    if (before.kind !== "active") throw new Error("expected active");
    expect(before.accessCodeVerified).toBe(false); // the old proof is gone

    expect(await submitAccessCode(db, token(ada), CODE, "cer_b")).toEqual({ verified: false }); // old code dead, lock cleared
    expect(await submitAccessCode(db, token(ada), "New code 99", "cer_b")).toEqual({ verified: true });

    const set = await eventsOf(docId, "access_code_set");
    expect(set.map((e) => e.payload)).toEqual([
      { recipientId: ada.id, reset: false },
      { recipientId: ada.id, reset: true },
    ]);
    const rows = await db.select().from(otpCodes);
    expect(JSON.stringify(rows)).not.toContain("New code 99");
  });

  it("refuses once the signer has finished", async () => {
    const { ada, fieldId } = await sentWithCode();
    await submitAccessCode(db, token(ada), CODE, "cer_a");
    const m = { ...meta, otpSession: "cer_a" };
    await recordViewed(db, token(ada), m);
    await acceptConsent(db, token(ada), m);
    await insertField(db, token(ada), { fieldId, signaturePng: PNG_1PX, signatureMode: "type" }, m);
    await completeCeremony(db, token(ada), m);
    await expect(setRecipientAccessCode(db, ada.id, "another one")).rejects.toThrow(/Document is completed/);
  });

  it("can add a code to a pending signer who had none", async () => {
    const docId = await makeDoc();
    const bob = await addRecipient(db, docId, { name: "Bob", email: `bob-${docId}@x.com`, role: "signer" });
    await addField(db, docId, {
      recipientId: bob.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05, required: true,
    });
    await sendDocument(db, docId);
    const row = await setRecipientAccessCode(db, bob.id, CODE);
    expect(row.authMethod).toBe("email_link_code");
    const state = await loadCeremony(db, token(row), "cer_a");
    if (state.kind !== "active") throw new Error("expected active");
    expect(state.accessCodeRequired).toBe(true);
  });
});

describe("sealing", () => {
  it("a code-gated signature completes, seals, and the certificate states the method per signer", async () => {
    const { docId, ada, fieldId } = await sentWithCode();
    expect(await submitAccessCode(db, token(ada), CODE, "cer_a")).toEqual({ verified: true });
    const m = { ...meta, otpSession: "cer_a" };
    await recordViewed(db, token(ada), m);
    await acceptConsent(db, token(ada), m);
    await insertField(db, token(ada), { fieldId, signaturePng: PNG_1PX, signatureMode: "type" }, m);
    await completeCeremony(db, token(ada), m);

    const completed = (await eventsOf(docId, "recipient_completed"))[0];
    expect(completed.authMethod).toBe("email_link_code");

    await runTerminalSeal(db, docId);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });

    const cert = await buildCertificateData(db, docId, { vtoken: "vtk_access_code", resultSha256: "ab".repeat(32) });
    const card = cert.recipients.find((r) => r.email === ada.email)!;
    expect(card.authentication).toBe("email_link_code");
    const lines = cert.events.map((e) => e.text);
    expect(lines).toContain(`Access code set for ${ada.email}`);
    expect(lines).toContain(`Access code accepted from ${ada.email}`);
    expect(lines.join("\n")).not.toContain(CODE);
  });

  it("a plain email-link signer is labelled as such", async () => {
    const docId = await makeDoc();
    const ada = await addRecipient(db, docId, { name: "Ada", email: `ada-${docId}@x.com`, role: "signer" });
    const field = await addField(db, docId, {
      recipientId: ada.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05, required: true,
    });
    await sendDocument(db, docId);
    await recordViewed(db, token(ada), meta);
    await acceptConsent(db, token(ada), meta);
    await insertField(db, token(ada), { fieldId: field.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
    await completeCeremony(db, token(ada), meta);
    const cert = await buildCertificateData(db, docId, { vtoken: "vtk_plain", resultSha256: "cd".repeat(32) });
    expect(cert.recipients[0].authentication).toBe("email_link");
  });
});
