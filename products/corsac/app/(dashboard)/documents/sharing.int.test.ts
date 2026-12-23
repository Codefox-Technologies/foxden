import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";

let who: { id: string };
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth/require-page-user", async (original) => ({ ...(await original<object>()), requireActionUser: async () => who }));

const { db } = await import("@/lib/db/client");
const { documents, documentShares, users } = await import("@/lib/db/schema");
const { newId } = await import("@/lib/ids");
const { corsacToolset } = await import("@/lib/mcp/tools");
const { createDocumentLinkAction, revokeDocumentLinkAction, setDocumentLinkExpiryAction, shareDocumentAction, unshareDocumentAction } = await import("./actions");

const doc = newId("doc");
const people: Record<"owner" | "member" | "manager", typeof users.$inferSelect> = {} as never;

beforeAll(async () => {
  for (const [name, role] of [["owner", "member"], ["member", "member"], ["manager", "admin"]] as const) {
    const id = newId("usr");
    [people[name]] = (await db.insert(users).values({ id, email: `${id.toLowerCase()}@codefox.ai`, name, role, kind: "person" }).returning()) as [typeof users.$inferSelect];
  }
  await db.insert(documents).values({ id: doc, kind: "document", title: "Offer letter", ownerId: people.owner.id, visibility: "org" });
});
afterAll(async () => {
  await db.delete(documents).where(eq(documents.id, doc));
  await db.delete(users).where(inArray(users.id, Object.values(people).map((p) => p.id)));
});

const state = async () => ({
  link: (await db.select({ token: documents.linkToken }).from(documents).where(eq(documents.id, doc)))[0]!.token,
  shares: (await db.select({ email: documentShares.email }).from(documentShares).where(eq(documentShares.documentId, doc))).map((s) => s.email),
});
const tool = (name: string, as: string) =>
  corsacToolset.find((t) => t.def.name === name)!.handler({ id: "key_test", createdBy: as } as never, { document_id: doc, email: "sam@example.com" }) as unknown as Promise<{ isError?: boolean }>;

it("only a document's owner shares it, opens it to a link, or takes either back", async () => {
  who = people.owner;
  expect(await shareDocumentAction(doc, "ada@example.com")).toEqual({});
  expect((await createDocumentLinkAction(doc)).link).toBeTruthy();
  const before = await state();
  expect(before).toMatchObject({ link: expect.any(String), shares: ["ada@example.com"] });

  const refused = { error: "Only this document's owner can share it" };
  for (const other of [people.member, people.manager]) {
    who = other;
    expect(await shareDocumentAction(doc, "sam@example.com")).toEqual(refused);
    expect(await unshareDocumentAction(doc, "ada@example.com")).toEqual(refused);
    expect(await createDocumentLinkAction(doc)).toEqual(refused);
    expect(await setDocumentLinkExpiryAction(doc, null)).toEqual(refused);
    expect(await revokeDocumentLinkAction(doc)).toEqual(refused);
    expect(await tool("share_document", other.id)).toMatchObject({ isError: true });
    expect(await tool("unshare_document", other.id)).toMatchObject({ isError: true });
  }
  expect(await state()).toEqual(before);

  expect((await tool("share_document", people.owner.id)).isError).toBeFalsy();
  who = people.owner;
  expect(await revokeDocumentLinkAction(doc)).toEqual({});
  expect(await state()).toMatchObject({ link: null });
});
