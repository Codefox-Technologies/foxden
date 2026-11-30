import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql as dsql } from "drizzle-orm";
import { GET as mcpGET, POST as mcpPOST } from "@/app/api/mcp/route";
import { createApiKey, verifyBearer, type ApiKeyRow } from "@/lib/api/keys";
import { appendEvent, chainHead } from "@/lib/audit/log";
import {
  acceptConsent,
  completeCeremony,
  insertField,
  loadCeremony,
  recordViewed,
} from "@/lib/ceremony/actions";
import { db } from "@/lib/db/client";
import { accessLog, apiKeys, documents, fields as fieldsTable, instanceSettings, jobOutbox, recipients, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { editRecipient } from "@/lib/documents/recipients";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, getDocument, sendDocument } from "@/lib/documents/service";
import { templatize, updateTemplateRole } from "@/lib/documents/templates";
import { newId } from "@/lib/ids";
import { runTerminalSeal, runTimestamp } from "@/lib/seal/pipeline";
import { getInstanceSettings } from "@/lib/settings";
import { startMockTsa } from "@/lib/test/mock-tsa";
import { callTool } from "./tools";

/**
 * The MCP tools against seeded data: a document driven to sealed through
 * the REAL ceremony + seal pipeline (mock TSA — no external network), a
 * template made via templatize, and a create→send flow that walks a real
 * draft to pending. Plus the /api/mcp transport posture (csk_ bearer, 401,
 * 202 notifications, GET 405) via the route handlers directly.
 */

const meta = { ip: "203.0.113.9", userAgent: "vitest-mcp" };

/** 1×1 red PNG — insertField embeds signature images for real. */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const MARK = `mcp${Date.now()}`;
const DEFAULT_TSA_URLS = ["http://timestamp.digicert.com", "https://timestamp.sectigo.com"];

let tsa: Awaited<ReturnType<typeof startMockTsa>>;
let key: ApiKeyRow;
let apiKeyPlaintext: string;
let userId: string;

let sealedId: string; // completed + sealed + timestamped
let draftId: string; // plain draft (unsealed)
let testModeId: string; // test-mode document
let templateId: string; // template with a signer role and a cc role

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function setTsaUrls(urls: string[]): Promise<void> {
  await getInstanceSettings(db); // self-seeds the row
  await db.update(instanceSettings).set({ tsaUrls: urls }).where(eq(instanceSettings.id, "default"));
}

async function makeDoc(title: string, opts: { testMode?: boolean } = {}): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: userId, // the MCP toolset is owner-scoped: an unowned seed is invisible
    title,
    pdf: { bytes: await pdfBytes(), filename: "mcp.pdf" },
  });
  if (opts.testMode) await db.update(documents).set({ testMode: true }).where(eq(documents.id, id));
  return id;
}

beforeAll(async () => {
  tsa = await startMockTsa();
  await setTsaUrls([tsa.url]);

  userId = newId("usr");
  await db.insert(users).values({
    id: userId,
    email: `mcp-${userId}@test.local`,
    name: "MCP Suite",
    passwordHash: "x",
  });
  ({ key: apiKeyPlaintext } = await createApiKey(db, { label: "mcp-int", createdBy: userId }));
  const verified = await verifyBearer(db, apiKeyPlaintext);
  if (!verified.ok) throw new Error(`freshly minted key did not verify: ${verified.reason}`);
  key = verified.row;

  // A sealed document: real ceremony to completed, then the real pipeline.
  sealedId = await makeDoc(`Sealed NDA ${MARK}`);
  const ada = await addRecipient(db, sealedId, {
    name: "Ada",
    email: `ada-${sealedId}@test.local`,
    role: "signer",
  });
  const sig = await addField(db, sealedId, {
    recipientId: ada.id,
    type: "signature",
    page: 1,
    x: 0.1,
    y: 0.1,
    w: 0.25,
    h: 0.05,
    required: true,
  });
  await sendDocument(db, sealedId);
  const token = ada.signingToken!;
  await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  await insertField(db, token, { fieldId: sig.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, token, meta);
  await runTerminalSeal(db, sealedId);
  await runTimestamp(db, sealedId, { attempts: 1, maxAttempts: 11 });

  draftId = await makeDoc(`Draft Memo ${MARK}`);
  testModeId = await makeDoc(`Test Rehearsal ${MARK}`, { testMode: true });

  // A template via templatize, its roles then named by the sender (templatize calls them "Signer" and "CC").
  const sourceId = await makeDoc(`Template Source ${MARK}`);
  const client = await addRecipient(db, sourceId, {
    name: "Client",
    email: `client-${sourceId}@test.local`,
    role: "signer",
  });
  await addRecipient(db, sourceId, {
    name: "Observer",
    email: `observer-${sourceId}@test.local`,
    role: "cc",
  });
  await addField(db, sourceId, {
    recipientId: client.id,
    type: "signature",
    page: 1,
    x: 0.1,
    y: 0.2,
    w: 0.25,
    h: 0.05,
    required: true,
  });
  ({ templateId } = await templatize(db, sourceId, { title: `Engagement Letter ${MARK}` }));
  await updateTemplateRole(db, templateId, { roleName: "Signer" }, { newRoleName: "Client" });
  await updateTemplateRole(db, templateId, { roleName: "CC" }, { newRoleName: "Observer" });
});

// Leave `users` as found (the auth suite bootstraps against an empty table)
// and restore the TSA settings row for the pipeline suite.
afterAll(async () => {
  await setTsaUrls(DEFAULT_TSA_URLS);
  await tsa.close();
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, userId));
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, userId));
  await db.delete(users).where(eq(users.id, userId));
});

function payloadOf(result: { content: { text: string }[]; isError?: boolean }): Record<string, unknown> {
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}

describe("search_documents", () => {
  it("substring-matches titles, hides test mode by default, never lists templates", async () => {
    const res = payloadOf(await callTool(key, "search_documents", { query: MARK }));
    const docs = res.documents as { id: string; title: string; status: string; createdAt: string }[];
    const ids = docs.map((d) => d.id);
    expect(ids).toContain(sealedId);
    expect(ids).toContain(draftId);
    expect(ids).not.toContain(testModeId); // include_test defaults false
    expect(ids).not.toContain(templateId); // templates live in list_templates
    const sealed = docs.find((d) => d.id === sealedId)!;
    expect(sealed).toMatchObject({ title: `Sealed NDA ${MARK}`, status: "completed" });
    expect(sealed.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Case-insensitive substring.
    const upper = payloadOf(await callTool(key, "search_documents", { query: MARK.toUpperCase() }));
    expect((upper.documents as { id: string }[]).map((d) => d.id)).toContain(sealedId);
  });

  it("include_test=true surfaces test-mode documents, flagged", async () => {
    const res = payloadOf(
      await callTool(key, "search_documents", { query: MARK, include_test: true }),
    );
    const docs = res.documents as { id: string; testMode?: boolean }[];
    expect(docs.map((d) => d.id)).toContain(testModeId);
    expect(docs.find((d) => d.id === testModeId)?.testMode).toBe(true);
  });

  it("filters by status; an unknown status is an isError result", async () => {
    const drafts = payloadOf(
      await callTool(key, "search_documents", { query: MARK, status: "draft" }),
    );
    const ids = (drafts.documents as { id: string }[]).map((d) => d.id);
    expect(ids).toContain(draftId);
    expect(ids).not.toContain(sealedId);

    const bad = await callTool(key, "search_documents", { status: "signed" });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain("draft");
  });

  it("pages with limit + nextCursor: every match once, nextCursor absent on the last page", async () => {
    const all = payloadOf(await callTool(key, "search_documents", { query: MARK, include_test: true }));
    const allIds = (all.documents as { id: string }[]).map((d) => d.id);
    expect(allIds.length).toBeGreaterThanOrEqual(3);
    expect(all.nextCursor).toBeUndefined();

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = payloadOf(
        await callTool(key, "search_documents", { query: MARK, include_test: true, limit: 1, cursor }),
      );
      const docs = page.documents as { id: string }[];
      expect(docs).toHaveLength(1);
      if (pages === 0) expect(page.total).toBe(allIds.length);
      seen.push(docs[0]!.id);
      cursor = page.nextCursor as string | undefined;
      expect(page.truncated).toBe(cursor ? true : undefined);
      pages++;
    } while (cursor && pages < 50);
    expect(seen).toEqual(allIds);
  });

  it("refuses an out-of-range or wrong-typed limit and a cursor it never issued", async () => {
    for (const limit of [0, 101, 2.5, "10"]) {
      const res = await callTool(key, "search_documents", { limit });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain("limit");
    }
    const res = await callTool(key, "search_documents", { cursor: "not-a-cursor" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("cursor");
  });
});

describe("get_document", () => {
  it("returns status, recipient timeline, revision hashes, timestamp status, audit summary", async () => {
    const res = payloadOf(await callTool(key, "get_document", { document_id: sealedId }));
    expect(res.id).toBe(sealedId);
    expect(res.status).toBe("completed");

    const [ada] = res.recipients as {
      name: string;
      email: string;
      sentAt: string | null;
      viewedAt: string | null;
      completedAt: string | null;
    }[];
    expect(ada.name).toBe("Ada");
    expect(ada.sentAt).toMatch(/^\d{4}/);
    expect(ada.viewedAt).toMatch(/^\d{4}/);
    expect(ada.completedAt).toMatch(/^\d{4}/);

    const revisions = res.revisions as { revision: number; kind: string; sha256: string }[];
    expect(revisions.map((r) => [r.revision, r.kind])).toEqual([
      [1, "sealed"],
      [2, "timestamped"],
    ]);
    for (const r of revisions) expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(res.timestampStatus).toBe("timestamped");

    const head = (await chainHead(db, sealedId))!;
    expect(res.audit).toEqual({ eventCount: head.seq, headHash: head.eventHash });
    expect(res.verifyUrl).toContain("/verify/");
  });

  it("lists the placed fields with the ids remove_field takes", async () => {
    const draft = await makeDoc(`Field Listing ${MARK}`);
    const signer = await addRecipient(db, draft, { name: "Fi", email: `fi-${draft}@test.local`, role: "signer" });
    const placed = await addField(db, draft, {
      recipientId: signer.id,
      type: "text",
      page: 1,
      x: 0.2,
      y: 0.3,
      w: 0.2,
      h: 0.04,
      label: "Company",
    });
    const res = payloadOf(await callTool(key, "get_document", { document_id: draft }));
    expect(res.fields).toEqual([
      expect.objectContaining({
        id: placed.id,
        recipientId: signer.id,
        type: "text",
        page: 1,
        x: 0.2,
        y: 0.3,
        w: 0.2,
        h: 0.04,
        label: "Company",
      }),
    ]);
    // The listed id is the one remove_field accepts.
    expect((await callTool(key, "remove_field", { field_id: placed.id })).isError).toBeUndefined();
    expect(payloadOf(await callTool(key, "get_document", { document_id: draft })).fields).toEqual([]);

    // A sealed document lists its signed field too, owned by its signer.
    const sealed = payloadOf(await callTool(key, "get_document", { document_id: sealedId }));
    const [ada] = sealed.recipients as { id: string }[];
    expect(sealed.fields).toEqual([expect.objectContaining({ type: "signature", recipientId: ada.id })]);
  });

  it("unknown id → isError result", async () => {
    const res = await callTool(key, "get_document", { document_id: "doc_missing" });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("doc_missing");
  });
});

describe("get_document_links", () => {
  it("returns verify + artifact + certificate capability URLs for a sealed document", async () => {
    const res = payloadOf(await callTool(key, "get_document_links", { document_id: sealedId }));
    const [doc] = await db.select().from(documents).where(eq(documents.id, sealedId));
    const base = `http://localhost:3000/verify/${doc.verificationToken}`;
    expect(res).toEqual({
      verifyUrl: base,
      artifactUrl: `${base}/artifact`,
      certificateUrl: `${base}/certificate`,
    });
  });

  it("an unsealed document is an isError result, not a broken link", async () => {
    const res = await callTool(key, "get_document_links", { document_id: draftId });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/seal/i);
  });
});

describe("download_document", () => {
  it("attaches the sealed PDF, logs the download, and links the artifact", async () => {
    const res = await callTool(key, "download_document", { document_id: sealedId });
    expect(res.isError).toBeUndefined();
    const meta = res.structuredContent as { file: string; mimeType: string; bytes: number; inline: boolean; url: string };
    expect(meta).toMatchObject({ file: "signed", mimeType: "application/pdf", inline: true });
    expect(meta.url).toMatch(/\/verify\/.+\/artifact$/);
    const pdf = Buffer.from(res.attachments![0]!.resource.blob, "base64");
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBe(meta.bytes);
    const logged = await db.select().from(accessLog).where(eq(accessLog.documentId, sealedId));
    expect(logged.some((row) => row.type === "downloaded")).toBe(true);
  });

  it("gives the original upload of an unsealed draft, and refuses its signed PDF readably", async () => {
    const original = await callTool(key, "download_document", { document_id: draftId, file: "original" });
    expect(original.isError).toBeUndefined();
    expect(Buffer.from(original.attachments![0]!.resource.blob, "base64").subarray(0, 5).toString()).toBe("%PDF-");
    const signed = await callTool(key, "download_document", { document_id: draftId });
    expect(signed.isError).toBe(true);
    expect(signed.content[0].text).toMatch(/not sealed/);
  });

  it("is a not-found for a document the key's owner does not own, like every document tool", async () => {
    const res = await callTool(key, "download_document", { document_id: "doc_nobody" });
    expect(res.isError).toBe(true);
    expect(res.attachments).toBeUndefined();
  });
});

describe("list_templates", () => {
  it("lists id/title/roles — signer and cc placeholders both bindable", async () => {
    const res = payloadOf(await callTool(key, "list_templates", {}));
    const templates = res.templates as {
      id: string;
      title: string;
      roles: { role: string; type: string }[];
    }[];
    const t = templates.find((x) => x.id === templateId)!;
    expect(t.title).toBe(`Engagement Letter ${MARK}`);
    expect(t.roles).toEqual([
      { role: "Client", type: "signer" },
      { role: "Observer", type: "cc" },
    ]);
    expect(res.total).toBe(templates.length);
    expect(res.nextOffset).toBeUndefined();
  });

  it("pages by limit + offset; nextOffset is absent on the last page", async () => {
    const extra = await makeDoc(`Second Template ${MARK}`);
    await db.update(documents).set({ kind: "template" }).where(eq(documents.id, extra));
    const first = payloadOf(await callTool(key, "list_templates", { limit: 1 }));
    const total = first.total as number;
    expect(total).toBeGreaterThanOrEqual(2);
    expect(first.templates).toHaveLength(1);
    expect(first.nextOffset).toBe(1);
    const last = payloadOf(await callTool(key, "list_templates", { limit: 1, offset: total - 1 }));
    expect(last.templates).toHaveLength(1);
    expect(last.nextOffset).toBeUndefined();
    expect((await callTool(key, "list_templates", { limit: 500 })).isError).toBe(true);
  });
});

describe("create_document_from_template → send_document", () => {
  it("drives a real draft → pending: instantiate binds roles, send invites the signer", async () => {
    const created = payloadOf(
      await callTool(key, "create_document_from_template", {
        template_id: templateId,
        title: `Signed Engagement ${MARK}`,
        roles: [
          { role: "Client", name: "Cleo Client", email: `cleo-${MARK}@test.local` },
          { role: "Observer", name: "Oz Observer", email: `oz-${MARK}@test.local` },
        ],
      }),
    );
    const createdId = created.id as string;
    expect(createdId).toMatch(/^doc_/);
    expect(created.status).toBe("draft");
    expect(created.title).toBe(`Signed Engagement ${MARK}`);
    expect(created.testMode).toBe(false);
    const recipients = created.recipients as { name: string; email: string; role: string }[];
    expect(recipients).toHaveLength(2);
    expect(recipients.map((r) => r.email)).toEqual(
      expect.arrayContaining([`cleo-${MARK}@test.local`, `oz-${MARK}@test.local`]),
    );

    const sent = payloadOf(await callTool(key, "send_document", { document_id: createdId }));
    // The int env runs EMAIL_BACKEND=none, as a fresh `foxden init` does.
    expect(sent).toMatchObject({ status: "pending", emailed: false });
    expect(sent.mailOff).toContain("foxden email");
    expect(sent.id).toBe(createdId);
    expect(sent.status).toBe("pending");
    expect((await getDocument(db, createdId))!.status).toBe("pending");
    const invites = await db
      .select()
      .from(jobOutbox)
      .where(
        dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${createdId}`,
      );
    expect(invites).toHaveLength(1); // the signer; the CC waits for completion
    expect(JSON.stringify(invites[0].payload)).toContain(`cleo-${MARK}@test.local`);

    // A second send is an isError result — pending is not a draft.
    const again = await callTool(key, "send_document", { document_id: createdId });
    expect(again.isError).toBe(true);
    expect(again.content[0].text).toContain("pending");
  });

  it("test_mode=true marks the created draft; an unbound role is an isError result", async () => {
    const created = payloadOf(
      await callTool(key, "create_document_from_template", {
        template_id: templateId,
        title: `Test-mode Engagement ${MARK}`,
        test_mode: true,
        roles: [
          { role: "Client", name: "Terry Test", email: `terry-${MARK}@test.local` },
          { role: "Observer", name: "Olga Observer", email: `olga-${MARK}@test.local` },
        ],
      }),
    );
    expect(created.testMode).toBe(true);
    const [row] = await db.select().from(documents).where(eq(documents.id, created.id as string));
    expect(row.testMode).toBe(true);

    const missing = await callTool(key, "create_document_from_template", {
      template_id: templateId,
      roles: [{ role: "Client", name: "Solo", email: `solo-${MARK}@test.local` }],
    });
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain("Observer");
  });

  it("a non-template id is an isError result", async () => {
    const res = await callTool(key, "create_document_from_template", {
      template_id: draftId,
      roles: [{ role: "Client", name: "N", email: `n-${MARK}@test.local` }],
    });
    expect(res.isError).toBe(true);
  });
});

describe("pending_actions → remind_recipient", () => {
  let pendingId: string;
  let signerId: string;

  beforeAll(async () => {
    // A real pending document waiting on one invited, un-signed signer.
    pendingId = await makeDoc(`Pending Chase ${MARK}`);
    const bo = await addRecipient(db, pendingId, {
      name: "Bo",
      email: `bo-${pendingId}@test.local`,
      role: "signer",
    });
    signerId = bo.id;
    await addField(db, pendingId, {
      recipientId: bo.id,
      type: "signature",
      page: 1,
      x: 0.1,
      y: 0.1,
      w: 0.25,
      h: 0.05,
      required: true,
    });
    await sendDocument(db, pendingId);
  });

  it("pending_actions surfaces the blocking signer with wait + reminder count", async () => {
    const res = payloadOf(await callTool(key, "pending_actions", {}));
    const pending = res.pending as Array<Record<string, unknown>>;
    const mine = pending.find((d) => d.id === pendingId);
    expect(mine).toBeTruthy();
    const waitingOn = mine!.waitingOn as Array<Record<string, unknown>>;
    expect(waitingOn).toHaveLength(1);
    expect(waitingOn[0]).toMatchObject({
      recipientId: signerId,
      email: `bo-${pendingId}@test.local`,
      reminderCount: 0,
      opened: false,
    });
    expect(typeof waitingOn[0].waitingDays).toBe("number");
    // The delivery half (field report #2). The int env has no mail backend, so
    // the queued invite will never leave: a concern from the start.
    expect(waitingOn[0].mail).toMatchObject({ state: "suppressed", reason: "mail_off" });
    expect(res.deliveryConcerns).toBeGreaterThan(0);
    // A completed+sealed document is not pending and must not appear.
    expect(pending.some((d) => d.id === sealedId)).toBe(false);
  });

  it("pending_actions pages by offset; nextOffset is absent on the last page", async () => {
    const first = payloadOf(await callTool(key, "pending_actions", { limit: 1 }));
    const total = first.total as number;
    expect(total).toBeGreaterThanOrEqual(1);
    expect(first.pending).toHaveLength(1);
    expect(first.nextOffset).toBe(total > 1 ? 1 : undefined);

    const last = payloadOf(await callTool(key, "pending_actions", { limit: 1, offset: total - 1 }));
    expect(last.pending).toHaveLength(1);
    expect(last.nextOffset).toBeUndefined();
    expect(last.truncated).toBeUndefined();

    const past = payloadOf(await callTool(key, "pending_actions", { offset: total }));
    expect(past.pending).toEqual([]);

    const bad = await callTool(key, "pending_actions", { offset: -1 });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain("offset");
  });

  it("remind_recipient counts the nudge and, with mail off, says nobody was emailed", async () => {
    const res = payloadOf(
      await callTool(key, "remind_recipient", {
        document_id: pendingId,
        recipient_id: signerId,
      }),
    );
    expect(res).toMatchObject({ documentId: pendingId, recipientId: signerId, reminded: false, emailed: false });
    expect(res.mailOff).toContain("foxden email");
    expect(res.reminderCount).toBe(1);
    expect(res.lastRemindedAt).toBeTruthy();

    // The bump is visible on the next triage read.
    const after = payloadOf(await callTool(key, "pending_actions", {}));
    const mine = (after.pending as Array<Record<string, unknown>>).find((d) => d.id === pendingId)!;
    const blocker = (mine.waitingOn as Array<Record<string, unknown>>)[0];
    expect(blocker.reminderCount).toBe(1);
    expect(blocker.mail).toMatchObject({ state: "suppressed", reason: "mail_off", needsAttention: true });
    expect(after.mailOff).toContain("foxden email");

    // get_document tells the same story per recipient.
    const doc = payloadOf(await callTool(key, "get_document", { document_id: pendingId }));
    const row = (doc.recipients as Array<{ id: string; mail?: { summary: string } }>).find((r) => r.id === signerId)!;
    expect(row.mail?.summary).toBe("Not emailed: mail was off when this went out");
  });

  it("a suppressed invite is a delivery concern, named on the blocker", async () => {
    const quietId = await makeDoc(`Quiet Invite ${MARK}`, { testMode: true });
    const zed = await addRecipient(db, quietId, {
      name: "Zed",
      email: `zed-${quietId}@test.local`,
      role: "signer",
    });
    await addField(db, quietId, {
      recipientId: zed.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05,
      required: true,
    });
    await sendDocument(db, quietId);
    // What the send job appends when the test-mode gate holds mail back.
    await appendEvent(db, {
      documentId: quietId,
      type: "email_suppressed",
      payload: { recipientId: zed.id, emailType: "invite", reason: "test_mode" },
    });

    const res = payloadOf(await callTool(key, "pending_actions", { include_test: true }));
    const mine = (res.pending as Array<Record<string, unknown>>).find((d) => d.id === quietId)!;
    const blocker = (mine.waitingOn as Array<Record<string, unknown>>)[0];
    expect(blocker.mail).toMatchObject({
      state: "suppressed",
      reason: "test_mode",
      needsAttention: true,
    });
    expect(String((blocker.mail as Record<string, unknown>).summary)).toContain("test mode");
    expect(res.deliveryConcerns as number).toBeGreaterThanOrEqual(1);
  });

  it("remind_recipient refuses a recipient that is not on the document", async () => {
    const bad = await callTool(key, "remind_recipient", {
      document_id: pendingId,
      recipient_id: "rcp_nope",
    });
    expect(bad.isError).toBe(true);
    // A draft (not pending) is refused by the underlying service.
    const onDraft = await callTool(key, "remind_recipient", {
      document_id: draftId,
      recipient_id: signerId,
    });
    expect(onDraft.isError).toBe(true);
  });
});

describe("create_document → add_recipient → place_field → send_document", () => {
  it("drives a whole envelope from an uploaded PDF, with no REST call", async () => {
    const created = payloadOf(
      await callTool(key, "create_document", {
        title: `Agent NDA ${MARK}`,
        pdf_base64: (await pdfBytes()).toString("base64"),
        filename: "agent-nda.pdf",
      }),
    );
    const docId = created.id as string;
    expect(created).toMatchObject({ status: "draft", testMode: false, pageCount: 1 });

    const signer = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: docId,
        name: "Counterparty",
        email: `cp-${MARK}@test.local`,
        role: "signer",
      }),
    );
    const observer = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: docId,
        name: "Observer",
        email: `obs-${MARK}@test.local`,
        role: "cc",
      }),
    );
    expect(observer.role).toBe("cc");

    // A signature the counterparty draws, and a required text box they fill —
    // the live envelope's shape.
    const sig = payloadOf(
      await callTool(key, "place_field", {
        document_id: docId,
        recipient_id: signer.recipientId,
        type: "signature",
        page: 1,
        x: 0.1, y: 0.7, w: 0.3, h: 0.06,
        required: true,
      }),
    );
    expect(sig).toMatchObject({ documentId: docId, type: "signature", required: true });
    payloadOf(
      await callTool(key, "place_field", {
        document_id: docId,
        recipient_id: signer.recipientId,
        type: "text",
        page: 1,
        x: 0.1, y: 0.8, w: 0.3, h: 0.04,
        required: true,
        label: "Company name",
      }),
    );

    const sent = payloadOf(await callTool(key, "send_document", { document_id: docId }));
    expect(sent).toMatchObject({ id: docId, status: "pending" });

    const detail = payloadOf(await callTool(key, "get_document", { document_id: docId }));
    expect((detail.recipients as unknown[]).length).toBe(2);
    expect(detail.pageCount).toBe(1);
  });

  it("refuses bad geometry, a field on a cc, and a non-draft — as readable errors", async () => {
    const created = payloadOf(
      await callTool(key, "create_document", {
        title: `Agent Refusals ${MARK}`,
        pdf_base64: (await pdfBytes()).toString("base64"),
      }),
    );
    const docId = created.id as string;
    const signer = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: docId, name: "S", email: `s-${MARK}@test.local`,
      }),
    );
    const cc = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: docId, name: "C", email: `c-${MARK}@test.local`, role: "cc",
      }),
    );

    const offPage = await callTool(key, "place_field", {
      document_id: docId, recipient_id: signer.recipientId,
      type: "signature", page: 1, x: 0.9, y: 0.1, w: 0.3, h: 0.05,
    });
    expect(offPage.isError).toBe(true);
    expect(offPage.content[0].text).toContain("out of page bounds");

    const badPage = await callTool(key, "place_field", {
      document_id: docId, recipient_id: signer.recipientId,
      type: "signature", page: 9, x: 0.1, y: 0.1, w: 0.2, h: 0.05,
    });
    expect(badPage.isError).toBe(true);

    const onCc = await callTool(key, "place_field", {
      document_id: docId, recipient_id: cc.recipientId,
      type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05,
    });
    expect(onCc.isError).toBe(true);
    expect(onCc.content[0].text).toContain("signer");

    // Choice fields: options ride place_field and update_field.
    const dd = payloadOf(
      await callTool(key, "place_field", {
        document_id: docId, recipient_id: signer.recipientId,
        type: "dropdown", page: 1, x: 0.1, y: 0.4, w: 0.2, h: 0.04, options: ["Net 30", "Net 60"],
      }),
    );
    expect(dd.type).toBe("dropdown");
    const noOptions = await callTool(key, "place_field", {
      document_id: docId, recipient_id: signer.recipientId,
      type: "radio", page: 1, x: 0.1, y: 0.5, w: 0.2, h: 0.09,
    });
    expect(noOptions.isError).toBe(true);
    expect(noOptions.content[0].text).toMatch(/options/);
    const malformed = await callTool(key, "place_field", {
      document_id: docId, recipient_id: signer.recipientId,
      type: "radio", page: 1, x: 0.1, y: 0.5, w: 0.2, h: 0.09, options: "Net 30",
    });
    expect(malformed.isError).toBe(true);
    const edited = payloadOf(
      await callTool(key, "update_field", { field_id: dd.fieldId, options: ["Net 30", "Net 60", "Net 90"] }),
    );
    expect((edited.field as { options: string[] }).options).toEqual(["Net 30", "Net 60", "Net 90"]);
    const dupes = await callTool(key, "update_field", { field_id: dd.fieldId, options: ["a", "a"] });
    expect(dupes.isError).toBe(true);
    expect(dupes.content[0].text).toMatch(/listed twice/);

    // A sent document is frozen: recipients and fields are draft-only.
    payloadOf(
      await callTool(key, "place_field", {
        document_id: docId, recipient_id: signer.recipientId,
        type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true,
      }),
    );
    payloadOf(await callTool(key, "send_document", { document_id: docId }));
    const late = await callTool(key, "add_recipient", {
      document_id: docId, name: "Late", email: `late-${MARK}@test.local`,
    });
    expect(late.isError).toBe(true);
    expect(late.content[0].text).toContain("draft-only");
  });

  /**
   * A tool call is composed by a model, not a form: a boolean arriving as the
   * string "true" is a mistake, and defaulting it silently picks the unsafe
   * direction every time. /api/v1 refuses the same inputs with a 422, and the
   * two surfaces must not disagree about one field.
   */
  it("refuses wrong-typed flags instead of defaulting them to the unsafe side", async () => {
    const live = await callTool(key, "create_document", {
      title: `Coerce Me ${MARK}`,
      pdf_base64: (await pdfBytes()).toString("base64"),
      test_mode: "true", // a string: would have created a LIVE document
    });
    expect(live.isError).toBe(true);
    expect(live.content[0].text).toContain("test_mode must be a boolean");
    // …and nothing was created behind the refusal.
    const search = payloadOf(
      await callTool(key, "search_documents", { query: `Coerce Me ${MARK}`, include_test: true }),
    );
    expect(search.documents).toHaveLength(0);

    const created = payloadOf(
      await callTool(key, "create_document", {
        title: `Strict Flags ${MARK}`,
        pdf_base64: (await pdfBytes()).toString("base64"),
      }),
    );
    const docId = created.id as string;

    const badOrder = await callTool(key, "add_recipient", {
      document_id: docId, name: "S", email: `so-${MARK}@test.local`, order_index: "2",
    });
    expect(badOrder.isError).toBe(true);
    expect(badOrder.content[0].text).toContain("order_index must be a whole number");

    const signer = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: docId, name: "S", email: `so-${MARK}@test.local`,
      }),
    );
    const badLock = await callTool(key, "place_field", {
      document_id: docId, recipient_id: signer.recipientId,
      type: "text", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.04,
      read_only: "true", value: "Codefox Ltd",
    });
    expect(badLock.isError).toBe(true);
    expect(badLock.content[0].text).toContain("read_only must be a boolean");

    const badFilter = await callTool(key, "pending_actions", { include_test: "yes" });
    expect(badFilter.isError).toBe(true);
  });

  it("accepts a data-URI payload and caps an oversize filename", async () => {
    const b64 = (await pdfBytes()).toString("base64");
    const created = payloadOf(
      await callTool(key, "create_document", {
        title: `Data URI ${MARK}`,
        pdf_base64: `data:application/pdf;base64,${b64}`,
        filename: `${"x".repeat(300)}.pdf`,
      }),
    );
    const [row] = await db.select().from(documents).where(eq(documents.id, created.id as string));
    expect(row.sourceFilename!.length).toBeLessThanOrEqual(60);
  });

  it("refuses bytes that are not a PDF, and another owner's document", async () => {
    const notPdf = await callTool(key, "create_document", {
      title: `Not A PDF ${MARK}`,
      pdf_base64: Buffer.from("hello, world").toString("base64"),
    });
    expect(notPdf.isError).toBe(true);
    expect(notPdf.content[0].text).toContain("PDF");

    // draftId is owned by this key's creator; an unowned id reports as missing.
    const foreign = await callTool(key, "add_recipient", {
      document_id: "doc_someone_else", name: "X", email: `x-${MARK}@test.local`,
    });
    expect(foreign.isError).toBe(true);
    expect(foreign.content[0].text).toContain("not found");
  });
});

describe("void_document", () => {
  it("voids a draft and reports the terminal state", async () => {
    const target = await makeDoc(`Void Me ${MARK}`);
    const res = payloadOf(
      await callTool(key, "void_document", { document_id: target, reason: "wrong counterparty" }),
    );
    expect(res).toMatchObject({ id: target, status: "voided" });
    expect(res.voidedAt).toBeTruthy();
  });

  it("refuses a document that is already terminal", async () => {
    const res = await callTool(key, "void_document", { document_id: sealedId });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("completed");
  });

  it("an unknown id is an isError result, not a throw", async () => {
    const res = await callTool(key, "void_document", { document_id: "doc_missing" });
    expect(res.isError).toBe(true);
  });
});

describe("leak sweep", () => {
  it("no tool result ever contains a signing token", async () => {
    // The seeded rows DO carry sgn_ tokens — prove the sweep can bite.
    const [sealedDoc] = await db.select().from(documents).where(eq(documents.id, sealedId));
    expect(sealedDoc.verificationToken).toBeTruthy();
    // The authoring tools mint a real signing token on the recipient row —
    // the sweep has to cover them, since that row is what add_recipient
    // reports back.
    const authored = JSON.parse(
      (
        await callTool(key, "create_document", {
          title: `Leak Sweep Upload ${MARK}`,
          pdf_base64: (await pdfBytes()).toString("base64"),
        })
      ).content[0].text,
    ) as { id: string };
    const authoredSigner = await callTool(key, "add_recipient", {
      document_id: authored.id,
      name: "Leaky",
      email: `leaky-${MARK}@test.local`,
    });
    const results = await Promise.all([
      Promise.resolve(authoredSigner),
      callTool(key, "place_field", {
        document_id: authored.id,
        recipient_id: (JSON.parse(authoredSigner.content[0].text) as { recipientId: string })
          .recipientId,
        type: "signature",
        page: 1,
        x: 0.1, y: 0.1, w: 0.2, h: 0.05,
      }),
      callTool(key, "search_documents", { query: MARK, include_test: true }),
      callTool(key, "get_document", { document_id: sealedId }),
      callTool(key, "get_document_links", { document_id: sealedId }),
      callTool(key, "pending_actions", { include_test: true }),
      callTool(key, "list_templates", {}),
      callTool(key, "create_document_from_template", {
        template_id: templateId,
        title: `Leak Sweep ${MARK}`,
        roles: [
          { role: "Client", name: "Lea", email: `lea-${MARK}@test.local` },
          { role: "Observer", name: "Ossi", email: `ossi-${MARK}@test.local` },
        ],
      }),
      callTool(key, "send_document", {
        document_id: (
          JSON.parse(
            (
              await callTool(key, "create_document_from_template", {
                template_id: templateId,
                title: `Leak Sweep Send ${MARK}`,
                roles: [
                  { role: "Client", name: "Lars", email: `lars-${MARK}@test.local` },
                  { role: "Observer", name: "Odin", email: `odin-${MARK}@test.local` },
                ],
              })
            ).content[0].text,
          ) as { id: string }
        ).id,
      }),
    ]);
    for (const result of results) {
      const text = JSON.stringify(result);
      expect(text).not.toContain("sgn_");
      expect(text).not.toContain("signingToken");
      expect(text).not.toContain("originals/");
      expect(text).not.toContain("artifacts/");
    }
  });
});

describe("POST /api/mcp transport", () => {
  const URL_ = "http://localhost/api/mcp";

  function post(body: string, token?: string): Request {
    return new Request(URL_, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body,
    });
  }

  // The endpoint is the codefox gateway's backend only: the gateway token is
  // covered end to end through serveMcpPost in lib/mcp/suite-auth.test.ts.
  it("401 with a bare Bearer challenge without a gateway token, even for a valid csk_ key", async () => {
    const anon = await mcpPOST(post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })));
    expect(anon.status).toBe(401);
    expect(anon.headers.get("www-authenticate")).toBe("Bearer");
    expect(anon.headers.get("content-type")).toBe("application/problem+json");

    const withKey = await mcpPOST(
      post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }), apiKeyPlaintext),
    );
    expect(withKey.status).toBe(401);
    expect(withKey.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("GET → 405", () => {
    const get = mcpGET();
    expect(get.status).toBe(405);
    expect(get.headers.get("allow")).toBe("POST");
  });
});

describe("template authoring: create_template → add_recipient → place_field → get_template", () => {
  it("authors a template over MCP alone and drives it to a pending document", async () => {
    const created = payloadOf(
      await callTool(key, "create_template", {
        title: `House NDA ${MARK}`,
        pdf_base64: (await pdfBytes()).toString("base64"),
      }),
    );
    const tplId = created.id as string;
    expect(tplId).toMatch(/^doc_/);
    expect(created.kind).toBe("template");

    // role_name is the binding key create_document_from_template matches on.
    const signer = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: tplId,
        name: "Counterparty Signatory",
        email: "role@placeholder.invalid",
        role: "signer",
        role_name: "Counterparty Signatory",
      }),
    );
    expect(signer.roleName).toBe("Counterparty Signatory");
    // Placeholders never carry credentials.
    const [placeholderRow] = await db
      .select()
      .from(recipients)
      .where(eq(recipients.id, signer.recipientId as string));
    expect(placeholderRow.signingToken).toBeNull();

    // role_name omitted → the placeholder's name doubles as the role.
    const cc = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: tplId,
        name: "Deal Watcher",
        email: "watcher@placeholder.invalid",
        role: "cc",
      }),
    );
    expect(cc.roleName).toBe("Deal Watcher");

    const field = payloadOf(
      await callTool(key, "place_field", {
        document_id: tplId,
        recipient_id: signer.recipientId,
        type: "signature",
        page: 1,
        x: 0.1,
        y: 0.8,
        w: 0.3,
        h: 0.06,
        required: true,
      }),
    );

    // get_template: the whole authored shape — roles and placed geometry.
    const detail = payloadOf(await callTool(key, "get_template", { template_id: tplId }));
    expect(detail.id).toBe(tplId);
    expect(detail.title).toBe(`House NDA ${MARK}`);
    const roles = detail.roles as { role: string; type: string; recipientId: string }[];
    expect(roles.map((r) => r.role)).toEqual(
      expect.arrayContaining(["Counterparty Signatory", "Deal Watcher"]),
    );
    expect(roles.find((r) => r.role === "Deal Watcher")?.type).toBe("cc");
    const fields = detail.fields as {
      id: string;
      role: string;
      type: string;
      page: number;
      x: number;
      required: boolean;
    }[];
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({
      id: field.fieldId,
      role: "Counterparty Signatory",
      type: "signature",
      page: 1,
      required: true,
    });

    // list_templates shows it alongside the seeded one.
    const listed = payloadOf(await callTool(key, "list_templates", {}));
    expect((listed.templates as { id: string }[]).map((t) => t.id)).toContain(tplId);

    // The authored template drives a real envelope: instantiate binds the
    // role names, send walks it to pending.
    const doc = payloadOf(
      await callTool(key, "create_document_from_template", {
        template_id: tplId,
        title: `NDA - Tessa ${MARK}`,
        roles: [
          { role: "Counterparty Signatory", name: "Tessa Test", email: `tessa-${MARK}@test.local` },
          { role: "Deal Watcher", name: "Wally Watcher", email: `wally-${MARK}@test.local` },
        ],
      }),
    );
    const sent = payloadOf(await callTool(key, "send_document", { document_id: doc.id as string }));
    expect(sent.status).toBe("pending");
  });

  it("refuses a duplicate role name on a template — ambiguity would break instantiation", async () => {
    const created = payloadOf(
      await callTool(key, "create_template", {
        title: `Dupe Roles ${MARK}`,
        pdf_base64: (await pdfBytes()).toString("base64"),
      }),
    );
    const tplId = created.id as string;
    await callTool(key, "add_recipient", {
      document_id: tplId,
      name: "Signer",
      email: "one@placeholder.invalid",
      role: "signer",
      role_name: "Counterparty",
    });
    const dupe = await callTool(key, "add_recipient", {
      document_id: tplId,
      name: "Another",
      email: "two@placeholder.invalid",
      role: "signer",
      role_name: "Counterparty",
    });
    expect(dupe.isError).toBe(true);
    expect(dupe.content[0].text).toContain("Counterparty");
  });

  it("get_template refuses a document id and an unknown id", async () => {
    const wrongKind = await callTool(key, "get_template", { template_id: draftId });
    expect(wrongKind.isError).toBe(true);
    const unknown = await callTool(key, "get_template", { template_id: "doc_missing" });
    expect(unknown.isError).toBe(true);
  });

  it("send_document still refuses a template — authoring never mails a placeholder", async () => {
    const res = await callTool(key, "send_document", { document_id: templateId });
    expect(res.isError).toBe(true);
  });
});

describe("save_as_template", () => {
  it("captures every recipient as a role and every field, without lifecycle state", async () => {
    const sourceId = await makeDoc(`SOW Source ${MARK}`);
    const alice = await addRecipient(db, sourceId, {
      name: "Alice Signer",
      email: `alice-${sourceId}@test.local`,
      role: "signer",
    });
    await addRecipient(db, sourceId, {
      name: "Carol CC",
      email: `carol-${sourceId}@test.local`,
      role: "cc",
    });
    await addField(db, sourceId, {
      recipientId: alice.id,
      type: "signature",
      page: 1, x: 0.1, y: 0.7, w: 0.3, h: 0.06,
      required: true,
    });
    await addField(db, sourceId, {
      recipientId: alice.id,
      type: "date",
      page: 1, x: 0.5, y: 0.7, w: 0.2, h: 0.03,
      required: true,
    });

    const saved = payloadOf(
      await callTool(key, "save_as_template", { document_id: sourceId, title: `SOW (house) ${MARK}` }),
    );
    const tplId = saved.templateId as string;
    expect(tplId).toMatch(/^doc_/);
    expect(saved.title).toBe(`SOW (house) ${MARK}`);
    const roles = saved.roles as { role: string; type: string }[];
    expect(roles).toHaveLength(2); // signer AND cc both survive capture
    expect(roles.map((r) => r.role)).toEqual(expect.arrayContaining(["Signer", "CC"]));
    expect(saved.fieldCount).toBe(2);

    // The capture is a template the other tools can see.
    const detail = payloadOf(await callTool(key, "get_template", { template_id: tplId }));
    expect((detail.fields as unknown[]).length).toBe(2);
  });

  it("refuses a template source and an unowned document", async () => {
    const tpl = await callTool(key, "save_as_template", { document_id: templateId });
    expect(tpl.isError).toBe(true);

    const foreignId = await (async () => {
      const { id } = await createDocument(db, {
        ownerId: null,
        title: `Foreign ${MARK}`,
        pdf: { bytes: await pdfBytes(), filename: "f.pdf" },
      });
      return id;
    })();
    const foreign = await callTool(key, "save_as_template", { document_id: foreignId });
    expect(foreign.isError).toBe(true);
  });
});

describe("set_template_role", () => {
  it("renames the binding key and updates placeholder contact; instantiation binds on the new name", async () => {
    // A private template so the shared seed stays untouched.
    const srcId = await makeDoc(`Role Rename Source ${MARK}`);
    const signer = await addRecipient(db, srcId, {
      name: "Ellis Carver",
      email: `ellis-${srcId}@test.local`,
      role: "signer",
    });
    await addField(db, srcId, {
      recipientId: signer.id,
      type: "signature",
      page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06,
      required: true,
    });
    const saved = payloadOf(await callTool(key, "save_as_template", { document_id: srcId }));
    const tplId = saved.templateId as string;

    const renamed = payloadOf(
      await callTool(key, "set_template_role", {
        template_id: tplId,
        role: "Signer",
        new_role: "Codefox Signatory",
      }),
    );
    expect(renamed.role).toBe("Codefox Signatory");

    // Old key is gone, new key binds.
    const stale = await callTool(key, "create_document_from_template", {
      template_id: tplId,
      roles: [{ role: "Ellis Carver", name: "E", email: "e@test.local" }],
    });
    expect(stale.isError).toBe(true);
    const bound = payloadOf(
      await callTool(key, "create_document_from_template", {
        template_id: tplId,
        roles: [{ role: "Codefox Signatory", name: "Ellis C", email: `ec-${MARK}@test.local` }],
      }),
    );
    expect(bound.status).toBe("draft");

    // Contact defaults update without touching the role key.
    const contact = payloadOf(
      await callTool(key, "set_template_role", {
        template_id: tplId,
        role: "Codefox Signatory",
        name: "GM, Codefox",
        email: "gm@placeholder.invalid",
      }),
    );
    expect(contact.name).toBe("GM, Codefox");
    expect(contact.email).toBe("gm@placeholder.invalid");
  });

  it("refuses an unknown role, a duplicate target name, and a non-template", async () => {
    const srcId = await makeDoc(`Role Guard Source ${MARK}`);
    const a = await addRecipient(db, srcId, {
      name: "Role A", email: `a-${srcId}@test.local`, role: "signer",
    });
    await addRecipient(db, srcId, { name: "Role B", email: `b-${srcId}@test.local`, role: "cc" });
    await addField(db, srcId, {
      recipientId: a.id, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06,
    });
    const saved = payloadOf(await callTool(key, "save_as_template", { document_id: srcId }));
    const tplId = saved.templateId as string;

    const unknown = await callTool(key, "set_template_role", {
      template_id: tplId, role: "Nobody", new_role: "X",
    });
    expect(unknown.isError).toBe(true);

    const dupe = await callTool(key, "set_template_role", {
      template_id: tplId, role: "Role A", new_role: "Role B",
    });
    expect(dupe.isError).toBe(true);

    const notTemplate = await callTool(key, "set_template_role", {
      template_id: draftId, role: "Role A", new_role: "X",
    });
    expect(notTemplate.isError).toBe(true);

    const nothingToDo = await callTool(key, "set_template_role", {
      template_id: tplId, role: "Role A",
    });
    expect(nothingToDo.isError).toBe(true);
  });
});

describe("review fixes: capture fidelity, prefill, ordering, role addressing", () => {
  it("save_as_template names namesakes' roles apart and copies the reminder policy", async () => {
    const srcId = await makeDoc(`Namesakes ${MARK}`);
    await db
      .update(documents)
      .set({ reminderCadenceDays: 2, reminderCap: 3 })
      .where(eq(documents.id, srcId));
    const a = await addRecipient(db, srcId, {
      name: "John Smith", email: `js1-${srcId}@test.local`, role: "signer",
    });
    await addRecipient(db, srcId, {
      name: "John Smith", email: `js2-${srcId}@test.local`, role: "cc",
    });
    await addField(db, srcId, {
      recipientId: a.id, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06,
    });

    const saved = payloadOf(await callTool(key, "save_as_template", { document_id: srcId }));
    const tplId = saved.templateId as string;
    const roles = (saved.roles as { role: string }[]).map((r) => r.role);
    expect(roles).toEqual(expect.arrayContaining(["Signer", "CC"]));

    // The capture instantiates, and the instance carries the
    // source's reminder policy and template lineage settings.
    const doc = payloadOf(
      await callTool(key, "create_document_from_template", {
        template_id: tplId,
        roles: [
          { role: "Signer", name: "J One", email: `j1-${MARK}@test.local` },
          { role: "CC", name: "J Two", email: `j2-${MARK}@test.local` },
        ],
      }),
    );
    const [row] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, doc.id as string));
    expect(row.reminderCadenceDays).toBe(2);
    expect(row.reminderCap).toBe(3);
  });

  it("create_document_from_template applies prefill by template field id", async () => {
    const created = payloadOf(
      await callTool(key, "create_template", {
        title: `Prefill Tpl ${MARK}`,
        pdf_base64: (await pdfBytes()).toString("base64"),
      }),
    );
    const tplId = created.id as string;
    const signer = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: tplId, name: "Signer", email: "s@placeholder.invalid", role: "signer",
      }),
    );
    await callTool(key, "place_field", {
      document_id: tplId, recipient_id: signer.recipientId, type: "signature",
      page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06, required: true,
    });
    const amount = payloadOf(
      await callTool(key, "place_field", {
        document_id: tplId, recipient_id: signer.recipientId, type: "text",
        page: 1, x: 0.1, y: 0.4, w: 0.3, h: 0.04,
      }),
    );

    const doc = payloadOf(
      await callTool(key, "create_document_from_template", {
        template_id: tplId,
        roles: [{ role: "Signer", name: "Tess", email: `tess-${MARK}@test.local` }],
        prefill: { [amount.fieldId as string]: { value: "USD 12,000", read_only: true } },
      }),
    );
    const rows = await db
      .select()
      .from(fieldsTable)
      .where(eq(fieldsTable.documentId, doc.id as string));
    const text = rows.find((f) => f.type === "text")!;
    expect(text.value).toBe("USD 12,000");
    expect(text.readOnly).toBe(true);
    // Locked by the sender, so no longer the signer's to fill.
    expect(text.required).toBe(false);
    // place_field without `required` asks the signer for it, as the builder
    // does (an agent's fields were optional, and a document
    // could seal with no signature).
    const [placed] = await db.select().from(fieldsTable).where(eq(fieldsTable.id, amount.fieldId as string));
    expect(placed.required).toBe(true);

    // An unknown field id is a readable refusal, not a silent drop.
    const bad = await callTool(key, "create_document_from_template", {
      template_id: tplId,
      roles: [{ role: "Signer", name: "Tess", email: `tess2-${MARK}@test.local` }],
      prefill: { fld_missing: { value: "x" } },
    });
    expect(bad.isError).toBe(true);
  });

  it("create_template ordering=sequential flows into every instance", async () => {
    const created = payloadOf(
      await callTool(key, "create_template", {
        title: `Seq Tpl ${MARK}`,
        pdf_base64: (await pdfBytes()).toString("base64"),
        ordering: "sequential",
      }),
    );
    expect(created.ordering).toBe("sequential");
    const tplId = created.id as string;
    const s1 = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: tplId, name: "First", email: "f@placeholder.invalid",
        role: "signer", order_index: 1,
      }),
    );
    await callTool(key, "place_field", {
      document_id: tplId, recipient_id: s1.recipientId, type: "signature",
      page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06,
    });
    const doc = payloadOf(
      await callTool(key, "create_document_from_template", {
        template_id: tplId,
        roles: [{ role: "First", name: "F", email: `f-${MARK}@test.local` }],
      }),
    );
    expect((await getDocument(db, doc.id as string))!.ordering).toBe("sequential");
  });

  it("set_template_role refuses a present-but-empty new_role and addresses colliding roles by recipient_id", async () => {
    const created = payloadOf(
      await callTool(key, "create_template", {
        title: `Selector Tpl ${MARK}`,
        pdf_base64: (await pdfBytes()).toString("base64"),
      }),
    );
    const tplId = created.id as string;
    const r1 = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: tplId, name: "Alice", email: "a@placeholder.invalid", role: "signer",
      }),
    );

    const blank = await callTool(key, "set_template_role", {
      template_id: tplId, role: "Alice", new_role: "  ", name: "Counterparty",
    });
    expect(blank.isError).toBe(true);
    expect(blank.content[0].text).toContain("new_role");

    // Legacy collision (bypassing the guard): recipient_id still addresses it.
    const dup = await addRecipient(db, tplId, {
      name: "Bob", email: `b-${tplId}@test.local`, role: "cc",
    });
    await db
      .update(recipients)
      .set({ roleName: "Alice" })
      .where(eq(recipients.id, dup.id));
    const ambiguous = await callTool(key, "set_template_role", {
      template_id: tplId, role: "Alice", new_role: "Buyer",
    });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.content[0].text).toContain("recipientId");
    const repaired = payloadOf(
      await callTool(key, "set_template_role", {
        template_id: tplId, recipient_id: dup.id, new_role: "Watcher",
      }),
    );
    expect(repaired.role).toBe("Watcher");
    void r1;
  });

  it("role names are stored trimmed, and a dashboard rename keeps the mirrored role key in sync", async () => {
    const created = payloadOf(
      await callTool(key, "create_template", {
        title: `Trim Tpl ${MARK}`,
        pdf_base64: (await pdfBytes()).toString("base64"),
      }),
    );
    const tplId = created.id as string;
    const padded = payloadOf(
      await callTool(key, "add_recipient", {
        document_id: tplId, name: "Padded", email: "p@placeholder.invalid",
        role: "signer", role_name: "  Buyer  ",
      }),
    );
    expect(padded.roleName).toBe("Buyer");

    // editRecipient (the dashboard path): renaming a placeholder whose role
    // still mirrors its name carries the binding key along.
    const mirrored = await addRecipient(db, tplId, {
      name: "Seller", email: `sell-${tplId}@test.local`, role: "signer",
    });
    const renamed = await editRecipient(db, mirrored.id, { name: "Vendor" });
    expect(renamed.roleName).toBe("Vendor");
  });
});
