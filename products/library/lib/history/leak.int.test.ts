import { randomId } from "@codefox/shared/ids/index.ts";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { recordVisit } from "@/lib/pages/personal";
import { createPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { setMemberRight } from "@/lib/spaces/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { versionRows, write } from "@/lib/write/test-fixtures";
import { moveToSpace, planMove } from "@/lib/write/move";
import { compareVersions, versionMarkdown } from "./compare";
import { changedSince, name, restore, versionHistory } from "./history";

/**
 * The permission rule (§7.5) for history, compare, restore, naming, "what changed since I last looked"
 * and moving: a reader without access to a page learns nothing of it, its versions or its authors, and
 * a version list or comparison never reaches a version of a page the viewer cannot read. Three people
 * try, as in lib/pages/leak.int.test.ts: a member with no row (who could read the space once, and
 * visited), the organisation's admin, and another organisation's admin.
 */

const db = () => getDb();
const SECRET = "Acquisition of Apex Rigging";
const as = (v: Viewer) => ({ ...v, kind: "person" as const });

let owner: Viewer;
let outsiders: Array<[string, Viewer]>;
let secretPage: string;
let openPage: string;
let open: { id: string };

beforeAll(async () => {
  const org = await seedOrg();
  owner = await seedPerson(org, { name: "Owen Owner" });
  const member = await seedPerson(org);
  const admin = await seedPerson(org, { role: "admin" });
  const foreignAdmin = await seedPerson(await seedOrg(), { role: "admin" });
  outsiders = [["a member without a row", member], ["the organisation's admin", admin], ["another organisation's admin", foreignAdmin]];

  const secret = await seedSpace(org, { name: `${SECRET} space`, visibility: "private", members: [[owner.id, "manage"]] });
  open = await seedSpace(org, { name: "Handbook", visibility: "org", members: [[owner.id, "manage"], [member.id, "edit"], [admin.id, "edit"]] });
  secretPage = (await createPage(db(), owner, { spaceId: secret.id, title: SECRET })).id;
  openPage = (await createPage(db(), owner, { spaceId: open.id, title: "Holidays" })).id;
  const save = async (pageId: string, markdown: string) => {
    const r = await write({ organisationId: org.id, pageId, userId: owner.id }, markdown, pageId === secretPage ? { note: `${SECRET} note` } : {});
    if (!r.ok) throw new Error(r.message);
  };
  await save(secretPage, `${SECRET}, first terms.\n`);
  await save(openPage, "Twenty-five days.\n");
  // The member could read the secret page once and visited it; then lost their row, and the page moved on.
  await setMemberRight(db(), owner, secret.id, member.id, "read");
  await recordVisit(db(), member, secretPage);
  await setMemberRight(db(), owner, secret.id, member.id, null);
  await save(secretPage, `${SECRET}, second terms.\n`);
  await save(secretPage, `${SECRET}, third terms.\n`);
  await name(db(), as(owner), { pageId: secretPage, version: 3, name: `${SECRET}, sent` });
});

const leaks = (value: unknown) => JSON.stringify(value ?? null).includes(SECRET);

describe.each([0, 1, 2])("nothing of a page they cannot read reaches %#", (i) => {
  const who = () => outsiders[i]![1];

  it("through its history, a comparison, a download or the changed-since offer", async () => {
    expect(await versionHistory(db(), who(), secretPage)).toBeNull();
    for (const [a, b] of [[1, 2], [2, 4], [1, 1]]) expect(await compareVersions(db(), who(), secretPage, a!, b!)).toBeNull();
    for (const n of [1, 2, 3, 4]) expect(await versionMarkdown(db(), who(), secretPage, n)).toEqual({ ok: false, reason: "not-found" });
    expect(await changedSince(db(), who(), secretPage, 1)).toBeNull();
    expect(await planMove(as(who()), secretPage)).toBeNull();
  });

  it("through a version list or a comparison of a page they can read, whatever version numbers they ask for", async () => {
    if (i === 2) return; // another organisation reads nothing of the first, the open page included
    const history = await versionHistory(db(), who(), openPage);
    expect(history!.versions.map((v) => v.number)).toEqual([2, 1]);
    expect(leaks(history)).toBe(false);
    // The secret page has a version 4; this page does not, so there is nothing to compare.
    expect(await compareVersions(db(), who(), openPage, 1, 4)).toBeNull();
    expect(leaks(await compareVersions(db(), who(), openPage, 1, 2))).toBe(false);
  });

  it("through every write, refused as not found without the title, and nothing changes", async () => {
    const attempts: Array<() => Promise<unknown>> = [
      () => restore(db(), as(who()), { pageId: secretPage, version: 1, baseVersion: 4, idempotencyKey: randomId() }),
      () => name(db(), as(who()), { pageId: secretPage, version: 2, name: "Mine" }),
      () => moveToSpace({ person: as(who()), pageId: secretPage, spaceId: open.id, withHistory: true }).then((r) => (r.ok ? r : Promise.reject(new Error(r.message)))),
    ];
    for (const attempt of attempts) {
      const error = await attempt().then(() => null, (e: Error) => e);
      expect(error?.message).toMatch(/does not exist, or you cannot open it/);
      expect(leaks(error?.message)).toBe(false);
    }
    expect((await versionRows(secretPage)).map((v) => [v.number, v.name])).toEqual([[1, null], [2, null], [3, `${SECRET}, sent`], [4, null]]);
  });
});

it("the owner, who can read it, sees all of it", async () => {
  expect((await versionHistory(db(), owner, secretPage))!.versions).toHaveLength(4);
  expect(await compareVersions(db(), owner, secretPage, 2, 4)).toMatchObject({ kind: "doc" });
});
