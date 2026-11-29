import { beforeAll, describe, expect, it } from "vitest";
import { db, page, save } from "@/lib/links/test-fixtures";
import type { Viewer } from "@/lib/spaces/access";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { getPage } from "./queries";
import { pagePreview } from "./preview";

/**
 * The side preview (components/preview) holds the page route's rule (§7.5): it finds a page through `getPage`,
 * so whoever gets a 404 at /p/<id> gets null here, and nothing of the page's text, title or place.
 */

const WORD = "zanzibar";

let owner: Viewer;
let outsiders: Array<[string, Viewer]>;
let secretPage: string;
let secretChild: string;
let openPage: string;

beforeAll(async () => {
  const orgA = await seedOrg();
  owner = await seedPerson(orgA);
  const member = await seedPerson(orgA);
  const admin = await seedPerson(orgA, { role: "admin" });
  const foreignAdmin = await seedPerson(await seedOrg(), { role: "admin" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreignAdmin]];

  const open = await seedSpace(orgA, { name: "Handbook", visibility: "org", members: [[owner.id, "manage"], [member.id, "edit"], [admin.id, "edit"]] });
  const secret = await seedSpace(orgA, { name: "Board", visibility: "private", members: [[owner.id, "manage"]] });
  openPage = await page(owner, open.id, "Budget", "The yearly budget.\n");
  secretPage = await page(owner, secret.id, "Acquisition", `The ${WORD} terms.\n`);
  secretChild = await page(owner, secret.id, "Memo", "Follows on.\n", secretPage);
});

it("reads a doc the viewer can open: its place, its newest version and the pages inside it", async () => {
  const p = await pagePreview(db(), owner, secretPage);
  expect(p).toMatchObject({ id: secretPage, title: "Acquisition", kind: "doc", trashed: false, space: { name: "Board" }, crumbs: [], inside: [{ id: secretChild, title: "Memo" }] });
  expect(p!.markdown).toContain(WORD);
  expect(p!.version).toMatchObject({ latest: true });
  expect(await pagePreview(db(), owner, secretChild)).toMatchObject({ crumbs: [{ id: secretPage, title: "Acquisition" }], inside: [] });
});

it("reads an older version when asked, and the newest for a number past it", async () => {
  await save(owner, openPage, "The revised budget.\n");
  const newest = await pagePreview(db(), owner, openPage);
  expect(newest!.markdown).toContain("revised");
  const first = await pagePreview(db(), owner, openPage, { version: newest!.version!.number - 1 });
  expect(first).toMatchObject({ version: { number: newest!.version!.number - 1, latest: false } });
  expect(first!.markdown).toContain("yearly");
  expect(await pagePreview(db(), owner, openPage, { version: 9999 })).toMatchObject({ version: newest!.version, markdown: newest!.markdown });
});

describe.each([0, 1, 2])("is null wherever the page route is a 404, for %#", (i) => {
  const who = () => outsiders[i]![1];
  it("for a page in a space they cannot read", async () => {
    expect(await getPage(db(), who(), secretPage)).toBeNull();
    expect(await pagePreview(db(), who(), secretPage)).toBeNull();
    expect(await pagePreview(db(), who(), secretChild)).toBeNull();
  });
  it("and reads what they can", async () => {
    const p = await pagePreview(db(), who(), openPage);
    if (i < 2) expect(p).toMatchObject({ id: openPage, title: "Budget" });
    else expect(p).toBeNull();
  });
});
