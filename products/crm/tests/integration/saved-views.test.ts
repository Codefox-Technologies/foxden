import { afterAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, sql } from "@/db/client";
import * as s from "@/db/schema";
import { newId } from "@/common/ids";
import { deleteView, listSavedViews, pinView, saveView } from "@/modules/saved-views/service";

afterAll(() => sql.end({ timeout: 5 }));

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function fixture(run: (tx: Tx) => Promise<void>) {
  const rollback = new Error("rollback fixture");
  try {
    await db.transaction(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
}

async function person(tx: Tx, role: "admin" | "member") {
  const id = newId("usr");
  await tx.insert(s.users).values({ id, email: `${id}@example.test`, name: role, role });
  return { id, role };
}

/** Corwin: saved views on every list, personal or shared, with favourites. */
it("saves a view of what is on screen, lists it, and pins it for its owner alone", async () =>
  fixture(async (tx) => {
    const ada = await person(tx, "member");
    const bo = await person(tx, "member");
    const view = await saveView(tx, ada, { list: "leads", name: " My overdue Dubai leads ", query: "?page=2&region=Dubai&owner=" + ada.id });
    expect(view).toMatchObject({
      list: "leads",
      name: "My overdue Dubai leads",
      query: `owner=${ada.id}&region=Dubai`,
      href: `/leads?owner=${ada.id}&region=Dubai`,
      visibility: "private",
      mine: true,
      pinned: false,
      canEdit: true,
      canDelete: true,
    });
    expect((await pinView(tx, ada, view.id)).pinned).toBe(true);
    expect((await pinView(tx, ada, view.id)).pinned).toBe(true); // pinning twice is one pin
    expect(await listSavedViews(tx, ada, "leads")).toMatchObject([{ id: view.id, pinned: true }]);
    expect(await listSavedViews(tx, ada, "deals")).toEqual([]);

    // A member never sees another member's private view, by list or by id.
    expect(await listSavedViews(tx, bo)).toEqual([]);
    await expect(pinView(tx, bo, view.id)).rejects.toThrow(/No saved view .* that you can see/);
    await expect(saveView(tx, bo, { viewId: view.id, name: "Mine now" })).rejects.toThrow(/No saved view/);

    // Changing it keeps the list and refuses a param the list does not read.
    await expect(saveView(tx, ada, { viewId: view.id, query: "stage=won" })).rejects.toThrow(/a leads view does not keep stage\. It keeps q, status/);
    expect(await saveView(tx, ada, { viewId: view.id, query: "status=" })).toMatchObject({ query: "status=", name: "My overdue Dubai leads" });
    const audit = await tx.select().from(s.auditEvents).where(eq(s.auditEvents.entityId, view.id));
    expect(audit.map((a) => a.action).sort()).toEqual(["saved_view.created", "saved_view.updated"]);
  }));

it("lets only a manager share a view with everyone, and only the owner or a manager delete a shared one", async () =>
  fixture(async (tx) => {
    const admin = await person(tx, "admin");
    const ada = await person(tx, "member");
    const bo = await person(tx, "member");
    await expect(saveView(tx, ada, { list: "tasks", name: "Team", visibility: "org" })).rejects.toThrow(/Only managers share a view/);
    const own = await saveView(tx, ada, { list: "tasks", name: "Mine" });
    await expect(saveView(tx, ada, { viewId: own.id, visibility: "org" })).rejects.toThrow(/Only managers share a view/);

    const team = await saveView(tx, admin, { list: "deals", name: "Closing this month", query: "view=table&focus=closing", visibility: "org" });
    expect(await listSavedViews(tx, bo)).toMatchObject([{ id: team.id, mine: false, canEdit: false, canDelete: false }]);
    await pinView(tx, ada, team.id);
    await pinView(tx, bo, team.id);
    await expect(saveView(tx, bo, { viewId: team.id, name: "Mine now" })).rejects.toThrow(/Only the person who saved a view changes it/);
    await expect(deleteView(tx, bo, team.id)).rejects.toThrow(/Only the person who saved a view deletes it/);

    // An admin deletes a shared view they did not save, and every pin of it goes too.
    const other = await person(tx, "admin");
    expect((await listSavedViews(tx, other)).find((v) => v.id === team.id)).toMatchObject({ canEdit: false, canDelete: true });
    await deleteView(tx, other, team.id);
    expect(await tx.select().from(s.savedViewPins).where(eq(s.savedViewPins.viewId, team.id))).toEqual([]);
    expect(await listSavedViews(tx, bo)).toEqual([]);
    // But not another member's private one.
    await expect(deleteView(tx, other, own.id)).rejects.toThrow(/No saved view/);
  }));

/** Corwin: the Opportunities table's sort, the two partner lists, and the owner's own order. */
it("saves and reopens an Opportunities view with its table sort, and a Partners view", async () =>
  fixture(async (tx) => {
    const ada = await person(tx, "member");
    const bo = await person(tx, "member");
    const closing = await saveView(tx, ada, { list: "deals", name: "Biggest first", query: "/deals?view=table&focus=closing&sort=value&dir=desc&page=2" });
    expect(closing).toMatchObject({ query: "focus=closing&view=table&sort=value&dir=desc", href: "/deals?focus=closing&view=table&sort=value&dir=desc" });
    // Keep what is on screen now: the same view, sorted another way.
    expect(await saveView(tx, ada, { viewId: closing.id, query: "view=table&focus=closing&sort=expectedClose&dir=asc" })).toMatchObject({
      href: "/deals?focus=closing&view=table&sort=expectedClose&dir=asc",
    });

    const active = await saveView(tx, ada, { list: "partners", name: "Active in Dubai", query: "status=active&region=Dubai&sort=name&dir=asc" });
    const referrals = await saveView(tx, ada, { list: "partnerLeads", name: "All referrals", query: "status=&kind=referral" });
    expect(active.href).toBe("/partners?status=active&region=Dubai&sort=name&dir=asc");
    expect(referrals.href).toBe("/partner-leads?status=&kind=referral");
    await expect(saveView(tx, ada, { list: "partners", name: "Odd", query: "next=none" })).rejects.toThrow(/a partners view does not keep next/);
    expect((await pinView(tx, ada, active.id)).pinned).toBe(true);
    expect(await listSavedViews(tx, ada, "partners")).toMatchObject([{ id: active.id, pinned: true }]);
    // Another member's key, as over MCP, sees none of her private ones.
    expect(await listSavedViews(tx, bo, "partners")).toEqual([]);
    await expect(pinView(tx, bo, active.id)).rejects.toThrow(/No saved view/);
  }));

it("lets the owner put their views of a list in their own order, the rest staying A to Z after them", async () =>
  fixture(async (tx) => {
    const ada = await person(tx, "member");
    const bo = await person(tx, "member");
    const names = ["Alpha", "Bravo", "Charlie"];
    const ids: string[] = [];
    for (const name of names) ids.push((await saveView(tx, ada, { list: "contacts", name })).id);
    const order = async () => (await listSavedViews(tx, ada, "contacts")).map((v) => v.name);
    expect(await order()).toEqual(["Alpha", "Bravo", "Charlie"]);

    await saveView(tx, ada, { viewId: ids[2]!, position: 1 });
    expect(await order()).toEqual(["Charlie", "Alpha", "Bravo"]);
    await saveView(tx, ada, { viewId: ids[2]!, position: 2 });
    expect(await order()).toEqual(["Alpha", "Charlie", "Bravo"]);
    await saveView(tx, ada, { viewId: ids[0]!, position: 99 });
    expect(await order()).toEqual(["Charlie", "Bravo", "Alpha"]);
    // A view saved since has no place yet, so it comes last.
    await saveView(tx, ada, { list: "contacts", name: "Aardvark" });
    expect(await order()).toEqual(["Charlie", "Bravo", "Alpha", "Aardvark"]);

    await expect(saveView(tx, ada, { viewId: ids[0]!, position: 0 })).rejects.toThrow(/position: send a whole number from 1/);
    await expect(saveView(tx, bo, { viewId: ids[0]!, position: 1 })).rejects.toThrow(/No saved view/);
  }));

/** Corwin: "Save as new view" on a list saves in one click, named from the filters (save_view without a name). */
it("names a new view from its filters when it is saved without a name", async () =>
  fixture(async (tx) => {
    const ada = await person(tx, "member");
    await tx.update(s.users).set({ name: "Bastian Test" }).where(eq(s.users.id, ada.id));
    const view = await saveView(tx, ada, { list: "leads", query: `owner=${ada.id}&status=contacted` });
    expect(view.name).toBe("Owner: Bastian Test · Status: Contacted");
    expect((await saveView(tx, ada, { list: "deals", query: "" })).name).toBe("Everything");
    await expect(saveView(tx, ada, { list: "leads", name: "  ", query: "" })).rejects.toThrow(/give the view a name/);
  }));

// Corwin: a board's card fields and its total under each column, kept by a view like its grouping.
it("saves a board with its card fields and column total, as the board's Edit does", async () =>
  fixture(async (tx) => {
    const ada = await person(tx, "member");
    const view = await saveView(tx, ada, { list: "companies", name: "By size", query: "region=Dubai", board: { group: "companySize", fields: ["owner", "location"], total: "openDeals" } });
    expect(new URLSearchParams(view.query).get("view")).toBe("board");
    expect(Object.fromEntries(new URLSearchParams(view.query))).toMatchObject({ region: "Dubai", group: "companySize", fields: "owner,location", total: "openDeals" });
    // Changing one part keeps the rest; [] is a card with no fields, null only the count.
    const after = await saveView(tx, ada, { viewId: view.id, board: { fields: [], total: null } });
    expect(Object.fromEntries(new URLSearchParams(after.query))).toEqual({ region: "Dubai", view: "board", group: "companySize", fields: "-" });
    // The opportunities board opens as a board and totals its own value.
    const deals = await saveView(tx, ada, { list: "deals", name: "Cards", board: { fields: ["value", "contact"] } });
    expect(deals.query).toBe("fields=value%2Ccontact");
    await expect(saveView(tx, ada, { list: "deals", name: "Odd", board: { total: "value" } })).rejects.toThrow(/already totals/);
    await expect(saveView(tx, ada, { list: "tasks", name: "Odd", board: {} })).rejects.toThrow(/tasks has no board/);
    // A group the board does not group by is refused with the ones it does (smoke test).
    await expect(saveView(tx, ada, { list: "deals", name: "Odd", query: "view=board&group=job_type" })).rejects.toThrow(
      "group: the deals board groups by stage, owner, brand, source, not “job_type”.",
    );
    await expect(saveView(tx, ada, { viewId: view.id, board: { group: "nowhere" } })).rejects.toThrow(/group: the companies board groups by .*companySize.*not “nowhere”/);
    expect((await saveView(tx, ada, { list: "deals", name: "By owner", query: "group=owner" })).query).toBe("group=owner");
  }));
