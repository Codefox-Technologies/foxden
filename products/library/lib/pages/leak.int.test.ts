import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { getSpace, listSpaces, type Viewer } from "@/lib/spaces/access";
import { addMemberByEmail, listMembers, setAiWritesDirectly, setMemberRight, setSpaceVisibility } from "@/lib/spaces/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { pageFacts, pagesInside, spaceSummaries, spaceTree } from "./overview";
import { recordVisit, setFavourite } from "./personal";
import { pagesTitled } from "@/lib/search/query";
import { favouritePages, getPage, pageHistory, readablePages, recentPages, spacePages, spacesWithPages, trashedPages } from "./queries";
import { createPage, movePage, renamePage, restorePage, trashPage } from "./write";

/**
 * The permission rule (§7.5) for every query and write the shell has: a reader never learns the
 * title, path or existence of a page in a space they cannot read. Three people try: a member of the
 * same organisation with no row in the space, that organisation's admin (a private space is its
 * members' alone, admins included), and an admin of another organisation, who must not even see the
 * first organisation's `org` spaces. A client space narrowed to private is held to the same rule.
 */

const db = () => getDb();
const SECRET = "Acquisition of Apex Rigging";

let owner: Viewer;
let outsiders: Array<[string, Viewer]>;
let secret: { id: string; slug: string };
let client: { id: string; slug: string };
let open: { id: string; slug: string };
let page: { id: string };
let child: { id: string };
let trashed: { id: string };
let clientPage: { id: string };
let openPage: { id: string };

beforeAll(async () => {
  const orgA = await seedOrg();
  owner = await seedPerson(orgA);
  const member = await seedPerson(orgA);
  const admin = await seedPerson(orgA, { role: "admin" });
  const foreignAdmin = await seedPerson(await seedOrg(), { role: "admin" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreignAdmin]];

  secret = await seedSpace(orgA, { name: `${SECRET} space`, visibility: "private", members: [[owner.id, "manage"]] });
  client = await seedSpace(orgA, { kind: "client", name: `${SECRET} client`, visibility: "private", members: [[owner.id, "manage"]] });
  // Both of the first organisation's outsiders may edit an open space, so a write that names the
  // secret page from there is refused for the secret page and not for want of a right.
  open = await seedSpace(orgA, { name: "Handbook", visibility: "org", members: [[owner.id, "manage"], [member.id, "edit"], [admin.id, "edit"]] });
  page = await createPage(db(), owner, { spaceId: secret.id, title: SECRET });
  child = await createPage(db(), owner, { spaceId: secret.id, parentId: page.id, title: `${SECRET}, terms` });
  trashed = await createPage(db(), owner, { spaceId: secret.id, title: `${SECRET}, draft` });
  await trashPage(db(), owner, trashed.id);
  clientPage = await createPage(db(), owner, { spaceId: client.id, title: `${SECRET}, client notes` });
  openPage = await createPage(db(), owner, { spaceId: open.id, title: "Holidays" });

  // The member could read the secret space once: they visited and favourited, then lost their row.
  await setMemberRight(db(), owner, secret.id, member.id, "read");
  await recordVisit(db(), member, page.id);
  await setFavourite(db(), member, page.id, true);
  await setMemberRight(db(), owner, secret.id, member.id, null);
});

const leaks = (value: unknown) => JSON.stringify(value).includes(SECRET);
const hidden = [() => secret.id, () => client.id];

describe.each([0, 1, 2])("nothing of a space they cannot read reaches %#", (i) => {
  const who = () => outsiders[i]![1];

  it("in the space lists and lookups", async () => {
    const spaces = await listSpaces(db(), who());
    expect(leaks(spaces)).toBe(false);
    for (const id of hidden) {
      expect(await getSpace(db(), who(), { id: id() })).toBeNull();
      expect(await listMembers(db(), who(), id())).toBeNull();
      expect(await trashedPages(db(), who(), id())).toBeNull();
    }
    expect(await getSpace(db(), who(), { slug: secret.slug })).toBeNull();
  });

  it("in the tree, the palette, a page, its history and its breadcrumbs", async () => {
    expect(leaks(await readablePages(db(), who()))).toBe(false);
    for (const p of [page, child, trashed, clientPage]) {
      expect(await getPage(db(), who(), p.id)).toBeNull();
      expect(await pageHistory(db(), who(), p.id)).toBeNull();
    }
    // The rail's trees, fetched a space at a time, whether a space folds open, and Ctrl K's pages by name.
    const withPages = await spacesWithPages(db(), who());
    for (const id of hidden) {
      expect(await spacePages(db(), who(), id())).toEqual([]);
      expect(withPages.has(id())).toBe(false);
    }
    expect(leaks(await pagesTitled(db(), who(), SECRET))).toBe(false);
    // The owner, who can read them, is told.
    expect((await spacesWithPages(db(), owner)).has(secret.id)).toBe(true);
    expect((await pagesTitled(db(), owner, "apex acquisition")).map((p) => p.title).sort()).toEqual([SECRET, `${SECRET}, client notes`, `${SECRET}, terms`]);
  });

  it("in home's space counts, a space's page list, the pages inside a page and what each page is", async () => {
    const summaries = await spaceSummaries(db(), who());
    for (const id of hidden) {
      expect(summaries.has(id())).toBe(false);
      expect(await spaceTree(db(), who(), id())).toEqual([]);
    }
    expect((await pageFacts(db(), who(), [page.id, child.id, trashed.id, clientPage.id])).size).toBe(0);
    expect(await pagesInside(db(), who(), { id: page.id, spaceId: secret.id })).toEqual([]);
    // The owner, who can read them, is told.
    expect((await spaceSummaries(db(), owner)).get(secret.id)).toMatchObject({ pages: 2 });
    expect((await spaceTree(db(), owner, secret.id)).map((p) => p.title).sort()).toEqual([SECRET, `${SECRET}, terms`]);
    expect((await pageFacts(db(), owner, [page.id, trashed.id])).size).toBe(2);
    expect((await pagesInside(db(), owner, { id: page.id, spaceId: secret.id })).map((p) => p.title)).toEqual([`${SECRET}, terms`]);
  });

  it("in recents and favourites, even after a visit and a favourite made while they could read it", async () => {
    expect(leaks(await recentPages(db(), who()))).toBe(false);
    expect(leaks(await favouritePages(db(), who()))).toBe(false);
  });

  it("through every write, refused as not found without the title", async () => {
    const attempts: Array<() => Promise<unknown>> = [
      () => createPage(db(), who(), { spaceId: secret.id, title: "x" }),
      () => createPage(db(), who(), { spaceId: open.id, parentId: page.id, title: "x" }),
      () => renamePage(db(), who(), page.id, "x"),
      () => movePage(db(), who(), page.id, { parentId: null, afterId: null }),
      () => movePage(db(), who(), openPage.id, { parentId: page.id, afterId: null }),
      () => trashPage(db(), who(), child.id),
      () => restorePage(db(), who(), trashed.id),
      () => setFavourite(db(), who(), clientPage.id, true),
      () => setMemberRight(db(), who(), secret.id, who().id, "manage"),
      () => addMemberByEmail(db(), who(), client.id, "anyone@example.test", "read"),
      () => setSpaceVisibility(db(), who(), secret.id, "org"),
      () => setAiWritesDirectly(db(), who(), client.id, true),
    ];
    for (const attempt of attempts) {
      const error = await attempt().then(() => null, (e: Error) => e);
      expect(error?.message).toMatch(/does not exist, or you cannot open it/);
      expect(leaks(error?.message)).toBe(false);
    }
    // And nothing moved: the owner's tree is as it was.
    expect((await getPage(db(), owner, child.id))!.trashedAt).toBeNull();
  });
});

it("another organisation's admin does not see even the first organisation's org-wide spaces", async () => {
  const foreign = outsiders[2]![1];
  expect(await getSpace(db(), foreign, { id: open.id })).toBeNull();
  expect(await getPage(db(), foreign, openPage.id)).toBeNull();
  expect((await readablePages(db(), foreign)).some((p) => p.id === openPage.id)).toBe(false);
  // While the same organisation's member reads them.
  expect(await getPage(db(), outsiders[0]![1], openPage.id)).not.toBeNull();
});
