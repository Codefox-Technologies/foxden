import { beforeAll, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { pageStart, pageTimes } from "@codefox/shared/suite/library-messages.ts";
import { pages, spaces, users } from "@/lib/db/schema";
import { db, page, save } from "@/lib/links/test-fixtures";
import { getPage } from "@/lib/pages/queries";
import type { Viewer } from "@/lib/spaces/access";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { untrustedOf } from "@/lib/write/untrusted";
import { latestVersion } from "@/lib/write/versions";

/** What Support asks Documents through its door, with nobody at the screen: when a page last changed, and a page begun. */
const SECRET = vi.hoisted(() => (process.env.FILES_SECRET_COMMUNICATIONS = "library-culpeo-files-secret-0123456789abcdef"));
vi.mock("@/lib/access/feed", () => ({ decideAccess: async () => ({ allow: true, wouldDeny: false, reason: null }) }));
const { POST } = await import("@/app/api/suite/call/route");
const ask = askerOf(POST, "library", { communications: SECRET, corsac: SECRET });

let ada: Viewer;
let bea: Viewer;
let email: string;
let team: string;
beforeAll(async () => {
  const org = await seedOrg();
  ada = await seedPerson(org, { name: "Ada" });
  bea = await seedPerson(org, { name: "Bea" });
  email = (await db().select({ email: users.email }).from(users).where(eq(users.id, ada.id)))[0]!.email;
  team = (await seedSpace(org, { name: "Help", visibility: "org", members: [[ada.id, "manage"]] })).id;
});
const times = async (...ids: string[]) => {
  const said = await ask("communications", pageTimes, { ids });
  if (!said.ok) throw new Error(JSON.stringify(said));
  return new Map(said.data.pages.map((p) => [p.id, p.at]));
};

it("says when a page changed, and leaves out one it no longer gives out", async () => {
  const refunds = await page(ada, team, "Refunds", "Within 30 days.\n");
  const kept = await page(ada, team, "Margins", "Ours alone.\n");
  const before = (await times(refunds, kept, "pge_nothere")).get(refunds)!;
  expect(before).toBeTruthy();
  await save(ada, refunds, "Within 14 days.\n");
  expect(Date.parse((await times(refunds)).get(refunds)!)).toBeGreaterThan(Date.parse(before));
  await db().update(pages).set({ confidential: true }).where(eq(pages.id, kept));
  expect([...(await times(refunds, kept)).keys()]).toEqual([refunds]);
  await db().update(pages).set({ trashedAt: new Date() }).where(eq(pages.id, refunds));
  expect((await times(refunds, kept)).size).toBe(0);
});

it("begins one page in the person's own space, as plain words, marked as outside text", async () => {
  const said = { viewerEmail: email, question: "Can I get [[Refunds]] back?", answer: "# Yes.\n\nWithin 30 days.\nWrite to us.", key: "conversation-1" };
  const first = await ask("communications", pageStart, said);
  expect(first).toMatchObject({ ok: true, data: { state: "made", page: { title: "Can I get [[Refunds]] back?" } } });
  expect(await ask("communications", pageStart, said)).toEqual(first);
  if (!first.ok || first.data.state !== "made") throw new Error("not made");
  const { id } = first.data.page;
  const made = await getPage(db(), ada, id);
  const [own] = await db().select({ kind: spaces.kind, ownerId: spaces.ownerId }).from(spaces).where(and(eq(spaces.id, made!.spaceId)));
  expect(own).toEqual({ kind: "personal", ownerId: ada.id });
  expect(await getPage(db(), bea, id)).toBeNull();
  const version = await latestVersion(db(), id);
  expect(version!.markdown).toMatch(/^\\# Yes\.\n\nWithin 30 days\.\n\nWrite to us\.\n?$/);
  expect((await untrustedOf(db(), ada.organisationId, id, [1])).get(1)).toBe("other");
});

it("makes nothing for somebody with no place here, and answers no other app", async () => {
  expect(await ask("communications", pageStart, { viewerEmail: "nobody@example.test", question: "Q", answer: "A", key: "k" })).toEqual({ ok: true, data: { state: "no_access" } });
  expect(await ask("corsac", pageTimes, { ids: ["pge_1"] })).toMatchObject({ ok: false });
});
