import { eq } from "drizzle-orm";
import { decodeJwt } from "jose";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { docState, pages } from "@/lib/db/schema";
import { createPage, trashPage } from "@/lib/pages/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { collabTokenFor } from "./page-token";
import { verifyCollabToken } from "./token";

const db = () => getDb();

describe("the collab token a page view asks for", () => {
  it("carries the person, the page, their edit right and the page's epoch, and verifies", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org);
    const space = await seedSpace(org, { members: [[owner.id, "manage"]] });
    const page = await createPage(db(), owner, { spaceId: space.id, title: "Pricing" });
    const token = await collabTokenFor(db(), owner, page.id);
    expect(await verifyCollabToken(token!)).toEqual({ userId: owner.id, organisationId: org.id, pageId: page.id, canEdit: true, epoch: 0 });

    // A purge moved the epoch: the next token carries it.
    await db().insert(docState).values({ pageId: page.id, organisationId: org.id, epoch: 3 });
    expect(decodeJwt((await collabTokenFor(db(), owner, page.id))!)).toMatchObject({ epoch: 3, edit: true });
  });

  it("lets a reader watch but not edit, and makes a trashed page read only for everyone", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org);
    const reader = await seedPerson(org);
    const space = await seedSpace(org, { members: [[owner.id, "manage"], [reader.id, "read"]] });
    const page = await createPage(db(), owner, { spaceId: space.id, title: "Pricing" });
    expect(decodeJwt((await collabTokenFor(db(), reader, page.id))!)).toMatchObject({ sub: reader.id, edit: false });
    await trashPage(db(), owner, page.id);
    expect(decodeJwt((await collabTokenFor(db(), owner, page.id))!)).toMatchObject({ sub: owner.id, edit: false });
  });

  it("answers a missing page, an unreadable one, another organisation's and a file page alike: null", async () => {
    const org = await seedOrg();
    const owner = await seedPerson(org);
    const member = await seedPerson(org);
    const admin = await seedPerson(org, { role: "admin" });
    const foreign = await seedPerson(await seedOrg(), { role: "admin" });
    const secret = await seedSpace(org, { visibility: "private", members: [[owner.id, "manage"]] });
    const page = await createPage(db(), owner, { spaceId: secret.id, title: "Acquisition" });
    for (const who of [member, admin, foreign]) expect(await collabTokenFor(db(), who, page.id)).toBeNull();
    expect(await collabTokenFor(db(), owner, "pge_missing")).toBeNull();
    expect(await collabTokenFor(db(), owner, "")).toBeNull();

    await db().update(pages).set({ kind: "file" }).where(eq(pages.id, page.id));
    expect(await collabTokenFor(db(), owner, page.id)).toBeNull();
  });
});
