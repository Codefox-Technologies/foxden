import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents, recipients, users } from "@/lib/db/schema";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import { listDocuments } from "@/lib/documents/service";
import {
  DocumentNotFoundError,
  setDocumentVisibility,
  UnknownVisibilityError,
} from "./visibility";

/**
 * The sharing ladder against a real Postgres.
 *
 * Two things are only reachable here:
 *
 *  1. **The migration's promise.** 0015 defaults every existing document to
 *     `admins` because that is *exactly* the rule the list query already
 *     implemented. The first block below is what proves it: an admin's list
 *     before and after is the same list.
 *  2. **The SQL agreeing with the TypeScript.** `visibleToViewer` (a where
 *     clause) and `canAccessDocument` (a predicate) are separate code paths to
 *     one rule. Every case here asserts both.
 */

/**
 * Remove a document this test created, chain first.
 *
 * `createDocument` appends a `created` audit event, and `audit_events` points
 * at `documents` — so a bare delete trips the foreign key. The seeded rows
 * elsewhere in this file are inserted directly and have no chain, which is why
 * only the ones made through the service need this.
 */
async function drop(id: string): Promise<void> {
  const { auditEvents } = await import("@/lib/db/schema");
  await db.delete(auditEvents).where(eq(auditEvents.documentId, id));
  await db.delete(documents).where(eq(documents.id, id));
}

/** The smallest PDF `ingestPdf` will accept — one blank page. */
async function minimalPdf(): Promise<Buffer> {
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return Buffer.from(await doc.save());
}

const OWNER = "usr_owner_vis";
const ADMIN = "usr_admin_vis";
const MEMBER = "usr_member_vis";

type Row = typeof users.$inferSelect;
let owner: Row;
let admin: Row;
let member: Row;

const D_ORG = "doc_vis_org";
const D_ADMINS = "doc_vis_admins";
const D_PRIVATE = "doc_vis_private";
const D_MEMBERS_OWN = "doc_vis_members_own";

beforeAll(async () => {
  for (const id of [OWNER, ADMIN, MEMBER]) {
    await db.delete(users).where(eq(users.id, id));
  }
  const seedUser = async (id: string, role: "admin" | "member") => {
    const [row] = await db
      .insert(users)
      .values({ id, email: `${id}@acme.test`, name: id, role })
      .returning();
    return row!;
  };
  owner = await seedUser(OWNER, "member");
  admin = await seedUser(ADMIN, "admin");
  member = await seedUser(MEMBER, "member");

  const seedDoc = async (id: string, ownerId: string, visibility?: string) => {
    await db.delete(documents).where(eq(documents.id, id));
    await db.insert(documents).values({
      id,
      kind: "document",
      title: id,
      ownerId,
      ...(visibility ? { visibility } : {}),
    });
  };
  await seedDoc(D_ORG, OWNER, "org");
  // No explicit level: takes the column default, which is the migration's
  // behaviour-preserving choice. Asserted below rather than assumed.
  await seedDoc(D_ADMINS, OWNER);
  await seedDoc(D_PRIVATE, OWNER, "private");
  await seedDoc(D_MEMBERS_OWN, MEMBER, "private");
});

afterAll(async () => {
  for (const id of [D_ORG, D_ADMINS, D_PRIVATE, D_MEMBERS_OWN]) {
    await db.delete(documents).where(eq(documents.id, id));
  }
  for (const id of [OWNER, ADMIN, MEMBER]) {
    await db.delete(users).where(eq(users.id, id));
  }
});

async function idsFor(viewer: Row): Promise<string[]> {
  const rows = await listDocuments(db, {
    includeTest: true,
    viewer: { id: viewer.id, role: viewer.role },
  });
  return rows
    .map((r) => r.id)
    .filter((id) => id.startsWith("doc_vis_"))
    .sort();
}

describe("the migration default is behaviour-preserving", () => {
  it("gives a document with no explicit level the admins rung", async () => {
    const [row] = await db
      .select({ visibility: documents.visibility })
      .from(documents)
      .where(eq(documents.id, D_ADMINS));
    expect(row!.visibility).toBe("admins");
  });

  it("shows a manager exactly what the old owner-blind query showed: everything but private", async () => {
    // The old rule was literally "admin sees every row". The one row an admin
    // now cannot see is one somebody deliberately made private AFTER this
    // shipped — no migration moved anything there.
    expect(await idsFor(admin)).toEqual([D_ADMINS, D_ORG]);
  });
});

describe("the ladder, through the list query", () => {
  it("shows a member org-shared documents and their own, and nothing else", async () => {
    // Note D_MEMBERS_OWN: private, and theirs, so the ownership arm reaches it.
    expect(await idsFor(member)).toEqual([D_MEMBERS_OWN, D_ORG]);
  });

  it("shows an owner every one of their own documents at every level", async () => {
    expect(await idsFor(owner)).toEqual([D_ADMINS, D_ORG, D_PRIVATE]);
  });

  it("does not show a manager another member's private document", async () => {
    expect(await idsFor(admin)).not.toContain(D_MEMBERS_OWN);
    expect(await idsFor(admin)).not.toContain(D_PRIVATE);
  });

  it("applies no ladder at all when no viewer is passed", async () => {
    // The API and MCP paths scope by owner instead and would only be narrowed
    // further. Omitting `viewer` must mean "no access filter", not "deny".
    const all = await listDocuments(db, { includeTest: true });
    const ids = all.map((r) => r.id).filter((id) => id.startsWith("doc_vis_"));
    expect(ids.sort()).toEqual([D_ADMINS, D_MEMBERS_OWN, D_ORG, D_PRIVATE]);
  });
});

describe("the row predicate agrees with the list query", () => {
  const cases: Array<[string, "owner" | "admin" | "member", boolean]> = [
    [D_ORG, "member", true],
    [D_ORG, "admin", true],
    [D_ADMINS, "member", false],
    [D_ADMINS, "admin", true],
    [D_ADMINS, "owner", true],
    [D_PRIVATE, "member", false],
    [D_PRIVATE, "admin", false],
    [D_PRIVATE, "owner", true],
  ];

  for (const [docId, who, expected] of cases) {
    it(`${who} on ${docId} → ${expected}`, async () => {
      const viewer = who === "owner" ? owner : who === "admin" ? admin : member;
      const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
      expect(canAccessDocument(viewer, doc!)).toBe(expected);
      // …and the list agrees, which is the half that would silently diverge.
      expect((await idsFor(viewer)).includes(docId)).toBe(expected);
    });
  }
});

describe("setDocumentVisibility", () => {
  it("lets the owner move a document down the ladder and back", async () => {
    expect(await setDocumentVisibility(db, owner, D_ORG, "private")).toBe("private");
    expect(await idsFor(admin)).not.toContain(D_ORG);
    expect(await setDocumentVisibility(db, owner, D_ORG, "org")).toBe("org");
    expect(await idsFor(admin)).toContain(D_ORG);
  });

  it("refuses a manager who is not the owner — reading is not widening", async () => {
    // The whole reason the middle rung is safe to offer: an admin shared into a
    // document cannot promote it to the whole company.
    await expect(setDocumentVisibility(db, admin, D_ADMINS, "org")).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    const [row] = await db
      .select({ visibility: documents.visibility })
      .from(documents)
      .where(eq(documents.id, D_ADMINS));
    expect(row!.visibility).toBe("admins");
  });

  it("refuses a member who is not the owner, with the same answer", async () => {
    // Same error as "does not exist" — another owner's document is never
    // confirmed to exist, the rule every read guard already follows.
    await expect(setDocumentVisibility(db, member, D_PRIVATE, "org")).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
  });

  it("rejects a level that is not on the ladder", async () => {
    await expect(setDocumentVisibility(db, owner, D_PRIVATE, "public")).rejects.toBeInstanceOf(
      UnknownVisibilityError,
    );
  });

  it("is idempotent", async () => {
    expect(await setDocumentVisibility(db, owner, D_PRIVATE, "private")).toBe("private");
  });

  it("refuses to touch a deleted document", async () => {
    await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, D_ORG));
    await expect(setDocumentVisibility(db, owner, D_ORG, "admins")).rejects.toBeInstanceOf(
      DocumentNotFoundError,
    );
    await db.update(documents).set({ deletedAt: null }).where(eq(documents.id, D_ORG));
  });
});

describe("a new document starts at the org's default", () => {
  it("uses the instance default, not the column default", async () => {
    // The column default (`admins`) is the behaviour-preserving floor 0015
    // chose for rows that ALREADY existed. An admin who has since set the org
    // to something else means it for new work too — otherwise the setting is
    // decorative.
    const { updateInstanceSettings } = await import("@/lib/settings");
    const { createDocument } = await import("@/lib/documents/service");
    await updateInstanceSettings(db, { defaultSharing: "org" });
    const { id } = await createDocument(db, {
      title: "Org-default doc",
      ownerId: OWNER,
      pdf: { bytes: await minimalPdf(), filename: "d.pdf" },
    });
    const [row] = await db
      .select({ visibility: documents.visibility })
      .from(documents)
      .where(eq(documents.id, id));
    expect(row!.visibility).toBe("org");
    await drop(id);

    await updateInstanceSettings(db, { defaultSharing: "private" });
    const strict = await createDocument(db, {
      title: "Private-default doc",
      ownerId: OWNER,
      pdf: { bytes: await minimalPdf(), filename: "d.pdf" },
    });
    const [strictRow] = await db
      .select({ visibility: documents.visibility })
      .from(documents)
      .where(eq(documents.id, strict.id));
    expect(strictRow!.visibility).toBe("private");
    await drop(strict.id);

    // Put it back so the rest of the suite sees the shipped default.
    await updateInstanceSettings(db, { defaultSharing: "admins" });
  });
});

describe("the database refuses a level the application would have to fold", () => {
  it("rejects an off-ladder value at the CHECK constraint", async () => {
    // Defence in depth: `setDocumentVisibility` validates, but a seed script or
    // a hand-run UPDATE does not go through it.
    await expect(
      db.update(documents).set({ visibility: "public" }).where(eq(documents.id, D_ADMINS)),
    ).rejects.toThrow();
  });
});

describe("search (the palette) narrows, never widens", () => {
  const found = async (viewer: Row, q: string) =>
    (await listDocuments(db, { includeTest: true, matching: q, viewer: { id: viewer.id, role: viewer.role } }))
      .map((r) => r.id)
      .sort();

  it("finds by part of the title, any case, only among what the viewer may open", async () => {
    expect(await found(member, "VIS_")).toEqual([D_MEMBERS_OWN, D_ORG]);
    expect(await found(admin, "vis_private")).toEqual([]);
    expect(await found(owner, "vis_private")).toEqual([D_PRIVATE]);
  });

  it("finds by a recipient's name or address, any case, only among what the viewer may open", async () => {
    await db.insert(recipients).values([
      { id: "rcp_vis_org", documentId: D_ORG, name: "Orla Signer", email: "orla.vis@client.test", role: "signer" },
      { id: "rcp_vis_private", documentId: D_PRIVATE, name: "Pia Secret", email: "pia.vis@client.test", role: "signer" },
    ]);
    try {
      // The org rung: anyone may open it, so anyone finds it by its signer.
      expect(await found(member, "ORLA.VIS@client")).toEqual([D_ORG]);
      expect(await found(member, "orla signer")).toEqual([D_ORG]);
      // A private document: its owner finds it by its signer; nobody else learns it exists.
      expect(await found(owner, "pia.vis@client.test")).toEqual([D_PRIVATE]);
      expect(await found(owner, "Pia Secret")).toEqual([D_PRIVATE]);
      expect(await found(admin, "pia.vis@client.test")).toEqual([]);
      expect(await found(member, "pia")).toEqual([]);
      // Several recipients matching is still one row per document.
      expect(await found(owner, "vis@client.test")).toEqual([D_ORG, D_PRIVATE]);
    } finally {
      await db.delete(recipients).where(eq(recipients.documentId, D_ORG));
      await db.delete(recipients).where(eq(recipients.documentId, D_PRIVATE));
    }
  });

  it("treats % and _ as text, not wildcards", async () => {
    const rows = await listDocuments(db, { includeTest: true, matching: "doc%vis" });
    expect(rows).toEqual([]);
  });
});
