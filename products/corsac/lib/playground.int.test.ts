import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The real environment the int setup gives every file, with the playground switched on or off per case. Only the
// exported `env()` is replaced, which is the one `lib/playground.ts` reads.
// The upload and send caps are out of the way (1000) except in the cases that exercise them.
const flags = vi.hoisted(() => ({ playground: true, aiLimit: 3, uploadLimit: 1000, sendLimit: 1000 }));
vi.mock("@/lib/config/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/config/env")>();
  return {
    ...real,
    env: () => ({
      ...real.env(),
      ...(flags.playground
        ? {
            PLAYGROUND_MODE: "on",
            PLAYGROUND_RETENTION_DAYS: 14,
            PLAYGROUND_AI_DAILY_LIMIT: flags.aiLimit,
            PLAYGROUND_UPLOAD_DAILY_LIMIT: flags.uploadLimit,
            PLAYGROUND_SEND_DAILY_LIMIT: flags.sendLimit,
          }
        : {
            PLAYGROUND_MODE: undefined,
            PLAYGROUND_RETENTION_DAYS: undefined,
            PLAYGROUND_AI_DAILY_LIMIT: undefined,
            PLAYGROUND_UPLOAD_DAILY_LIMIT: undefined,
            PLAYGROUND_SEND_DAILY_LIMIT: undefined,
          }),
    }),
  };
});

import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq, inArray, sql as dsql } from "drizzle-orm";
import type { LlmClient } from "@codefox/shared/ai";
import { AiDailyLimitError, consumeAiCall, meteredLlmClient, utcDay } from "@/lib/ai/usage";
import type { ApiKeyRow } from "@/lib/api/keys";
import { requireUsableTemplate } from "@/lib/api/auth";
import { createInvite } from "@/lib/auth/invite";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import { delegateCeremony } from "@/lib/ceremony/actions";
import { createBulkBatch } from "@/lib/bulk/service";
import { db } from "@/lib/db/client";
import {
  aiDailyUsage,
  artifactRevisions,
  auditEvents,
  documents,
  documentShares,
  jobOutbox,
  notifications,
  playgroundDailyUsage,
  recipients,
  users,
  webhooks,
} from "@/lib/db/schema";
import { mintDirectLink } from "@/lib/directlink/manage";
import { resolveSlug } from "@/lib/directlink/service";
import { addField } from "@/lib/documents/fields";
import { createDocumentLink, resolveDocumentLink } from "@/lib/documents/links";
import { listDocumentsWithRecipients } from "@/lib/documents/queries";
import { addRecipient, editRecipient } from "@/lib/documents/recipients";
import { createDocument, ensureVerificationToken, getDocument, sendDocument, updateSendSettings } from "@/lib/documents/service";
import { shareDocument } from "@/lib/documents/shares";
import { instantiate, templatize } from "@/lib/documents/templates";
import { setDocumentVisibility } from "@/lib/documents/visibility";
import { embedAllowedOrigins, resetEmbedAllowlistCache } from "@/lib/embed/allowlist";
import { newId } from "@/lib/ids";
import { callTool } from "@/lib/mcp/tools";
import { notifyDocumentEvent } from "@/lib/notifications/service";
import { PlaygroundRefusalError, PUBLIC_ARTIFACT_REFUSAL, SEND_TO_SELF_REFUSAL } from "@/lib/playground";
import { GET as publicArtifact } from "@/app/verify/[vtoken]/artifact/route";
import { allowanceMessage, PlaygroundDailyLimitError, takePlaygroundAllowance } from "@/lib/playground-usage";
import { loadVerifyView } from "@/lib/seal/verify";
import { objectExists, putObject } from "@/lib/storage";
import { purgePlaygroundData } from "@/lib/sweeps/housekeeping";
import { emitWebhookEvent } from "@/lib/webhooks/emit";
import { createWebhook } from "@/lib/webhooks/service";

/**
 * The public playground (lib/playground.ts) against a real Postgres: what one
 * member may see of another's, who a document may be sent to, which outbound
 * doors are shut, the retention sweep and the AI allowance.
 */

const ADA = "usr_pg_ada";
const BOB = "usr_pg_bob";
const OPERATOR = "usr_pg_operator";
const ADA_EMAIL = "Ada@Playground.test";
const BOB_EMAIL = "bob@playground.test";
type Row = typeof users.$inferSelect;
let ada: Row;
let bob: Row;
let operator: Row;

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function draft(ownerId: string, kind: "document" | "template" = "document"): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId,
    title: `pg ${kind}`,
    kind,
    pdf: { bytes: await pdfBytes(), filename: "pg.pdf" },
  });
  return id;
}

const key = (createdBy: string): ApiKeyRow => ({
  id: `key_${createdBy}`,
  label: "pg",
  digestSha256: "0".repeat(64),
  createdBy,
  scope: "full",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  createdAt: new Date(),
});
const text = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? "").join("");

const ALL_IDS = [ADA, BOB, OPERATOR];

async function cleanUsers(): Promise<void> {
  const docs = await db.select({ id: documents.id }).from(documents).where(inArray(documents.ownerId, ALL_IDS));
  const ids = docs.map((d) => d.id);
  if (ids.length > 0) {
    await db.delete(artifactRevisions).where(inArray(artifactRevisions.documentId, ids));
    await db.delete(auditEvents).where(inArray(auditEvents.documentId, ids));
    await db.delete(documents).where(inArray(documents.id, ids));
  }
  await db.delete(users).where(inArray(users.id, ALL_IDS));
}

beforeAll(async () => {
  await cleanUsers();
  const seed = async (id: string, email: string, role: "admin" | "member") =>
    (await db.insert(users).values({ id, email, name: id, role }).returning())[0]!;
  operator = await seed(OPERATOR, "operator@playground.test", "admin");
  ada = await seed(ADA, ADA_EMAIL, "member");
  bob = await seed(BOB, BOB_EMAIL, "member");
});

afterAll(async () => {
  flags.playground = false;
  await cleanUsers();
});

beforeEach(() => {
  flags.playground = true;
  flags.aiLimit = 3;
  flags.uploadLimit = 1000;
  flags.sendLimit = 1000;
});

describe("each member sees only their own work", () => {
  it("every new document and template is private, and widening is refused", async () => {
    const doc = await draft(ADA);
    const tpl = await draft(ADA, "template");
    for (const id of [doc, tpl]) expect((await getDocument(db, id))!.visibility).toBe("private");
    await expect(setDocumentVisibility(db, ada, doc, "org")).rejects.toThrow(PlaygroundRefusalError);
    await expect(setDocumentVisibility(db, ada, doc, "admins")).rejects.toThrow(/turned off on the playground/);
    expect((await getDocument(db, doc))!.visibility).toBe("private");
    // A copy is private too, whatever its source said.
    await db.update(documents).set({ visibility: "org" }).where(eq(documents.id, doc));
    const { templateId } = await templatize(db, doc);
    expect((await getDocument(db, templateId))!.visibility).toBe("private");
  });

  it("a row whose column says org still reaches its owner alone: not another member, not the manager", async () => {
    const doc = await draft(ADA);
    const tpl = await draft(ADA, "template");
    await db.update(documents).set({ visibility: "org" }).where(inArray(documents.id, [doc, tpl]));
    const row = (await getDocument(db, doc))!;
    expect(canAccessDocument(ada, row)).toBe(true);
    expect(canAccessDocument(bob, row)).toBe(false);
    expect(canAccessDocument(operator, row)).toBe(false);
    // Even a share row cannot open it here.
    await db.insert(documentShares).values({ id: newId("shr"), documentId: doc, email: BOB_EMAIL, createdBy: ADA });
    expect(canAccessDocument(bob, row, { sharedEmails: [BOB_EMAIL] })).toBe(false);

    const listed = async (u: Row, kind: "document" | "template") =>
      (await listDocumentsWithRecipients(db, { kind, viewer: { id: u.id, role: u.role, email: u.email } })).map((d) => d.id);
    expect(await listed(ada, "document")).toContain(doc);
    expect(await listed(ada, "template")).toContain(tpl);
    for (const other of [bob, operator]) {
      expect(await listed(other, "document")).not.toContain(doc);
      // Templates were the org's to use; on the playground they are their creator's.
      expect(await listed(other, "template")).not.toContain(tpl);
    }
    // Off the playground the same rows are the org's, as before.
    flags.playground = false;
    expect(await listed(bob, "template")).toContain(tpl);
    expect(canAccessDocument(bob, row)).toBe(true);
  });

  it("an agent's key cannot use another member's template on the playground", async () => {
    const agentId = newId("usr");
    await db.insert(users).values({ id: agentId, email: `${agentId}@agents.playground.test`, name: "agent", role: "member", kind: "agent" });
    try {
      const tpl = await draft(ADA, "template");
      await db.update(documents).set({ visibility: "org" }).where(eq(documents.id, tpl));
      const res = await requireUsableTemplate(key(agentId), tpl);
      expect(res).toBeInstanceOf(Response);
      expect((res as Response).status).toBe(404);
      await db.delete(auditEvents).where(eq(auditEvents.documentId, tpl));
      await db.delete(documents).where(eq(documents.id, tpl));
    } finally {
      await db.delete(users).where(eq(users.id, agentId));
    }
  });

  it("over MCP, another member's document reads as not found", async () => {
    const doc = await draft(ADA);
    const res = await callTool(key(BOB), "get_document", { document_id: doc });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("not found");
  });

  it("an in-app notification goes to the owner and nobody else", async () => {
    const doc = await draft(ADA);
    await notifyDocumentEvent(db, { event: "document.completed", doc: { id: doc, title: "pg", ownerId: ADA } });
    const rows = await db.select().from(notifications).where(eq(notifications.documentId, doc));
    expect(rows.map((r) => r.userId)).toEqual([ADA]);
  });
});

describe("send to self", () => {
  it("refuses another address on every role where it is added, and takes the sender's own however it is cased", async () => {
    const doc = await draft(ADA);
    for (const role of ["signer", "approver", "viewer", "cc"] as const)
      await expect(addRecipient(db, doc, { name: "Bob", email: BOB_EMAIL, role }), role).rejects.toThrow(SEND_TO_SELF_REFUSAL);
    const me = await addRecipient(db, doc, { name: "Ada", email: "  ada@playground.TEST ", role: "signer" });
    expect(me.id).toBeTruthy();
    await addRecipient(db, doc, { name: "Ada", email: ADA_EMAIL, role: "cc" });
  });

  it("refuses changing a recipient to another address", async () => {
    const doc = await draft(ADA);
    const me = await addRecipient(db, doc, { name: "Ada", email: ADA_EMAIL, role: "signer" });
    await expect(editRecipient(db, me.id, { email: BOB_EMAIL })).rejects.toThrow(SEND_TO_SELF_REFUSAL);
    // A name change is fine.
    expect((await editRecipient(db, me.id, { name: "Ada L." })).name).toBe("Ada L.");
  });

  it("checks again at send: a recipient that reached the row another way stops the send, and nothing is mailed", async () => {
    const doc = await draft(ADA);
    const me = await addRecipient(db, doc, { name: "Ada", email: ADA_EMAIL, role: "signer" });
    await addField(db, doc, { recipientId: me.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });
    await db.insert(recipients).values({ id: newId("rcp"), documentId: doc, name: "Bob", email: BOB_EMAIL, role: "cc" });
    await expect(sendDocument(db, doc)).rejects.toThrow(SEND_TO_SELF_REFUSAL);
    expect((await getDocument(db, doc))!.status).toBe("draft");
    const mail = await db
      .select()
      .from(jobOutbox)
      .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${doc}`);
    expect(mail).toHaveLength(0);
    // The sender alone: it goes.
    await db.delete(recipients).where(and(eq(recipients.documentId, doc), eq(recipients.email, BOB_EMAIL)));
    await sendDocument(db, doc);
    expect((await getDocument(db, doc))!.status).toBe("pending");
  });

  it("a template's roles bind to the sender only when a document is made from it", async () => {
    const tpl = await draft(ADA, "template");
    // A role on a template is a placeholder that receives nothing.
    await addRecipient(db, tpl, { name: "Client", email: "client@placeholder.test", role: "signer", roleName: "Client" });
    await expect(
      instantiate(db, tpl, { ownerId: ADA, bindings: [{ roleName: "Client", name: "Bob", email: BOB_EMAIL }] }),
    ).rejects.toThrow(SEND_TO_SELF_REFUSAL);
    const { id } = await instantiate(db, tpl, { ownerId: ADA, bindings: [{ roleName: "Client", name: "Ada", email: ADA_EMAIL }] });
    expect((await getDocument(db, id))!.visibility).toBe("private");
  });

  it("over MCP: add_recipient and update_recipient refuse another address in words", async () => {
    const doc = await draft(ADA);
    const add = await callTool(key(ADA), "add_recipient", { document_id: doc, name: "Bob", email: BOB_EMAIL, role: "signer" });
    expect(add.isError).toBe(true);
    expect(text(add)).toContain(SEND_TO_SELF_REFUSAL);
    const me = await addRecipient(db, doc, { name: "Ada", email: ADA_EMAIL, role: "signer" });
    const upd = await callTool(key(ADA), "update_recipient", { recipient_id: me.id, email: BOB_EMAIL });
    expect(upd.isError).toBe(true);
    expect(text(upd)).toContain(SEND_TO_SELF_REFUSAL);
  });

  it("off the playground, any address is a recipient, as before", async () => {
    flags.playground = false;
    const doc = await draft(ADA);
    await addRecipient(db, doc, { name: "Bob", email: BOB_EMAIL, role: "signer" });
  });
});

describe("every other way to mail or reach a third party is off", () => {
  it("delegation: the setting is refused and the hand-over is refused", async () => {
    const doc = await draft(ADA);
    await expect(updateSendSettings(db, doc, { signersMayDelegate: true })).rejects.toThrow(PlaygroundRefusalError);
    await expect(
      delegateCeremony(db, "sgn_any", { name: "Bob", email: BOB_EMAIL, reason: "busy" }, { ip: "203.0.113.1" }),
    ).rejects.toThrow(/turned off on the playground/);
  });

  it("shares, view links and direct links are refused, and one minted before the mode was on resolves to nothing", async () => {
    const doc = await draft(ADA);
    await expect(shareDocument(db, doc, BOB_EMAIL, ADA)).rejects.toThrow(PlaygroundRefusalError);
    await expect(createDocumentLink(db, doc)).rejects.toThrow(PlaygroundRefusalError);
    const tpl = await draft(ADA, "template");
    await addRecipient(db, tpl, { name: "Client", email: "client@placeholder.test", role: "signer", roleName: "Client" });
    await expect(mintDirectLink(db, tpl)).rejects.toThrow(PlaygroundRefusalError);

    flags.playground = false;
    const link = await createDocumentLink(db, doc);
    const { slug } = await mintDirectLink(db, tpl);
    expect(await resolveDocumentLink(db, link.token)).not.toBeNull();
    expect(await resolveSlug(db, slug)).not.toBeNull();
    flags.playground = true;
    expect(await resolveDocumentLink(db, link.token)).toBeNull();
    expect(await resolveSlug(db, slug)).toBeNull();
    const mcp = await callTool(key(ADA), "create_document_link", { document_id: doc });
    expect(mcp.isError).toBe(true);
    expect(text(mcp)).toContain("turned off on the playground");
  });

  it("bulk send is refused", async () => {
    const tpl = await draft(ADA, "template");
    await expect(
      createBulkBatch(db, { templateId: tpl, ownerId: ADA, rows: [{ bindings: [{ roleName: "Client", name: "Ada", email: ADA_EMAIL }] }] }),
    ).rejects.toThrow(/Bulk send is turned off/);
  });

  it("webhooks: none can be registered, and one registered before is never called", async () => {
    await expect(createWebhook(db, { url: "https://hooks.example.com/x", events: ["document.sent"], createdBy: ADA })).rejects.toThrow(
      PlaygroundRefusalError,
    );
    const hookId = newId("wbh");
    await db.insert(webhooks).values({ id: hookId, url: "https://hooks.example.com/x", secret: "x", events: ["document.sent"] });
    try {
      const doc = await draft(ADA);
      await emitWebhookEvent(db, "document.sent", { id: doc, title: "pg", testMode: false, ownerId: ADA, visibility: "private" });
      const jobs = await db
        .select()
        .from(jobOutbox)
        .where(dsql`${jobOutbox.kind} = 'webhook.deliver' and ${jobOutbox.payload}->>'webhookId' = ${hookId}`);
      expect(jobs).toHaveLength(0);
    } finally {
      await db.delete(webhooks).where(eq(webhooks.id, hookId));
    }
  });

  it("invitations are refused, and the signing page is framed by nobody", async () => {
    await expect(createInvite(db, OPERATOR, "stranger@example.org")).rejects.toThrow(/Inviting people is turned off/);
    resetEmbedAllowlistCache();
    expect(await embedAllowedOrigins()).toEqual([]);
  });
});

describe("retention", () => {
  it("deletes what is older than PLAYGROUND_RETENTION_DAYS, rows and bytes, and keeps the rest", async () => {
    const old = await draft(ADA);
    const oldTemplate = await draft(BOB, "template");
    const young = await draft(ADA);
    const me = await addRecipient(db, old, { name: "Ada", email: ADA_EMAIL, role: "signer" });
    await addField(db, old, { recipientId: me.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });
    await sendDocument(db, old);
    await notifyDocumentEvent(db, { event: "recipient.signed", doc: { id: old, title: "pg", ownerId: ADA } });
    const named = (await db.select({ id: notifications.id }).from(notifications).where(eq(notifications.documentId, old))).map((n) => n.id);
    expect(named).toHaveLength(1);
    const now = new Date();
    const fifteenDaysAgo = new Date(now.getTime() - 15 * 86400e3);
    await db.update(documents).set({ createdAt: fifteenDaysAgo }).where(inArray(documents.id, [old, oldTemplate]));
    const sourceKey = (await getDocument(db, old))!.sourceFileKey!;
    expect(await objectExists(sourceKey)).toBe(true);
    await db.insert(aiDailyUsage).values({ userId: ADA, day: utcDay(new Date(now.getTime() - 3 * 86400e3)), calls: 5 });

    flags.playground = false;
    expect(await purgePlaygroundData(db, now)).toEqual({ documents: 0, signatures: 0, aiDays: 0 });
    flags.playground = true;
    const report = await purgePlaygroundData(db, now);
    expect(report.documents).toBeGreaterThanOrEqual(2);
    expect(report.aiDays).toBeGreaterThanOrEqual(1);

    expect(await getDocument(db, old)).toBeNull();
    expect(await getDocument(db, oldTemplate)).toBeNull();
    expect(await getDocument(db, young)).not.toBeNull();
    expect(await objectExists(sourceKey)).toBe(false);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.documentId, old))).toHaveLength(0);
    expect(await db.select().from(recipients).where(eq(recipients.documentId, old))).toHaveLength(0);
    // The invite it mailed and the notification that named it are gone with it.
    expect(
      await db.select().from(jobOutbox).where(dsql`${jobOutbox.payload}->>'documentId' = ${old}`),
    ).toHaveLength(0);
    expect(await db.select().from(notifications).where(inArray(notifications.id, named))).toHaveLength(0);
    expect(await purgePlaygroundData(db, now)).toMatchObject({ documents: 0 });
  });
});

describe("the daily AI allowance", () => {
  const fake = (): LlmClient & { calls: number } => {
    const c = {
      configured: true,
      provider: "fake",
      calls: 0,
      async complete() {
        c.calls++;
        return "{}";
      },
      async completeDetailed() {
        c.calls++;
        return { text: "{}" } as never;
      },
    };
    return c;
  };
  const request = { system: "s", user: "u", tier: "fast" as const, maxTokens: 8 };

  beforeEach(async () => {
    await db.delete(aiDailyUsage).where(inArray(aiDailyUsage.userId, ALL_IDS));
  });

  it("counts each call per person per UTC day and refuses past the limit, before the call goes out", async () => {
    const client = fake();
    const ada3 = meteredLlmClient(client, ADA, db);
    for (let i = 0; i < 3; i++) await ada3.complete(request);
    await expect(ada3.complete(request)).rejects.toThrow(AiDailyLimitError);
    await expect(ada3.completeDetailed(request)).rejects.toThrow(/today's 3 AI calls/);
    expect(client.calls).toBe(3);
    // Another person has their own allowance.
    await meteredLlmClient(client, BOB, db).complete(request);
    expect(client.calls).toBe(4);
    const [row] = await db.select().from(aiDailyUsage).where(eq(aiDailyUsage.userId, ADA));
    expect(row).toMatchObject({ calls: 3, day: utcDay(new Date()) });
  });

  it("a new UTC day is a new allowance", async () => {
    const late = new Date("2026-11-04T23:59:00Z");
    for (let i = 0; i < 3; i++) await consumeAiCall(db, ADA, late);
    await expect(consumeAiCall(db, ADA, late)).rejects.toThrow(AiDailyLimitError);
    await consumeAiCall(db, ADA, new Date("2026-11-05T00:00:30Z"));
  });

  it("two calls at once cannot both take the last one", async () => {
    flags.aiLimit = 1;
    const results = await Promise.allSettled([consumeAiCall(db, ADA), consumeAiCall(db, ADA), consumeAiCall(db, ADA)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("off the playground nothing is counted", async () => {
    flags.playground = false;
    const client = fake();
    for (let i = 0; i < 5; i++) await meteredLlmClient(client, ADA, db).complete(request);
    expect(client.calls).toBe(5);
    expect(await db.select().from(aiDailyUsage).where(eq(aiDailyUsage.userId, ADA))).toHaveLength(0);
  });
});

describe("the daily upload and send caps", () => {
  const usage = (userId: string, kind: "uploads" | "sends") =>
    db.select().from(playgroundDailyUsage).where(and(eq(playgroundDailyUsage.userId, userId), eq(playgroundDailyUsage.kind, kind)));
  const sendable = async (owner: string): Promise<string> => {
    const doc = await draft(owner);
    const email = owner === ADA ? ADA_EMAIL : BOB_EMAIL;
    const me = await addRecipient(db, doc, { name: "Me", email, role: "signer" });
    await addField(db, doc, { recipientId: me.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 });
    return doc;
  };

  beforeEach(async () => {
    await db.delete(playgroundDailyUsage).where(inArray(playgroundDailyUsage.userId, ALL_IDS));
  });

  it("uploads: refuses past the limit in words, per person, and a template counts like a document", async () => {
    flags.uploadLimit = 2;
    const before = (await db.select().from(documents).where(eq(documents.ownerId, ADA))).length;
    await draft(ADA);
    await draft(ADA, "template");
    await expect(draft(ADA)).rejects.toThrow(PlaygroundDailyLimitError);
    await expect(draft(ADA)).rejects.toThrow(allowanceMessage("uploads", 2));
    await expect(draft(ADA)).rejects.toBeInstanceOf(PlaygroundRefusalError);
    await draft(BOB);
    expect((await usage(ADA, "uploads"))[0]).toMatchObject({ count: 2, day: utcDay(new Date()) });
    expect(await db.select().from(documents).where(eq(documents.ownerId, ADA))).toHaveLength(before + 2);
  });

  it("uploads: over MCP, create_document refuses in words and stores nothing", async () => {
    flags.uploadLimit = 1;
    const before = (await db.select().from(documents).where(eq(documents.ownerId, ADA))).length;
    const args = { title: "mcp pg", pdf_base64: (await pdfBytes()).toString("base64") };
    expect((await callTool(key(ADA), "create_document", args)).isError).toBeFalsy();
    const refused = await callTool(key(ADA), "create_document", args);
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain(allowanceMessage("uploads", 1));
    expect(await db.select().from(documents).where(eq(documents.ownerId, ADA))).toHaveLength(before + 1);
  });

  it("uploads: a file that is not a PDF costs nothing, and zero turns uploading off", async () => {
    flags.uploadLimit = 1;
    await expect(createDocument(db, { ownerId: ADA, title: "junk", pdf: { bytes: Buffer.from("not a pdf"), filename: "x.pdf" } })).rejects.toThrow();
    expect(await usage(ADA, "uploads")).toHaveLength(0);
    await draft(ADA);
    flags.uploadLimit = 0;
    await expect(draft(BOB)).rejects.toThrow("Uploading PDFs is turned off on the playground.");
  });

  it("sends: refuses past the limit, leaves the draft a draft, and counts only a send that went", async () => {
    flags.sendLimit = 1;
    const first = await sendable(ADA);
    const second = await sendable(ADA);
    const unsendable = await draft(ADA);
    await expect(sendDocument(db, unsendable)).rejects.toThrow(/at least one signer/);
    expect(await usage(ADA, "sends")).toHaveLength(0);
    await sendDocument(db, first);
    await expect(sendDocument(db, second)).rejects.toThrow(PlaygroundDailyLimitError);
    await expect(sendDocument(db, second)).rejects.toThrow(allowanceMessage("sends", 1));
    expect((await getDocument(db, second))!.status).toBe("draft");
    expect((await getDocument(db, first))!.status).toBe("pending");
    expect((await usage(ADA, "sends"))[0]!.count).toBe(1);
    await sendDocument(db, await sendable(BOB));
  });

  it("sends: over MCP, send_document refuses in words", async () => {
    flags.sendLimit = 1;
    const first = await sendable(ADA);
    const second = await sendable(ADA);
    expect((await callTool(key(ADA), "send_document", { document_id: first })).isError).toBeFalsy();
    const refused = await callTool(key(ADA), "send_document", { document_id: second });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain(allowanceMessage("sends", 1));
    expect((await getDocument(db, second))!.status).toBe("draft");
  });

  it("a new UTC day is a new allowance, and two takes at once cannot both have the last one", async () => {
    flags.uploadLimit = 1;
    const late = new Date("2026-11-04T23:59:00Z");
    await takePlaygroundAllowance(db, "uploads", ADA, late);
    await expect(takePlaygroundAllowance(db, "uploads", ADA, late)).rejects.toThrow(PlaygroundDailyLimitError);
    await takePlaygroundAllowance(db, "uploads", ADA, new Date("2026-11-05T00:00:30Z"));
    flags.sendLimit = 1;
    const results = await Promise.allSettled([1, 2, 3].map(() => takePlaygroundAllowance(db, "sends", BOB)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("work for nobody has no allowance, and off the playground nothing is counted or refused", async () => {
    await expect(takePlaygroundAllowance(db, "uploads", null)).rejects.toThrow(PlaygroundDailyLimitError);
    flags.playground = false;
    flags.uploadLimit = 0;
    await draft(ADA);
    await takePlaygroundAllowance(db, "sends", null);
    expect(await db.select().from(playgroundDailyUsage).where(inArray(playgroundDailyUsage.userId, ALL_IDS))).toHaveLength(0);
  });

  it("the retention sweep forgets days before yesterday and keeps today's", async () => {
    const now = new Date();
    await takePlaygroundAllowance(db, "uploads", ADA, new Date(now.getTime() - 3 * 86400e3));
    await takePlaygroundAllowance(db, "sends", ADA, now);
    await purgePlaygroundData(db, now);
    const rows = await db.select().from(playgroundDailyUsage).where(eq(playgroundDailyUsage.userId, ADA));
    expect(rows.map((r) => r.kind)).toEqual(["sends"]);
  });
});

describe("the public sealed-PDF address", () => {
  async function sealed(): Promise<{ id: string; vtoken: string }> {
    const id = await draft(ADA);
    const vtoken = await ensureVerificationToken(db, id);
    const fileKey = `artifacts/${id}-1.pdf`;
    await putObject(fileKey, await pdfBytes());
    await db.insert(artifactRevisions).values({ id: newId("art"), documentId: id, revision: 1, kind: "sealed", sha256: "0".repeat(64), fileKey });
    return { id, vtoken };
  }
  const get = (vtoken: string) => publicArtifact(new Request(`https://pg.test/verify/${vtoken}/artifact`), { params: Promise.resolve({ vtoken }) });

  it("serves the sealed PDF elsewhere, and on the playground serves nobody, token or no token", async () => {
    const { vtoken } = await sealed();
    flags.playground = false;
    const open = await get(vtoken);
    expect(open.status).toBe(200);
    expect(open.headers.get("content-type")).toBe("application/pdf");
    flags.playground = true;
    const shut = await get(vtoken);
    expect(shut.status).toBe(404);
    expect(await shut.json()).toEqual({ error: PUBLIC_ARTIFACT_REFUSAL });
    expect((await get("no-such-token")).status).toBe(404);
  });

  it("verification itself keeps working: the same token still resolves to its record, revisions and all", async () => {
    const { vtoken } = await sealed();
    const view = await loadVerifyView(db, vtoken, {});
    expect(view).not.toBeNull();
    expect(view!.revisions.map((r) => r.revision)).toEqual([1]);
  });

  it("over MCP, the artifact link is the owner's own download, never the public address", async () => {
    const { id, vtoken } = await sealed();
    const links = JSON.parse(text(await callTool(key(ADA), "get_document_links", { document_id: id })));
    expect(links.artifactUrl).toMatch(new RegExp(`/api/documents/${id}/artifact$`));
    expect(links.artifactUrl).not.toContain(vtoken);
    expect(links.verifyUrl).toContain(vtoken);
  });
});
