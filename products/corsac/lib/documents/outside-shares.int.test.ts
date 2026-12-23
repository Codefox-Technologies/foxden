import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

/**
 * The Owner reading it may not open a private document, so its title must not leave, and no signing or link
 * token may leave at all.
 */

const { db } = await import("@/lib/db/client");
const { adminEvents, auditEvents, documents, jobOutbox, recipients, users } = await import("@/lib/db/schema");
const { newId } = await import("@/lib/ids");
const { readOutsideShares, stopOutsideShare } = await import("./outside-shares");

const made: string[] = [];
const SIGNING = `sign-${"0123456789abcdef".repeat(2)}`;
const LINK = `link-${"0123456789abcdef".repeat(2)}`;
let owner: string;
const by = { email: "", name: "Olu Owner" };

async function doc(title: string, over: Partial<typeof documents.$inferInsert>): Promise<string> {
  const id = newId("doc");
  await db.insert(documents).values({ id, kind: "document", title, ownerId: owner, ...over });
  await db.insert(recipients).values({ id: newId("rcp"), documentId: id, name: "Ada Client", email: "ada@harbour.test", role: "signer", orderIndex: 1, signingToken: `${SIGNING}-${id}`, sentAt: over.sentAt ?? null });
  made.push(id);
  return id;
}

const mine = async () => (await readOutsideShares(db, 2_000)).entries.filter((entry) => made.includes(entry.id));
const stop = (kind: "signature_request" | "page_link", id: string) => stopOutsideShare(db, { v: 1, app: "corsac", kind, id, by });

let pending: string;
let hidden: string;
let linked: string;

beforeAll(async () => {
  owner = newId("usr");
  by.email = `${owner.toLowerCase()}@codefox.ai`;
  await db.insert(users).values({ id: owner, email: by.email, name: "Olu Owner", role: "admin", kind: "person" });
  const sentAt = new Date("2026-12-01T10:00:00Z");
  pending = await doc("Engagement letter", { visibility: "org", sentAt });
  hidden = await doc("Private settlement", { visibility: "private", sentAt });
  linked = await doc("Signed and linked", { visibility: "org", sentAt, completedAt: new Date(), linkToken: `${LINK}-${owner}-a` });
  await doc("A draft", { visibility: "org" });
  await doc("Past its deadline", { visibility: "org", sentAt, expiresAt: new Date("2026-12-02T10:00:00Z") });
  await doc("Voided", { visibility: "org", sentAt, voidedAt: new Date() });
  await doc("Link ran out", { visibility: "org", linkToken: `${LINK}-${owner}-b`, linkExpiresAt: new Date("2026-12-02T10:00:00Z") });
});

describe("what Corsac says is shared outside", () => {
  it("lists the requests still open and the live view links, and nothing that is over or was never sent", async () => {
    expect((await mine()).map((entry) => `${entry.kind} ${entry.id}`).sort()).toEqual([`page_link ${linked}`, `signature_request ${hidden}`, `signature_request ${pending}`].sort());
    const request = (await mine()).find((entry) => entry.id === pending)!;
    expect(request).toMatchObject({ title: "Engagement letter", sharedBy: "Olu Owner", people: 1, since: "2026-12-01T10:00:00.000Z", until: null, lastOpenedAt: null, manage: `/documents/${pending}` });
  });

  it("never names a private document, and never carries a token or an address", async () => {
    const all = await mine();
    expect(all.find((entry) => entry.id === hidden)).toMatchObject({ title: null, manage: null });
    const sent = JSON.stringify(all);
    for (const secret of ["Private settlement", SIGNING, LINK, "harbour.test"]) expect(sent).not.toContain(secret);
  });
});

describe("a stop from Admin", () => {
  it("voids a private request too, once, under the Owner's name, and tells the people who were asked", async () => {
    expect(await stop("signature_request", hidden)).toBe("stopped");
    const [row] = await db.select({ voidedAt: documents.voidedAt }).from(documents).where(eq(documents.id, hidden));
    expect(row!.voidedAt).not.toBeNull();
    const [evidence] = await db.select().from(auditEvents).where(eq(auditEvents.documentId, hidden));
    expect(evidence).toMatchObject({ type: "voided" });
    expect(await db.select({ action: adminEvents.action, actor: adminEvents.actorUserId }).from(adminEvents).where(eq(adminEvents.subjectId, hidden))).toEqual([{ action: "document.request_stopped", actor: owner }]);
    const mails = (await db.select({ kind: jobOutbox.kind, payload: jobOutbox.payload }).from(jobOutbox).where(eq(jobOutbox.kind, "email.send"))).filter((job) => JSON.stringify(job.payload).includes(hidden));
    expect(mails).toHaveLength(1);

    // A second press changes nothing and mails nobody.
    expect(await stop("signature_request", hidden)).toBe("already");
    expect(await db.select().from(adminEvents).where(eq(adminEvents.subjectId, hidden))).toHaveLength(1);
    expect((await mine()).some((entry) => entry.id === hidden)).toBe(false);
  });

  it("stops a view link and leaves the document as it was", async () => {
    expect(await stop("page_link", linked)).toBe("stopped");
    const [row] = await db.select({ linkToken: documents.linkToken, completedAt: documents.completedAt, voidedAt: documents.voidedAt }).from(documents).where(eq(documents.id, linked));
    expect(row).toMatchObject({ linkToken: null, voidedAt: null });
    expect(row!.completedAt).not.toBeNull();
    expect(await stop("page_link", linked)).toBe("already");
  });

  it("does nothing to a draft, a document it does not know or a kind that is not Corsac's", async () => {
    const draft = made[3]!;
    expect(await stop("signature_request", draft)).toBe("already");
    expect(await stop("signature_request", "doc_nobody")).toBe("already");
    expect(await stopOutsideShare(db, { v: 1, app: "corsac", kind: "room", id: pending, by })).toBe("refused");
    const [row] = await db.select({ voidedAt: documents.voidedAt }).from(documents).where(eq(documents.id, draft));
    expect(row!.voidedAt).toBeNull();
  });
});
