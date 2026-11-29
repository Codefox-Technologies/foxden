import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents, documentShares, users } from "@/lib/db/schema";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import { listDocuments } from "@/lib/documents/service";
import {
  documentShareEmails,
  listDocumentShares,
  shareDocument,
  unshareDocument,
} from "./shares";

/**
 * Share-by-email (0018) against a real Postgres.
 *
 * The one thing only reachable here: a share is a genuine new access source,
 * ANDed into the list query alongside the ladder and orthogonal to it. A
 * stranger who matches no rung and owns nothing does not see a private
 * document; after a share to their address they do; after an unshare they do
 * not — through BOTH the list arm (`listDocuments`) and the row predicate
 * (`canAccessDocument`), which must agree.
 */

const OWNER = "usr_owner_shr";
const OUTSIDER = "usr_outsider_shr";
const OUTSIDER_EMAIL = "Outsider.Shr@acme.test"; // mixed case on purpose

type Row = typeof users.$inferSelect;
let owner: Row;
let outsider: Row;

const D_PRIVATE = "doc_shr_private";

async function idsFor(viewer: Row): Promise<string[]> {
  const rows = await listDocuments(db, {
    includeTest: true,
    viewer: { id: viewer.id, role: viewer.role, email: viewer.email },
  });
  return rows.map((r) => r.id).filter((id) => id.startsWith("doc_shr_"));
}

beforeAll(async () => {
  for (const id of [OWNER, OUTSIDER]) await db.delete(users).where(eq(users.id, id));
  const seedUser = async (id: string, email: string, role: "admin" | "member") => {
    const [row] = await db.insert(users).values({ id, email, name: id, role }).returning();
    return row!;
  };
  owner = await seedUser(OWNER, "owner.shr@acme.test", "member");
  outsider = await seedUser(OUTSIDER, OUTSIDER_EMAIL, "member");

  await db.delete(documents).where(eq(documents.id, D_PRIVATE));
  await db.insert(documents).values({
    id: D_PRIVATE,
    kind: "document",
    title: D_PRIVATE,
    ownerId: OWNER,
    visibility: "private",
  });
});

afterAll(async () => {
  await db.delete(documentShares).where(eq(documentShares.documentId, D_PRIVATE));
  await db.delete(documents).where(eq(documents.id, D_PRIVATE));
  for (const id of [OWNER, OUTSIDER]) await db.delete(users).where(eq(users.id, id));
});

describe("a share grants, then revokes, visibility", () => {
  it("hides a private document from an unshared outsider (list and predicate)", async () => {
    expect(await idsFor(outsider)).not.toContain(D_PRIVATE);
    const [doc] = await db.select().from(documents).where(eq(documents.id, D_PRIVATE));
    expect(canAccessDocument(outsider, doc!, { sharedEmails: [] })).toBe(false);
  });

  it("reveals it once shared, matching the address case-insensitively", async () => {
    await shareDocument(db, D_PRIVATE, outsider.email, OWNER);
    expect(await idsFor(outsider)).toContain(D_PRIVATE);
    const [doc] = await db.select().from(documents).where(eq(documents.id, D_PRIVATE));
    const emails = await documentShareEmails(db, D_PRIVATE);
    expect(canAccessDocument(outsider, doc!, { sharedEmails: emails })).toBe(true);
  });

  it("is idempotent — re-sharing the same address does not duplicate the row", async () => {
    await shareDocument(db, D_PRIVATE, outsider.email.toLowerCase(), OWNER);
    const shares = await listDocumentShares(db, D_PRIVATE);
    expect(shares).toHaveLength(1);
    expect(shares[0]!.email).toBe(outsider.email);
  });

  it("does not leak the share onto the owner-only ladder for others", async () => {
    // The owner still sees their own document via ownership; the share arm is
    // additive, not a replacement — nobody else's list changed.
    expect(await idsFor(owner)).toContain(D_PRIVATE);
  });

  it("hides it again after an unshare (list and predicate)", async () => {
    await unshareDocument(db, D_PRIVATE, outsider.email);
    expect(await idsFor(outsider)).not.toContain(D_PRIVATE);
    expect(await listDocumentShares(db, D_PRIVATE)).toHaveLength(0);
    const [doc] = await db.select().from(documents).where(eq(documents.id, D_PRIVATE));
    const emails = await documentShareEmails(db, D_PRIVATE);
    expect(canAccessDocument(outsider, doc!, { sharedEmails: emails })).toBe(false);
  });
});

describe("the share arm applies only when the viewer has an email", () => {
  it("omitting viewer.email leaves the list exactly as before shares existed", async () => {
    await shareDocument(db, D_PRIVATE, outsider.email, OWNER);
    // No email on the viewer → no share arm → the private doc the outsider does
    // not own and no rung reaches stays hidden.
    const rows = await listDocuments(db, {
      includeTest: true,
      viewer: { id: outsider.id, role: outsider.role },
    });
    expect(rows.map((r) => r.id)).not.toContain(D_PRIVATE);
    await unshareDocument(db, D_PRIVATE, outsider.email);
  });
});
