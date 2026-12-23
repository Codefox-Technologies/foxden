import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { GET as previewRoute } from "@/app/api/pages/[id]/preview/route";
import { POST as linksRoute } from "@/app/api/suite/links/route";
import { SESSION_COOKIE } from "@/lib/auth/cookies";
import { createSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { spaces, spaceSlugAliases } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { closedLinksIn } from "./closed";
import { backlinks } from "./queries";
import { page } from "./test-fixtures";

/**
 * Whoever may open the private space sees the links as written; whoever may not is told which links to say
 * nothing of, and is told the same about a space and a page that never existed.
 */

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined) }),
}));
vi.mock("@/lib/access/feed", () => ({ decideAccess: async () => ({ allow: true, wouldDeny: false, reason: null }) }));

let ada: Viewer;
let bea: Viewer;
let notes: string;
let markdown: string;
let roster: string;
let quietSlug: string;
let teamId: string;
let secretId: string;
let closedToBea: string[];
let all: string[];

beforeAll(async () => {
  const org = await seedOrg();
  ada = await seedPerson(org, { name: "Ada" });
  bea = await seedPerson(org, { name: "Bea" });
  const team = await seedSpace(org, { name: "Delivery", visibility: "org", members: [[ada.id, "edit"]] });
  const quiet = await seedSpace(org, { name: "Quiet", visibility: "private", members: [[ada.id, "edit"]] });
  const secret = await page(ada, quiet.id, "Office closure", "The plan.\n");
  const open = await page(ada, team.id, "Roster", "Who is where.\n");
  roster = open;
  quietSlug = quiet.slug;
  teamId = team.id;
  secretId = secret;
  await page(ada, quiet.id, "Severance", "Terms.\n");
  closedToBea = [`/p/${secret}`, "/p/pge_zzzzzzzzzzzzzzzz", "nowhere:Plan", `${quiet.slug}:Severance`];
  all = [...closedToBea, `/p/${open}`, `${team.slug}:Roster`, "Roster", "fennec:Apex Rigging"];
  markdown = `See [Office closure](/p/${secret}#dates), [[${quiet.slug}:Severance]], [[nowhere:Plan]], [gone](/p/pge_zzzzzzzzzzzzzzzz), [Roster](/p/${open}), [[${team.slug}:Roster]], [[Roster]] and [[fennec:Apex Rigging]].\n\nEveryone is on the [[Roster]].\n\n# After [Office closure](/p/${secret})\n\nBack to the [[Roster]].\n`;
  notes = await page(ada, team.id, "Notes", markdown);
});

const signIn = async (who: Viewer) => void jar.set(SESSION_COOKIE, (await createSession(getDb(), who.id, {})).token);

describe("a link to a page the reader may not open", () => {
  it("is closed to a person without access, as one to nothing is, and open to a person with it", async () => {
    expect((await closedLinksIn(getDb(), bea, markdown)).sort()).toEqual(closedToBea.sort());
    expect((await closedLinksIn(getDb(), ada, markdown)).sort()).toEqual(["/p/pge_zzzzzzzzzzzzzzzz", "nowhere:Plan"]);
  });

  it("is said so by the route an open page asks", async () => {
    const ask = async (who: Viewer) => {
      await signIn(who);
      const res = await linksRoute(new Request("http://localhost/api/suite/links", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page: notes, targets: all }) }));
      expect(res.status).toBe(200);
      return ((await res.json()) as { closed: string[] }).closed.sort();
    };
    expect(await ask(bea)).toEqual(closedToBea.sort());
    expect(await ask(ada)).toEqual(["/p/pge_zzzzzzzzzzzzzzzz", "nowhere:Plan"]);
  });

  it("keeps its name out of what the pages it is written beside say links to them", async () => {
    const said = async (who: Viewer) => (await backlinks(getDb(), who, roster))!.map((l) => [l.context, l.heading]);
    const toBea = await said(bea);
    expect(JSON.stringify(toBea)).not.toMatch(/Office closure|Severance/);
    expect(toBea).toContainEqual(["Everyone is on the Roster.", null]);
    expect(toBea).toContainEqual(["Back to the Roster.", null]);
    expect(await said(ada)).toContainEqual(["Back to the Roster.", "After Office closure"]);
  });

  it("keeps out a name with a full stop or an ellipsis in it, and leaves a link to another server alone", async () => {
    const names = await page(ada, teamId, "Names", `See [Acme Inc. Severance terms](/p/${secretId}) and [[Roster]].\n\nSee [Plan](https://docs.example.net/p/pge_zzzzzzzzzzzzzzzz) and [[Roster]].\n\n# Next… [Office closure](/p/${secretId})\n\nThen the [[Roster]].\n`);
    const said = async (who: Viewer) => (await backlinks(getDb(), who, roster))!.filter((l) => l.from.id === names).map((l) => [l.context, l.heading]);
    expect(await said(bea)).toEqual([["", null], ["See Plan and Roster.", null], ["Then the Roster.", null]]);
    expect((await said(ada)).map(([, heading]) => heading)).toEqual([null, null, "Next… Office closure"]);
    expect(await closedLinksIn(getDb(), bea, `[[ ${quietSlug}:Severance]]\n`)).toHaveLength(1);
  });

  it("is not what a time, or a page of another Library, is taken for", async () => {
    const other = `[[10:30 standup]] and [Plan](https://docs.example.net/p/pge_zzzzzzzzzzzzzzzz).\n`;
    expect(await closedLinksIn(getDb(), bea, other)).toEqual([]);
  });

  it("follows the space's readers, by its old address too", async () => {
    const [space] = await getDb().select({ id: spaces.id, organisationId: spaces.organisationId }).from(spaces).where(eq(spaces.slug, quietSlug));
    await getDb().insert(spaceSlugAliases).values({ organisationId: space!.organisationId, spaceId: space!.id, slug: "quiet-before" });
    const link = "[[quiet-before:Severance]].\n";
    expect(await closedLinksIn(getDb(), ada, link)).toEqual([]);
    expect(await closedLinksIn(getDb(), bea, link)).toEqual(["quiet-before:Severance"]);
  });

  it("is said so with the page's preview", async () => {
    await signIn(bea);
    const res = await previewRoute(new Request(`http://localhost/api/pages/${notes}/preview`), { params: Promise.resolve({ id: notes }) });
    expect(((await res.json()) as { closed: string[] }).closed.sort()).toEqual(closedToBea.sort());
  });
});
