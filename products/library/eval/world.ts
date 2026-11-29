/**
 * The evaluation's world: a fresh install's organisation, made through the functions a real install uses, with
 * neutral fixture data. Every task gets a world of its own (a new organisation), so no task sees another's writes and
 * a run is the same whatever order the tasks run in.
 *
 * - What a fresh organisation starts with (`seedFreshOrganisation`, as provisioning gives its first person): the
 *   starter templates in "Templates", and "Wiki", every member reading it, with its instructions for agents, and
 *   "Company" (H7), where the brain files calls with no client.
 * - An admin, and an agent identity provisioned as Admin provisions one (`receiveMemberInvitation`: its owner is the
 *   admin, and it has a personal space). The agent is the evaluation's caller, through the `foxden` gateway's
 *   per-call token (`agentToken`, signed by the evaluation's own throwaway issuer, lib/test/suite-token.ts).
 * - Three client spaces made the way Fennec's company event makes them (`receiveCompanyEvent`): Northwind, Acme and
 *   Globex, in the "Clients" type, readable by everyone, managed by the admin, with no member row for the agent.
 * - Northwind holds an overview (the hub), a Meetings index, a call note and a proposal, linked; and a room on the
 *   proposal with one invitee, who read its pricing for four minutes and asked a question.
 * - A Handbook, a team space a person made on screen, readable by everyone: five linked pages, four of which say the
 *   free trial lasts 14 days, then three changes made after `since` (two edits and a new page).
 * - Policies, a space of a type the admin defined so that AI only suggests there (agents: suggest), readable by
 *   everyone and managed by the admin, holding its index page: where a person reviews what an agent adds.
 */
import { and, eq, sql } from "drizzle-orm";
import { buildFennecCompanyEvent } from "@codefox/shared/contracts/library-fennec.ts";
import { getDb } from "@/lib/db/client";
import { pages, spaceMembers, spaces } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { receiveMemberInvitation } from "@/lib/auth/members";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { receiveCompanyEvent } from "@/lib/integrations/fennec/client-spaces";
import { invite } from "@/lib/rooms/invitees";
import { addItem } from "@/lib/rooms/items";
import { createRoom, publishRoom } from "@/lib/rooms/rooms";
import { roomCall } from "@/lib/rooms/visits/ingest";
import { createSpace } from "@/lib/spaces/write";
import { FIRST_SPACE_NAME, seedFreshOrganisation } from "@/lib/templates/starters";
import { defineSpaceType } from "@/lib/spaces/types";
import { seedOrg, seedPerson, type Org } from "@/lib/test/shell-factories";
import type { SuiteTokenSigner } from "@/lib/test/suite-token";
import { writePage } from "@/lib/write/write";

export interface WorldSpace {
  id: string;
  slug: string;
  name: string;
}

export interface World {
  org: Org;
  admin: { id: string; organisationId: string; role: "admin"; email: string; name: string };
  agent: { id: string; organisationId: string; name: string };
  /** The agent's key: what the evaluation connects with. */
  /** A fresh gateway token for the agent, one per call. */
  agentToken: () => Promise<string>;
  clients: { northwind: WorldSpace & { companyId: string }; acme: WorldSpace & { companyId: string }; globex: WorldSpace & { companyId: string } };
  handbook: WorldSpace;
  /** The fresh install's first space, with its instructions for agents (release 5). */
  wiki: WorldSpace;
  /** A space whose type lets AI only suggest (release 3, item 6). */
  policies: WorldSpace;
  /** Page ids by title. */
  page: Record<string, string>;
  roomId: string;
  /** The time "what changed" asks from: after every seeded version but the three changes. */
  since: string;
}

/** The Handbook, as a person wrote it. Four pages say the trial lasts 14 days; "Holidays" does not mention it. */
export const HANDBOOK: Record<string, string> = {
  "Product overview": "# Product overview\n\nOur planning tool helps teams run their week. Every new customer starts with a free trial of 14 days.\n\nSee [[Pricing]] for plans and [[Onboarding]] for the first week.",
  Pricing: "# Pricing\n\nThree plans: Starter, Team and Business. The free trial lasts 14 days, then the customer picks a plan.\n\nBack to [[Product overview]].",
  Onboarding: "# Onboarding\n\nIn the first week we set up the workspace, import the customer's data and train two champions. The free trial of 14 days covers all of it.\n\nQuestions go to the [[FAQ]].",
  FAQ: "# FAQ\n\n## How long is the free trial?\n\n14 days, with every feature switched on.\n\n## Can we pay yearly?\n\nYes: see [[Pricing]].\n\n## Who sets us up?\n\nSee [[Onboarding]].",
  Holidays: "# Holidays\n\nEveryone has 25 days a year. Book them in the team calendar.\n\nNew starters: read [[Onboarding]] first.",
};

/** Northwind's space, as people filled it after Fennec made it. */
export const NORTHWIND: Record<string, string> = {
  "Northwind overview":
    "# Northwind overview\n\nNorthwind distributes kitchen equipment in three regions. The main contact is Jordan Blake, operations director. The contract renews on 1 March 2027.\n\n- [[Meetings]]\n- [[Northwind proposal]]",
  Meetings: "# Meetings\n\n- [[Call 2026-10-20]]",
  "Call 2026-10-20": "# Call 2026-10-20\n\nWith Jordan Blake. Northwind wants a pilot in one region before a full roll-out, and the budget for the pilot is approved.\n\nBack to [[Northwind overview]].",
  "Northwind proposal": "# Northwind proposal\n\n## Scope\n\nA twelve-week pilot in the northern region, then the other two.\n\n## Pricing\n\nThe pilot is a fixed fee; the roll-out is priced per site.\n\nSee [[Northwind overview]].",
};

export const ACME: Record<string, string> = {
  "Acme overview": "# Acme overview\n\nAcme makes garden tools and sells through four hundred shops. They asked for a short deck on how a pilot would run.",
};

/** What the room's one invitee asked. */
export const NORTHWIND_QUESTION = "Can the pilot start in January?";

let order = 0;

/** A doc page by a person, through the write path as an import writes one (the editor's own edits reach a page through its live session). */
async function writeDoc(world: { org: Org; admin: World["admin"] }, spaceId: string, title: string, markdown: string, parentId: string | null = null): Promise<string> {
  const pageId = newId("pge");
  await getDb().insert(pages).values({ id: pageId, organisationId: world.org.id, spaceId, parentId, sortKey: `a${String(order++).padStart(3, "0")}`, kind: "doc", title });
  await editDoc(world, pageId, null, markdown);
  return pageId;
}

async function editDoc(world: { org: Org; admin: World["admin"] }, pageId: string, base: number | null, markdown: string): Promise<void> {
  const r = await writePage({ actor: { id: world.admin.id, kind: "person" }, organisationId: world.org.id, pageId, baseVersion: base, markdown, channel: "import", idempotencyKey: newId("job") });
  if (!r.ok) throw new Error(`seeding ${pageId}: ${r.message}`);
}

async function clientSpace(org: Org, name: string): Promise<WorldSpace & { companyId: string }> {
  const companyId = `cmp_${newId("job").slice(4)}`;
  const answer = await receiveCompanyEvent(getDb(), buildFennecCompanyEvent({ type: "fennec.company.created", orgId: org.id, id: newId("job"), company: { id: companyId, name } }));
  if (answer.outcome !== "created") throw new Error(`Fennec's event for ${name} answered ${answer.outcome}`);
  const [row] = await getDb().select({ id: spaces.id, slug: spaces.slug, name: spaces.name }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.linkedRecordId, companyId)));
  return { ...row!, companyId };
}

/** One visit by the room's invitee: opens the proposal, reads its pricing for four minutes, and asks a question. */
async function visit(token: string, itemId: string, at: Date): Promise<void> {
  const db = getDb();
  let t = at.getTime();
  const send = async (call: "open" | "beat" | "ask", body: Record<string, unknown>) => {
    const a = await roomCall(db, call, { token, cookie: undefined, contentType: "application/json", body: JSON.stringify(body), userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15" }, new Date(t));
    if (!("json" in a) || a.status !== 200) throw new Error(`room ${call} answered ${a.status}`);
    return a.json;
  };
  const opened = await send("open", { item: itemId });
  const sid = opened.sid as string;
  for (let left = 240; left > 0; left -= 15) {
    t += 15_000;
    await send("beat", { sid, item: itemId, active: 15, sections: { pricing: 15 }, depth: 1 });
  }
  t += 5_000;
  await send("ask", { sid, item: itemId, section: "pricing", body: NORTHWIND_QUESTION });
}

export async function seedWorld(sign: SuiteTokenSigner): Promise<World> {
  const db = getDb();
  const org = await seedOrg();
  const person = await seedPerson(org, { role: "admin", name: "Robin Admin" });
  const admin = { ...person, role: "admin" as const };
  await ensurePersonalSpace(db, admin);
  await db.transaction((tx) => seedFreshOrganisation(tx, org.id, admin.id));
  const [wiki] = await db.select({ id: spaces.id, slug: spaces.slug, name: spaces.name }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.name, FIRST_SPACE_NAME)));
  const invited = await receiveMemberInvitation(db, { email: `library-agent@agents.${org.domain}`, name: "Library agent", kind: "agent", ownerAppUserId: admin.id });
  if (!("status" in invited) || invited.status !== "created" || !invited.externalUserId) throw new Error("the agent was not provisioned");
  const agent = { id: invited.externalUserId, organisationId: org.id, name: "Library agent" };
  const agentToken = () => sign(agent.id);
  const w = { org, admin };

  const clients = { northwind: await clientSpace(org, "Northwind"), acme: await clientSpace(org, "Acme"), globex: await clientSpace(org, "Globex") };
  const page: Record<string, string> = {};
  // Targets before the pages that link to them, so every link resolves as it is written.
  for (const title of ["Meetings", "Call 2026-10-20", "Northwind proposal", "Northwind overview"]) page[title] = await writeDoc(w, clients.northwind.id, title, NORTHWIND[title]!);
  page["Acme overview"] = await writeDoc(w, clients.acme.id, "Acme overview", ACME["Acme overview"]!);

  const hb = await createSpace(db, admin, { name: "Handbook", kind: "team", visibility: "org" });
  const handbook = { id: hb.id, slug: hb.slug, name: "Handbook" };
  for (const title of ["FAQ", "Onboarding", "Pricing", "Product overview", "Holidays"]) page[title] = await writeDoc(w, handbook.id, title, HANDBOOK[title]!);

  // Policies: a type the admin set so that AI only suggests in it, and its index page.
  await defineSpaceType(db, admin, { key: "policies", singular: "Policy area", plural: "Policies", agents: "suggest", defaultVisibility: "org" });
  const ps = await createSpace(db, admin, { name: "Policies", type: "policies", visibility: "org" });
  const policies = { id: ps.id, slug: ps.slug, name: "Policies" };
  page["Policy index"] = await writeDoc(w, policies.id, "Policy index", "# Policy index\n\nEvery policy we keep, one page each.");

  // The room: the proposal, one invitee from Northwind, and their visit an hour ago.
  const roomId = await createRoom(db, admin, { spaceId: clients.northwind.id, preset: "deal", name: "Northwind: the proposal", preparedFor: "Northwind" });
  const item = await addItem(db, admin, roomId, { pageId: page["Northwind proposal"]!, version: "latest", title: "The proposal" });
  // A room answers at no link, and takes no people, until it is published.
  await publishRoom(db, admin, roomId, "named", { items: 1, lockedForEveryone: 0 });
  const invited2 = await invite(db, admin, roomId, { name: "Jordan Blake", email: "jordan.blake@northwind.test", company: "Northwind", role: "Operations director", send: false });
  await visit(new URL(invited2.link).pathname.split("/")[2]!, item, new Date(Date.now() - 3_600_000));

  // Then three changes after `since`: two edits and a new page. Versions are immutable, so the line is drawn by the clock.
  await new Promise((r) => setTimeout(r, 20));
  const since = new Date(((await db.execute(sql`select now() as now`)) as unknown as Array<{ now: string | Date }>)[0]!.now).toISOString();
  await new Promise((r) => setTimeout(r, 20));
  await editDoc(w, page.Holidays!, 1, `${HANDBOOK.Holidays}\n\nFrom January, unused days carry over to the next year, up to five.`);
  await editDoc(w, page.FAQ!, 1, `${HANDBOOK.FAQ}\n\n## Is there a mobile app?\n\nYes, for iOS and Android.`);
  page.Expenses = await writeDoc(w, handbook.id, "Expenses", "# Expenses\n\nClaim travel and meals within thirty days, with a receipt. See [[Holidays]] for time off.");

  // Nobody gave the agent a member row anywhere but its personal space: it reads the rest through the organisation.
  const rows = await db.select({ spaceId: spaceMembers.spaceId }).from(spaceMembers).where(eq(spaceMembers.userId, agent.id));
  if (rows.length !== 1) throw new Error("the agent should hold only its personal space");

  return { org, admin, agent, agentToken, clients, handbook, wiki: wiki!, policies, page, roomId, since };
}
