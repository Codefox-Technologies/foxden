import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { pages, spaceMembers, spaces, versions } from "@/lib/db/schema";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { recordVisit, setFavourite } from "./personal";
import { breadcrumbs, favouritePages, getPage, latestVersion, pageHistory, readablePages, recentPages, trashedPages } from "./queries";
import { createPage, movePage, renamePage, restorePage, trashPage } from "./write";

const db = () => getDb();

async function world() {
  const org = await seedOrg();
  const editor = await seedPerson(org, { name: "Ada Editor" });
  const reader = await seedPerson(org);
  const space = await seedSpace(org, { visibility: "org", members: [[editor.id, "edit"]] });
  return { org, editor, reader, space };
}

/** A space's live tree as `title(children...)`, in sibling order. */
async function shape(viewer: Awaited<ReturnType<typeof world>>["editor"], spaceId: string): Promise<string> {
  const all = (await readablePages(db(), viewer)).filter((p) => p.spaceId === spaceId);
  const draw = (parentId: string | null): string =>
    all
      .filter((p) => p.parentId === parentId)
      .map((p) => {
        const kids = draw(p.id);
        return kids ? `${p.title}(${kids})` : p.title;
      })
      .join(" ");
  return draw(null);
}

describe("creating pages", () => {
  it("makes a doc with an empty first version from the editor, nested under any page", async () => {
    const { editor, space } = await world();
    const top = await createPage(db(), editor, { spaceId: space.id, title: "  Handbook  " });
    const child = await createPage(db(), editor, { spaceId: space.id, parentId: top.id, title: "Leave" });
    const grandchild = await createPage(db(), editor, { spaceId: space.id, parentId: child.id, title: "Parental" });
    await createPage(db(), editor, { spaceId: space.id, parentId: top.id, title: "Expenses" });
    expect(await shape(editor, space.id)).toBe("Handbook(Leave(Parental) Expenses)");

    const [v] = await db().select().from(versions).where(eq(versions.pageId, grandchild.id));
    expect(v).toMatchObject({ number: 1, markdown: "", authorIds: [editor.id], channel: "editor" });
    expect(await breadcrumbs(db(), (await getPage(db(), editor, grandchild.id))!)).toEqual([
      { id: top.id, title: "Handbook" },
      { id: child.id, title: "Leave" },
    ]);
    expect(await latestVersion(db(), grandchild.id)).toEqual({ number: 1, markdown: "" });
  });

  it("refuses a reader, a blank title and a parent in another space", async () => {
    const { org, editor, reader, space } = await world();
    await expect(createPage(db(), reader, { spaceId: space.id, title: "x" })).rejects.toThrow(/not edit/);
    await expect(createPage(db(), editor, { spaceId: space.id, title: " " })).rejects.toThrow(/title/);
    const other = await seedSpace(org, { visibility: "org", members: [[editor.id, "edit"]] });
    const elsewhere = await createPage(db(), editor, { spaceId: other.id, title: "Elsewhere" });
    await expect(createPage(db(), editor, { spaceId: space.id, parentId: elsewhere.id, title: "x" })).rejects.toThrow(/does not exist/);
  });
});

describe("renaming", () => {
  it("keeps every old title as an alias, once", async () => {
    const { editor, space } = await world();
    const { id } = await createPage(db(), editor, { spaceId: space.id, title: "Pricing" });
    await renamePage(db(), editor, id, "Pricing 2027");
    await renamePage(db(), editor, id, "Prices");
    await renamePage(db(), editor, id, "Pricing");
    const [row] = await db().select({ title: pages.title, aliases: pages.aliases }).from(pages).where(eq(pages.id, id));
    expect(row!.title).toBe("Pricing");
    expect(row!.aliases.sort()).toEqual(["Prices", "Pricing 2027"]);
  });
});

describe("moving within a space", () => {
  it("reorders siblings and re-parents a page with its children", async () => {
    const { editor, space } = await world();
    const a = await createPage(db(), editor, { spaceId: space.id, title: "A" });
    const b = await createPage(db(), editor, { spaceId: space.id, title: "B" });
    const c = await createPage(db(), editor, { spaceId: space.id, title: "C" });
    const c1 = await createPage(db(), editor, { spaceId: space.id, parentId: c.id, title: "C1" });
    await movePage(db(), editor, c.id, { parentId: null, afterId: null });
    expect(await shape(editor, space.id)).toBe("C(C1) A B");
    await movePage(db(), editor, a.id, { parentId: null, afterId: b.id });
    expect(await shape(editor, space.id)).toBe("C(C1) B A");
    await movePage(db(), editor, c.id, { parentId: b.id, afterId: null });
    expect(await shape(editor, space.id)).toBe("B(C(C1)) A");
    await movePage(db(), editor, a.id, { parentId: b.id, afterId: c.id });
    expect(await shape(editor, space.id)).toBe("B(C(C1) A)");
    await movePage(db(), editor, c1.id, { parentId: null, afterId: b.id });
    expect(await shape(editor, space.id)).toBe("B(C A) C1");
    await movePage(db(), editor, b.id, { parentId: null });
    expect(await shape(editor, space.id)).toBe("C1 B(C A)");
    await movePage(db(), editor, c1.id, { parentId: b.id });
    expect(await shape(editor, space.id)).toBe("B(C A C1)");
  });

  it("refuses a move inside itself, a sibling under another parent, and another space", async () => {
    const { org, editor, space } = await world();
    const a = await createPage(db(), editor, { spaceId: space.id, title: "A" });
    const a1 = await createPage(db(), editor, { spaceId: space.id, parentId: a.id, title: "A1" });
    const b = await createPage(db(), editor, { spaceId: space.id, title: "B" });
    await expect(movePage(db(), editor, a.id, { parentId: a1.id, afterId: null })).rejects.toThrow(/inside itself/);
    await expect(movePage(db(), editor, a.id, { parentId: a.id, afterId: null })).rejects.toThrow(/inside itself/);
    await expect(movePage(db(), editor, b.id, { parentId: null, afterId: a1.id })).rejects.toThrow(/does not exist/);
    const other = await seedSpace(org, { visibility: "org", members: [[editor.id, "edit"]] });
    const there = await createPage(db(), editor, { spaceId: other.id, title: "There" });
    await expect(movePage(db(), editor, a.id, { parentId: there.id, afterId: null })).rejects.toThrow(/does not exist/);
    expect(await shape(editor, space.id)).toBe("A(A1) B");
  });
});

describe("the trash", () => {
  it("takes a page and its children together, and gives them back together", async () => {
    const { editor, reader, space } = await world();
    const a = await createPage(db(), editor, { spaceId: space.id, title: "A" });
    const a1 = await createPage(db(), editor, { spaceId: space.id, parentId: a.id, title: "A1" });
    await createPage(db(), editor, { spaceId: space.id, parentId: a1.id, title: "A1x" });
    await createPage(db(), editor, { spaceId: space.id, title: "B" });
    await expect(trashPage(db(), reader, a.id)).rejects.toThrow(/not edit/);

    await trashPage(db(), editor, a.id);
    expect(await shape(editor, space.id)).toBe("B");
    expect((await trashedPages(db(), editor, space.id))!.map((p) => p.title)).toEqual(["A"]);
    expect((await getPage(db(), editor, a1.id))!.trashedAt).not.toBeNull();

    await restorePage(db(), editor, a.id);
    expect(await shape(editor, space.id)).toBe("A(A1(A1x)) B");
    expect(await trashedPages(db(), editor, space.id)).toEqual([]);
  });

  it("restores a child whose parent is still in the trash to the top level, and lists separately trashed pages apart", async () => {
    const { editor, space } = await world();
    const a = await createPage(db(), editor, { spaceId: space.id, title: "A" });
    const a1 = await createPage(db(), editor, { spaceId: space.id, parentId: a.id, title: "A1" });
    await trashPage(db(), editor, a1.id);
    await trashPage(db(), editor, a.id);
    expect((await trashedPages(db(), editor, space.id))!.map((p) => p.title).sort()).toEqual(["A", "A1"]);
    await restorePage(db(), editor, a1.id);
    expect(await shape(editor, space.id)).toBe("A1");
  });

  it("restores only within the window", async () => {
    const { editor, space } = await world();
    const a = await createPage(db(), editor, { spaceId: space.id, title: "Old" });
    await trashPage(db(), editor, a.id);
    await db().update(pages).set({ trashedAt: sql`now() - interval '31 days'` }).where(eq(pages.id, a.id));
    expect(await trashedPages(db(), editor, space.id)).toEqual([]);
    await expect(restorePage(db(), editor, a.id)).rejects.toThrow(/30 days/);
  });
});

describe("favourites, recents and history", () => {
  it("lists favourites and recents newest first, without trashed pages", async () => {
    const { editor, reader, space } = await world();
    const a = await createPage(db(), editor, { spaceId: space.id, title: "A" });
    const b = await createPage(db(), editor, { spaceId: space.id, title: "B" });
    await setFavourite(db(), reader, a.id, true);
    await setFavourite(db(), reader, b.id, true);
    await setFavourite(db(), reader, b.id, true);
    expect((await favouritePages(db(), reader)).map((p) => p.title)).toEqual(["B", "A"]);
    await setFavourite(db(), reader, b.id, false);
    expect((await favouritePages(db(), reader)).map((p) => p.title)).toEqual(["A"]);

    await recordVisit(db(), reader, a.id);
    await recordVisit(db(), reader, b.id);
    await recordVisit(db(), reader, a.id);
    expect((await recentPages(db(), reader)).map((p) => p.title)).toEqual(["A", "B"]);

    await trashPage(db(), editor, a.id);
    expect(await favouritePages(db(), reader)).toEqual([]);
    expect((await recentPages(db(), reader)).map((p) => p.title)).toEqual(["B"]);
    await expect(setFavourite(db(), reader, a.id, true)).rejects.toThrow(/does not exist/);
  });

  it("keeps a favourite in an archived space, marked archived, and Home's recents too, while every other list of recents leaves it out", async () => {
    const { org, editor, reader, space } = await world();
    const other = await seedSpace(org, { visibility: "org", name: "Still open", members: [[editor.id, "edit"]] });
    const a = await createPage(db(), editor, { spaceId: space.id, title: "A" });
    const b = await createPage(db(), editor, { spaceId: other.id, title: "B" });
    for (const p of [a, b]) {
      await setFavourite(db(), reader, p.id, true);
      await recordVisit(db(), reader, p.id);
    }
    const marks = (rows: Awaited<ReturnType<typeof favouritePages>>) => rows.map((p) => [p.title, p.archived]).sort();
    expect(marks(await favouritePages(db(), reader))).toEqual([["A", false], ["B", false]]);

    await db().update(spaces).set({ archivedAt: new Date() }).where(eq(spaces.id, space.id));
    // The page still opens by its address, so the person's own lists keep it and say what it is.
    expect((await getPage(db(), reader, a.id))!.title).toBe("A");
    expect(marks(await favouritePages(db(), reader))).toEqual([["A", true], ["B", false]]);
    expect(marks(await recentPages(db(), reader, 8, { archived: "marked" }))).toEqual([["A", true], ["B", false]]);
    // What people browse and pick from (the sidebar, search, a room's picker) is as it was: not there.
    expect((await recentPages(db(), reader)).map((p) => p.title)).toEqual(["B"]);

    // A deleted space's pages are in neither, for anyone.
    await db().update(spaces).set({ archivedAt: null, deletedAt: new Date() }).where(eq(spaces.id, space.id));
    expect(marks(await favouritePages(db(), reader))).toEqual([["B", false]]);
    expect(marks(await recentPages(db(), reader, 8, { archived: "marked" }))).toEqual([["B", false]]);
  });

  it("names a version's authors, channel and note", async () => {
    const { editor, reader, space } = await world();
    const { id } = await createPage(db(), editor, { spaceId: space.id, title: "Notes" });
    expect(await pageHistory(db(), reader, id)).toMatchObject([{ number: 1, channel: "editor", note: null, authors: ["Ada Editor"] }]);
  });
});

describe("a right taken away between the check and the change", () => {
  /** The database as the caller holds it, where `lost` happens after the first check and just before the change's transaction opens. */
  const racing = (lost: () => Promise<unknown>) => {
    const real = db();
    return new Proxy(real, {
      get(target, key) {
        if (key === "transaction")
          return async (fn: Parameters<typeof real.transaction>[0]) => {
            await lost();
            return real.transaction(fn);
          };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as typeof real;
  };

  it("stops a rename, a move, a trash and a restore: each reads the right again under the space's lock", async () => {
    const org = await seedOrg();
    const editor = await seedPerson(org, { name: "Ada Editor" });
    const space = await seedSpace(org, { visibility: "private", members: [[editor.id, "edit"]] });
    const a = await createPage(db(), editor, { spaceId: space.id, title: "Alpha" });
    const b = await createPage(db(), editor, { spaceId: space.id, title: "Bravo" });
    const binned = await createPage(db(), editor, { spaceId: space.id, title: "Binned" });
    await trashPage(db(), editor, binned.id);
    const rowOf = async (id: string) => (await db().select({ title: pages.title, parentId: pages.parentId, trashed: sql<boolean>`${pages.trashedAt} is not null` }).from(pages).where(eq(pages.id, id)))[0]!;
    const before = [await rowOf(a.id), await rowOf(b.id), await rowOf(binned.id)];
    const member = and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.userId, editor.id));
    const changes = (via: ReturnType<typeof db>) => [
      () => renamePage(via, editor, a.id, "Renamed"),
      () => movePage(via, editor, a.id, { parentId: b.id }),
      () => trashPage(via, editor, a.id),
      () => restorePage(via, editor, binned.id),
    ];

    // Removed from a private space: the page is no longer theirs to find.
    for (const [i] of changes(db()).entries()) {
      const removed = racing(() => db().delete(spaceMembers).where(member));
      await expect(changes(removed)[i]!()).rejects.toThrow(/does not exist, or you cannot open it/);
      await db().insert(spaceMembers).values({ organisationId: org.id, spaceId: space.id, userId: editor.id, spaceRight: "edit" });
    }
    // Lowered to a reader, and the space archived: refused in each one's own words.
    for (const [i] of changes(db()).entries()) {
      const lowered = racing(() => db().update(spaceMembers).set({ spaceRight: "read" }).where(member));
      await expect(changes(lowered)[i]!()).rejects.toThrow(/You can read this space but not edit it/);
      await db().update(spaceMembers).set({ spaceRight: "edit" }).where(member);
      const archived = racing(() => db().update(spaces).set({ archivedAt: new Date() }).where(eq(spaces.id, space.id)));
      await expect(changes(archived)[i]!()).rejects.toThrow(/archived/);
      await db().update(spaces).set({ archivedAt: null }).where(eq(spaces.id, space.id));
    }
    expect([await rowOf(a.id), await rowOf(b.id), await rowOf(binned.id)]).toEqual(before);

    // With the right kept, each still does what it did.
    await renamePage(db(), editor, a.id, "Renamed");
    await movePage(db(), editor, a.id, { parentId: b.id });
    await restorePage(db(), editor, binned.id);
    await trashPage(db(), editor, a.id);
    expect([await rowOf(a.id), await rowOf(binned.id)]).toEqual([{ title: "Renamed", parentId: b.id, trashed: true }, { title: "Binned", parentId: null, trashed: false }]);
  });
});
