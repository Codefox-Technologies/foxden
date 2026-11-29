import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { signBody } from "@codefox/shared/contracts/hmac.ts";
import { fileFetchPayload } from "@codefox/shared/contracts/files.ts";

/**
 * The leak test: what leaves Corsac about a document never tells
 * a person more than Corsac itself would show them.
 *
 * Fennec shows every record to every member, so a document only its owner, or
 * only managers, may open here must not reach it by any of the three ways out:
 * the suite rail's `document.completed` (title, signers, the link to the
 * signed copy), the file door (the signed PDF itself) and the webhook the
 * box's link registers for Fennec's agent (who opened, who signed, what was
 * sent). A document shared with everyone still goes, and so does the paper
 * Fennec's own agent drew for a deal. A webhook anyone registers hears what
 * that person may open and nothing else.
 */

const FILE_SECRET = vi.hoisted(() => {
  const secret = "f".repeat(40);
  process.env.CODEFOX_EVENT_URL = "https://crm.leak.test/api/webhooks/corsac";
  process.env.CODEFOX_EVENT_SECRET = "s".repeat(40);
  process.env.SUITE_FILE_READERS = "fennec";
  process.env.SUITE_FILE_SECRETS = `fennec=${secret}`;
  process.env.ALLOWED_EMAIL_DOMAINS = "codefox.ai";
  return secret;
});

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@codefox/shared/contracts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@codefox/shared/contracts")>()),
  deliverEvent: async ({ event }: { event: Record<string, unknown> }) => {
    sent.push(event);
    return { status: "delivered" };
  },
}));

const { GET } = await import("@/app/api/files/[objectId]/route");
const { db } = await import("@/lib/db/client");
const { artifactRevisions, documents, jobOutbox, recipients, users, webhooks } = await import("@/lib/db/schema");
const { setDocumentVisibility } = await import("@/lib/documents/visibility");
const { newId } = await import("@/lib/ids");
const { dispatchJob } = await import("@/lib/jobs/handlers");
const { enqueueJob } = await import("@/lib/jobs/service");
const { putObject } = await import("@/lib/storage");
const { emitWebhookEvent } = await import("@/lib/webhooks/emit");
const { FENNEC_AGENT_EMAIL } = await import("./may-leave");
const { enqueueSuiteNotification, registerSuiteHandlers } = await import("./notify");

const PDF = Buffer.from("%PDF-1.7 sealed, and somebody's own\n");
const TITLE = "Settlement - Harbour Lane";

type UserRow = typeof users.$inferSelect;
let owner: UserRow;
let manager: UserRow;
let member: UserRow;
let fennec: UserRow;
const made: string[] = [];
const hooks: Record<"owner" | "manager" | "member" | "fennec" | "legacy", string> = { owner: "", manager: "", member: "", fennec: "", legacy: "" };

async function person(role: "admin" | "member", kind: "person" | "agent" = "person", email?: string): Promise<UserRow> {
  const id = newId("usr");
  const [row] = await db.insert(users).values({ id, email: email ?? `${id}@codefox.ai`, name: id, role, kind }).returning();
  return row!;
}

/** A completed document with its signed copy and one signer, as the seal leaves it. */
async function completed(over: Partial<typeof documents.$inferInsert>) {
  const id = newId("doc");
  const artifactId = newId("art");
  const fileKey = `artifacts/${id}/r1-${artifactId}.pdf`;
  await putObject(fileKey, PDF);
  await db.insert(documents).values({ id, kind: "document", title: TITLE, ownerId: owner.id, completedAt: new Date(), ...over });
  await db.insert(artifactRevisions).values({ id: artifactId, documentId: id, revision: 1, kind: "sealed", sha256: "a".repeat(64), fileKey });
  await db.insert(recipients).values({ id: newId("rcp"), documentId: id, name: "Ada Client", email: "ada@harbour.test", role: "signer", orderIndex: 1, completedAt: new Date() });
  made.push(id);
  return { id, title: TITLE, testMode: false, ownerId: (over.ownerId ?? owner.id) as string | null, visibility: (over.visibility ?? "admins") as string, artifact: { artifactId, sha256: "a".repeat(64), bytes: PDF.length } };
}

/** The suite rail, as the seal and then the worker run it. What Fennec is sent. */
async function toldToFennec(doc: Awaited<ReturnType<typeof completed>>): Promise<Array<Record<string, unknown>>> {
  sent.length = 0;
  await enqueueSuiteNotification(db, doc.id, doc.artifact);
  for (const job of await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `suite.notify:${doc.id}`))) {
    await dispatchJob(job as never);
  }
  return [...sent];
}

/** Fennec asking for the signed copy, signed exactly as `fetchFile` signs it. */
async function fennecFetches(artifactId: string): Promise<Response> {
  const path = `/api/files/${encodeURIComponent(artifactId)}`;
  const ts = Math.floor(Date.now() / 1000).toString();
  const request = new Request(`http://localhost:3000${path}`, {
    headers: {
      "x-codefox-timestamp": ts,
      "x-codefox-app": "fennec",
      "x-codefox-org": "org_codefox_ai",
      "x-codefox-signature": signBody(fileFetchPayload(ts, "fennec", path, "org_codefox_ai"), FILE_SECRET),
    },
  });
  return GET(request, { params: Promise.resolve({ objectId: artifactId }) });
}

/** Whose webhooks are queued a delivery for this document's event. */
async function heardBy(doc: { id: string; title: string; testMode: boolean; ownerId: string | null; visibility: string }, event = "recipient.viewed"): Promise<string[]> {
  await db.transaction((tx) => emitWebhookEvent(tx, event, doc, { recipientId: "rcp_x", name: "Ada Client", email: "ada@harbour.test" }));
  const jobs = await db.select({ payload: jobOutbox.payload }).from(jobOutbox).where(like(jobOutbox.idempotencyKey, `wh:%:${event}:${doc.id}:%`));
  const ids = jobs.map((j) => j.payload.webhookId as string);
  return (Object.keys(hooks) as Array<keyof typeof hooks>).filter((who) => ids.includes(hooks[who])).sort();
}

beforeAll(async () => {
  registerSuiteHandlers();
  await db.delete(webhooks);
  owner = await person("member");
  manager = await person("admin");
  member = await person("member");
  const [held] = await db.select().from(users).where(eq(users.email, FENNEC_AGENT_EMAIL));
  fennec = held ?? (await person("member", "agent", FENNEC_AGENT_EMAIL));
  const events = ["recipient.viewed", "recipient.signed", "document.sent", "document.voided", "document.declined"];
  for (const [who, createdBy] of [["owner", owner.id], ["manager", manager.id], ["member", member.id], ["fennec", fennec.id], ["legacy", null]] as const) {
    hooks[who] = newId("wbh");
    await db.insert(webhooks).values({ id: hooks[who], url: `https://${who}.hook.test/in`, secret: "sealed", events, createdBy });
  }
});

beforeEach(() => {
  sent.length = 0;
});

afterAll(async () => {
  await db.delete(webhooks).where(inArray(webhooks.id, Object.values(hooks)));
  if (made.length === 0) return;
  await db.delete(jobOutbox).where(inArray(jobOutbox.idempotencyKey, made.flatMap((id) => [`suite.notify:${id}`, `seal.ts:${id}`])));
  await db.delete(jobOutbox).where(and(eq(jobOutbox.kind, "suite.notify"), inArray(sql`${jobOutbox.payload}->>'documentId'`, made)));
  for (const id of made) await db.delete(jobOutbox).where(like(jobOutbox.idempotencyKey, `wh:%:${id}:%`));
  await db.delete(artifactRevisions).where(inArray(artifactRevisions.documentId, made));
  await db.delete(documents).where(inArray(documents.id, made));
});

describe("a private document completes", () => {
  it("tells Fennec nothing: no event, no title, no signer, no link to the signed copy", async () => {
    const doc = await completed({ visibility: "private" });
    expect(await toldToFennec(doc)).toEqual([]);
    expect(await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `suite.notify:${doc.id}`))).toEqual([]);
  });

  it("hands Fennec no signed copy, and answers as for a document that is not there", async () => {
    const doc = await completed({ visibility: "private" });
    const res = await fennecFetches(doc.artifact.artifactId);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  it("is heard only by its owner's webhook: not Fennec's, not another member's, not a manager's", async () => {
    const doc = await completed({ visibility: "private" });
    expect(await heardBy(doc)).toEqual(["owner"]);
    expect(await heardBy(doc, "recipient.signed")).toEqual(["owner"]);
    expect(await heardBy(doc, "document.sent")).toEqual(["owner"]);
    expect(await heardBy(doc, "document.voided")).toEqual(["owner"]);
    expect(await heardBy(doc, "document.declined")).toEqual(["owner"]);
  });

  it("stays out when the job was queued while it was shared and it was made private before the job ran", async () => {
    const doc = await completed({ visibility: "org" });
    await enqueueSuiteNotification(db, doc.id, doc.artifact);
    await db.update(documents).set({ visibility: "private" }).where(eq(documents.id, doc.id));
    for (const job of await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `suite.notify:${doc.id}`))) {
      await dispatchJob(job as never);
    }
    expect(sent).toEqual([]);
  });
});

describe("a document only managers may open completes", () => {
  it("tells Fennec nothing and hands it no signed copy: every Fennec member would read it", async () => {
    const doc = await completed({ visibility: "admins" });
    expect(await toldToFennec(doc)).toEqual([]);
    expect((await fennecFetches(doc.artifact.artifactId)).status).toBe(404);
  });

  it("is heard by its owner's and a manager's webhook, and by one registered on Settings before creators were kept", async () => {
    const doc = await completed({ visibility: "admins" });
    expect(await heardBy(doc)).toEqual(["legacy", "manager", "owner"]);
  });
});

describe("a document a person may open still reaches them", () => {
  it("shared with everyone: Fennec is told, with the title and the signers, and may fetch the signed copy", async () => {
    const doc = await completed({ visibility: "org" });
    const told = await toldToFennec(doc);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ type: "document.completed", id: doc.id, title: TITLE, signers: [{ email: "ada@harbour.test" }] });
    const res = await fennecFetches(doc.artifact.artifactId);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PDF);
    expect(await heardBy(doc)).toEqual(["fennec", "legacy", "manager", "member", "owner"]);
  });

  it("the paper Fennec's own agent drew for a deal: Fennec is told and may fetch it, whatever its level", async () => {
    const doc = await completed({ visibility: "admins", ownerId: fennec.id });
    expect(await toldToFennec(doc)).toHaveLength(1);
    expect((await fennecFetches(doc.artifact.artifactId)).status).toBe(200);
    expect(await heardBy(doc)).toEqual(["fennec", "legacy", "manager"]);
  });

  it("shared with everyone after it completed: Fennec is told then, once", async () => {
    const doc = await completed({ visibility: "private" });
    expect(await toldToFennec(doc)).toEqual([]);
    await setDocumentVisibility(db, owner, doc.id, "org");
    const jobs = await db.select().from(jobOutbox).where(and(eq(jobOutbox.kind, "suite.notify"), eq(jobOutbox.idempotencyKey, `suite.notify:${doc.id}`)));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).toMatchObject({ documentId: doc.id, artifactId: doc.artifact.artifactId, sha256: "a".repeat(64), bytes: PDF.length });
    await dispatchJob(jobs[0] as never);
    expect(sent).toHaveLength(1);
    // Narrowed and widened again: the same job, so nothing is sent twice.
    await setDocumentVisibility(db, owner, doc.id, "admins");
    await setDocumentVisibility(db, owner, doc.id, "org");
    expect(await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `suite.notify:${doc.id}`))).toHaveLength(1);
  });

  it("a deleted document leaves for nobody", async () => {
    const doc = await completed({ visibility: "org", deletedAt: new Date() });
    expect(await toldToFennec(doc)).toEqual([]);
  });
});

describe("the copy Fennec is told of", () => {
  it("is the timestamped one: Fennec waits while the timestamp is coming, then is told of revision 2 and may fetch it", async () => {
    const doc = await completed({ visibility: "org" });
    const [ts] = await enqueueJob(db, "seal.timestamp", { documentId: doc.id }, { idempotencyKey: `seal.ts:${doc.id}` }).then(() =>
      db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `seal.ts:${doc.id}`)),
    );
    const before = Date.now();
    expect(await toldToFennec(doc)).toEqual([]);
    const later = await db.select().from(jobOutbox).where(and(eq(jobOutbox.kind, "suite.notify"), eq(sql`${jobOutbox.payload}->>'documentId'`, doc.id), sql`${jobOutbox.idempotencyKey} is null`));
    expect(later).toHaveLength(1);
    expect(later[0]!.runAt.getTime()).toBeGreaterThanOrEqual(before + 2 * 60_000 - 1000);

    const STAMPED = Buffer.from("%PDF-1.7 sealed and timestamped\n");
    const stampedId = newId("art");
    const fileKey = `artifacts/${doc.id}/r2-${stampedId}.pdf`;
    await putObject(fileKey, STAMPED);
    await db.insert(artifactRevisions).values({ id: stampedId, documentId: doc.id, revision: 2, kind: "timestamped", sha256: "b".repeat(64), fileKey });
    await db.update(jobOutbox).set({ status: "done" }).where(eq(jobOutbox.id, ts!.id));

    await dispatchJob(later[0] as never);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ sealed: { objectId: stampedId, sha256: "b".repeat(64), bytes: STAMPED.length } });
    const res = await fennecFetches(stampedId);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(STAMPED);
  });
});
