import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { asc, eq, inArray } from "drizzle-orm";

/**
 * Server actions exercised by direct invocation (the UI itself is Task 11's
 * browser e2e). Next's request-scoped modules are mocked: cookies() serves
 * our seeded session, revalidatePath is a no-op, and redirect() throws a
 * sentinel we assert on — exactly how Next treats it (control flow, not a
 * return value).
 */
const { RedirectSignal, auth } = vi.hoisted(() => {
  class RedirectSignal extends Error {
    url: string;
    constructor(url: string) {
      super(`redirect:${url}`);
      this.url = url;
    }
  }
  return { RedirectSignal, auth: { token: "" } };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "corsac_session" && auth.token ? { name, value: auth.token } : undefined,
    set: () => {},
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new RedirectSignal(url);
  },
}));

import { createSession } from "@/lib/auth";
import { db } from "@/lib/db/client";
import { adminEvents, documents, recipients as recipientsTable, sessions, users } from "@/lib/db/schema";
import { getDocument, listDocuments } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import {
  addFieldAction,
  addRecipientAction,
  archiveDocumentAction,
  createDocumentAction,
  deleteDocumentAction,
  editRecipientAction,
  restoreDocumentAction,
  sendDocumentAction,
  updateSendSettingsAction,
  voidDocumentAction,
} from "./actions";
import { REMOVE_REFUSAL } from "@/lib/documents/visibility";

async function pdfBytes(pages = 2): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

/** Runs an action expected to redirect; returns the target URL. */
async function expectRedirect(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (e) {
    if (e instanceof RedirectSignal) return e.url;
    throw e;
  }
  throw new Error("expected a redirect");
}

async function createDraft(title: string): Promise<string> {
  const fd = new FormData();
  fd.set("title", title);
  fd.set("pdf", new File([new Uint8Array(await pdfBytes())], "doc.pdf", { type: "application/pdf" }));
  const url = await expectRedirect(() => createDocumentAction({}, fd));
  const m = url.match(/^\/documents\/(doc_\w+)\/builder$/);
  if (!m) throw new Error(`unexpected redirect: ${url}`);
  return m[1];
}

let userId: string;

// The auth suite bootstraps against an EMPTY users table (first boot) —
// leave it the way we found it (same convention as the ceremony suite).
beforeAll(async () => {
  userId = newId("usr");
  await db.insert(users).values({
    id: userId,
    email: `dash-${userId}@x.com`,
    name: "Dana Dashboard",
    passwordHash: "x",
  });
  const { token } = await createSession(db, userId, {});
  auth.token = token;
});

afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, userId));
  await db.delete(sessions).where(eq(sessions.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

describe("dashboard server actions", () => {
  it("walks create → add recipient → add field → send", async () => {
    const docId = await createDraft("Actions walkthrough");
    expect((await getDocument(db, docId))?.status).toBe("draft");

    const added = await addRecipientAction(docId, {
      name: "Signer One",
      email: "one@corsac.test",
      role: "signer",
    });
    expect(added.error).toBeUndefined();
    const rcp = added.recipient!;

    const placed = await addFieldAction(docId, {
      recipientId: rcp.id,
      type: "signature",
      page: 1,
      x: 0.1,
      y: 0.72,
      w: 0.22,
      h: 0.06,
      required: true,
    });
    expect(placed.error).toBeUndefined();
    expect(placed.field!.documentId).toBe(docId);

    const settings = await updateSendSettingsAction(docId, {
      ordering: "sequential",
      emailSubject: "Please sign",
      otpRequired: true,
      signerOrder: [rcp.id],
    });
    expect(settings.error).toBeUndefined();

    const url = await expectRedirect(() => sendDocumentAction(docId));
    expect(url).toBe(`/documents/${docId}`);

    const doc = await getDocument(db, docId);
    expect(doc?.status).toBe("pending");
    expect(doc?.ordering).toBe("sequential");
    expect(doc?.emailSubject).toBe("Please sign");
    expect(doc?.otpRequired).toBe(true);
    const [row] = await db
      .select()
      .from(recipientsTable)
      .where(eq(recipientsTable.id, rcp.id));
    expect(row.orderIndex).toBe(1);
    expect(row.sentAt).not.toBeNull();
  });

  it("surfaces InvalidPdfError from createDocumentAction inline", async () => {
    const fd = new FormData();
    fd.set("title", "Not a PDF");
    fd.set("pdf", new File(["plain text"], "notes.txt", { type: "text/plain" }));
    expect(await createDocumentAction({}, fd)).toEqual({
      error: "File is not a readable PDF",
      field: "pdf",
    });
  });

  it("surfaces InvalidStateError from send (field-less signer, by name)", async () => {
    const docId = await createDraft("Fieldless send");
    await addRecipientAction(docId, {
      name: "No Fields",
      email: "nofields@corsac.test",
      role: "signer",
    });
    expect((await sendDocumentAction(docId)).error).toBe('Recipient "No Fields" has no fields');
  });

  it("surfaces InvalidFieldError for out-of-bounds geometry", async () => {
    const docId = await createDraft("Bad geometry");
    const { recipient } = await addRecipientAction(docId, {
      name: "S",
      email: "s@corsac.test",
      role: "signer",
    });
    const res = await addFieldAction(docId, {
      recipientId: recipient!.id,
      type: "text",
      page: 1,
      x: 0.95,
      y: 0.1,
      w: 0.2,
      h: 0.04,
    });
    expect(res.error).toMatch(/out of page bounds/);
  });

  // #1065 and #1049: Templates' own upload makes a template and stays in Templates, and the builder names its roles.
  it("uploads a PDF as a template and renames its roles from the builder", async () => {
    const fd = new FormData();
    fd.set("title", "Referral agreement");
    fd.set("kind", "template");
    fd.set("pdf", new File([new Uint8Array(await pdfBytes())], "referral.pdf", { type: "application/pdf" }));
    const url = await expectRedirect(() => createDocumentAction({}, fd));
    const id = url.match(/^\/documents\/(doc_\w+)\/builder\?kind=template$/)?.[1];
    expect(id).toBeDefined();
    expect((await getDocument(db, id!))!.kind).toBe("template");

    const { recipient } = await addRecipientAction(id!, {
      name: "Partner",
      email: "partner@corsac.test",
      role: "signer",
      roleName: "Referral partner",
    });
    expect(recipient!.roleName).toBe("Referral partner");
    const edited = await editRecipientAction(id!, recipient!.id, {
      name: "Partner",
      email: "partner@corsac.test",
      roleName: "Counterparty signatory",
    });
    expect(edited.error).toBeUndefined();
    expect(edited.recipient!.roleName).toBe("Counterparty signatory");
  });

  it("redirects to /login without a session", async () => {
    const saved = auth.token;
    auth.token = "";
    try {
      const url = await expectRedirect(() =>
        addRecipientAction("doc_none", { name: "x", email: "x@x.com", role: "signer" }),
      );
      expect(url).toBe("/login");
    } finally {
      auth.token = saved;
    }
  });
});

describe("the Archive (0039)", () => {
  const listed = async (archived: boolean) =>
    (await listDocuments(db, { ownerId: userId, archived })).map((d) => d.id);

  it("archives, restores, and deletes from the archive", async () => {
    const docId = await createDraft("Archive round trip");

    expect(await archiveDocumentAction(docId)).toEqual({ ok: true });
    const archived = await getDocument(db, docId);
    expect(archived?.archivedAt).not.toBeNull();
    expect(archived?.archivedBy).toBe(userId);
    expect(await listed(false)).not.toContain(docId);
    expect(await listed(true)).toContain(docId);
    // Read-only while archived: nothing but Restore and Delete reaches it.
    expect((await addRecipientAction(docId, { name: "x", email: "x@corsac.test", role: "signer" })).error).toBe(
      "This document is archived. Restore it to work on it again.",
    );

    expect(await restoreDocumentAction(docId)).toEqual({ ok: true });
    expect((await getDocument(db, docId))?.archivedAt).toBeNull();
    expect(await listed(false)).toContain(docId);
    expect(await listed(true)).not.toContain(docId);

    await archiveDocumentAction(docId);
    expect(await deleteDocumentAction(docId)).toEqual({ ok: true });
    expect((await getDocument(db, docId))?.deletedAt).not.toBeNull();
    expect(await listed(true)).not.toContain(docId);
    expect(await listed(false)).not.toContain(docId);
  });

  it("records who archived, restored and deleted it, with its kind and title", async () => {
    const docId = await createDraft("Recorded round trip");
    await archiveDocumentAction(docId);
    await restoreDocumentAction(docId);
    await deleteDocumentAction(docId);

    const events = await db
      .select()
      .from(adminEvents)
      .where(eq(adminEvents.subjectId, docId))
      .orderBy(asc(adminEvents.createdAt));
    expect(events.map((e) => [e.action, e.actorUserId, e.detail])).toEqual(
      ["document.archived", "document.restored", "document.deleted"].map((action) => [
        action,
        userId,
        { kind: "document", title: "Recorded round trip" },
      ]),
    );
  });

  // Review: a second Undo restored a document that was not archived, and recorded that it had.
  it("records an archive or a restore only when it changed something", async () => {
    const docId = await createDraft("Twice over");
    expect(await archiveDocumentAction(docId)).toEqual({ ok: true });
    const first = (await getDocument(db, docId))!.archivedAt;
    expect(await archiveDocumentAction(docId)).toEqual({ ok: true });
    expect((await getDocument(db, docId))!.archivedAt).toEqual(first); // when it was put away stays true
    expect(await restoreDocumentAction(docId)).toEqual({ ok: true });
    expect(await restoreDocumentAction(docId)).toEqual({ ok: true });
    const events = await db.select().from(adminEvents).where(eq(adminEvents.subjectId, docId)).orderBy(asc(adminEvents.createdAt));
    expect(events.map((e) => e.action)).toEqual(["document.archived", "document.restored"]);
  });

  it("refuses to archive a document out for signature", async () => {
    const docId = await createDraft("Archive while pending");
    const { recipient } = await addRecipientAction(docId, { name: "P", email: "p@corsac.test", role: "signer" });
    await addFieldAction(docId, { recipientId: recipient!.id, type: "signature", page: 1, x: 0.1, y: 0.7, w: 0.2, h: 0.06 });
    await expectRedirect(() => sendDocumentAction(docId));

    expect(await archiveDocumentAction(docId)).toEqual({
      error: "Void this document before archiving it: signers still hold links.",
    });
    expect((await getDocument(db, docId))?.archivedAt).toBeNull();
  });
});

// Product owner: voiding or deleting is its owner's and a manager's, not everyone's who can see it.
describe("void and delete: its owner or a manager", () => {
  const extra: string[] = [];
  let ownerToken = "";
  let memberToken = "";
  let managerToken = "";

  async function person(role: "admin" | "member"): Promise<string> {
    const id = newId("usr");
    await db.insert(users).values({ id, email: `remove-${id}@x.com`, name: `Remove ${role}`, role, passwordHash: "x" });
    extra.push(id);
    return (await createSession(db, id, {})).token;
  }

  /** The owner's document, shared with every member (the `org` rung), as a draft or out for signature. */
  async function shared(title: string, pending: boolean): Promise<string> {
    auth.token = ownerToken;
    const docId = await createDraft(title);
    await db.update(documents).set({ visibility: "org" }).where(eq(documents.id, docId));
    if (pending) {
      const { recipient } = await addRecipientAction(docId, { name: "P", email: "p@corsac.test", role: "signer" });
      await addFieldAction(docId, { recipientId: recipient!.id, type: "signature", page: 1, x: 0.1, y: 0.7, w: 0.2, h: 0.06 });
      await expectRedirect(() => sendDocumentAction(docId));
    }
    return docId;
  }

  beforeAll(async () => {
    ownerToken = auth.token;
    memberToken = await person("member");
    managerToken = await person("admin");
  });

  afterAll(async () => {
    auth.token = ownerToken;
    await db.delete(sessions).where(inArray(sessions.userId, extra));
    await db.delete(users).where(inArray(users.id, extra));
  });

  it("refuses a member who can see the document, in plain words, and changes nothing", async () => {
    const draft = await shared("Remove: member draft", false);
    const live = await shared("Remove: member pending", true);
    auth.token = memberToken;
    expect(await deleteDocumentAction(draft)).toEqual({ error: REMOVE_REFUSAL });
    expect(await voidDocumentAction(live)).toEqual({ error: REMOVE_REFUSAL });
    expect((await getDocument(db, draft))?.deletedAt).toBeNull();
    expect((await getDocument(db, live))?.status).toBe("pending");
    // Seeing it is unchanged: the member can still archive the draft.
    expect(await archiveDocumentAction(draft)).toEqual({ ok: true });
  });

  it("lets a manager void and delete another person's document", async () => {
    const draft = await shared("Remove: manager draft", false);
    const live = await shared("Remove: manager pending", true);
    auth.token = managerToken;
    expect(await voidDocumentAction(live)).toEqual({ ok: true });
    expect((await getDocument(db, live))?.status).toBe("voided");
    expect(await deleteDocumentAction(draft)).toEqual({ ok: true });
    expect((await getDocument(db, draft))?.deletedAt).not.toBeNull();
  });

  it("lets the owner void and delete their own", async () => {
    const draft = await shared("Remove: owner draft", false);
    const live = await shared("Remove: owner pending", true);
    auth.token = ownerToken;
    expect(await voidDocumentAction(live)).toEqual({ ok: true });
    expect(await deleteDocumentAction(draft)).toEqual({ ok: true });
  });
});
