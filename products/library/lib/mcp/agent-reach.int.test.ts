/**
 * What AI may do, per space type (0049; ruling D3): read, suggest or write, set once by an admin on the
 * type, through MCP's own tools as an agent identity calls them. The space is made the way Fennec's company event
 * makes one: shared, made by nobody, "AI edits save at once" off, managed by the organisation's admin, and no member
 * row for the agent, which reads it through the `org` rung alone.
 *
 * - A type that says write (a fresh install's Clients) lets the agent save a new page, a file and a change there, with
 *   nobody switching anything, every one marked as AI and reverted with its session; list_spaces says so first.
 * - A type that says suggest turns the agent's change into a suggestion and refuses a new page.
 * - A type that says read refuses both, saying who can change it.
 * - The type never lets anyone read (a private space of it stays unseen) and never gives the manage right; a row is
 *   the space's own word on an agent; a person's own Claude writes at once only where the person may edit.
 * - Over MCP an admin may only narrow it; letting AI do more is the screen's.
 */
import { buildFennecCompanyEvent } from "@codefox/shared/contracts/library-fennec.ts";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { spaceMembers, spaces, spaceTypes, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { receiveCompanyEvent } from "@/lib/integrations/fennec/client-spaces";
import { defineSpaceType } from "@/lib/spaces/types";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { call, ctxOf, key, type Caller } from "./test-calls";

const db = () => getDb();
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64").toString("base64");

let org: Org;
let admin: Caller & { role: "admin" };
let agent: Caller;
let member: Caller;
let client: { id: string; slug: string };

/** What the agent's list_spaces says of a space, or undefined when it cannot see it. */
const listed = async (who: Caller, spaceId: string) => (await call(ctxOf(who), "list_spaces")).data.spaces.find((s: { id: string }) => s.id === spaceId);
const setAgents = (agents: "read" | "suggest" | "write") => defineSpaceType(db(), admin, { key: "clients", agents });

beforeAll(async () => {
  org = await seedOrg();
  admin = { ...(await seedPerson(org, { role: "admin", name: "Ada Admin" })), role: "admin", kind: "person" };
  const ag = await seedPerson(org, { kind: "agent", name: "Agent" });
  await db().update(users).set({ ownerUserId: admin.id }).where(eq(users.id, ag.id));
  agent = { ...ag, kind: "agent", role: "member" };
  member = { ...(await seedPerson(org, { name: "Mo Member" })), kind: "person" };
  const company = { id: `cmp_${newId("spc").slice(4)}`, name: "Northwind Traders" };
  expect(await receiveCompanyEvent(db(), buildFennecCompanyEvent({ type: "fennec.company.created", orgId: org.id, id: newId("job"), company }))).toEqual({ outcome: "created" });
  const [made] = await db().select().from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.linkedRecordId, company.id)));
  client = { id: made!.id, slug: made!.slug };
  // Made as Fennec makes one: by nobody, AI's switch off, the admin managing, the agent with no row.
  expect(made).toMatchObject({ createdChannel: "fennec", createdBy: null, aiWritesDirectly: false, visibility: "org" });
  expect(await db().select().from(spaceMembers).where(and(eq(spaceMembers.spaceId, client.id), eq(spaceMembers.userId, agent.id)))).toEqual([]);
});

describe("a type that says write (a fresh install's Clients)", () => {
  it("is what a fresh install's starting types say", async () => {
    const types = await db().select({ key: spaceTypes.key, agents: spaceTypes.agents }).from(spaceTypes).where(eq(spaceTypes.organisationId, org.id));
    expect(types.map((t) => [t.key, t.agents]).sort()).toEqual([["clients", "write"], ["team", "write"]]);
  });

  it("lets an agent save a new page, a file and a change in a Fennec-made client space, nobody switching anything", async () => {
    expect(await listed(agent, client.id)).toMatchObject({ your_right: "edit", ai_writes_directly: false, can_save: true, agents: "write" });
    const ctx = ctxOf(agent);
    const made = await call(ctx, "save_page", { space: client.slug, title: "Call notes", markdown: "# Call notes\n\nThey asked about pricing.", base_version: null, idempotency_key: key() });
    expect(made.isError).toBeFalsy();
    expect(made.data).toMatchObject({ version: 1, outcome: "version" });
    const changed = await call(ctx, "save_page", { page_id: made.data.page_id, markdown: "# Call notes\n\nThey asked about pricing and dates.", base_version: 1, idempotency_key: key() });
    expect(changed.data).toMatchObject({ version: 2, outcome: "version" });
    const file = await call(ctx, "save_page", { space: client.slug, title: "Logo", file_name: "logo.png", content_base64: PNG, base_version: null, idempotency_key: key() });
    expect(file.isError).toBeFalsy();

    // Every one an AI write, in the agent's session, and that session reverts as one.
    const written = await db().select({ channel: versions.channel, session: versions.mcpSessionId }).from(versions).where(eq(versions.pageId, made.data.page_id));
    expect(written).toEqual([expect.objectContaining({ channel: "mcp", session: ctx.sessionId }), expect.objectContaining({ channel: "mcp", session: ctx.sessionId })]);
    const reverted = await call(ctx, "revert_ai_session", { session_id: made.data.session_id, idempotency_key: key() });
    expect(reverted.isError).toBeFalsy();
    expect(reverted.data.pages.find((p: { page_id: string }) => p.page_id === made.data.page_id)).toMatchObject({ outcome: "trashed" });
  });

  it("gives no manage right, and lets nobody read a space they could not", async () => {
    expect((await listed(agent, client.id)).your_right).toBe("edit");
    const hidden = await seedSpace(org, { kind: "client", visibility: "private", members: [[admin.id, "manage"]], name: "Hidden Holdings" });
    expect(await listed(agent, hidden.id)).toBeUndefined();
    const save = await call(ctxOf(agent), "save_page", { space: hidden.slug, title: "x", markdown: "x", base_version: null, idempotency_key: key() });
    expect(save.data.error).toBe("not-found");
  });

  it("takes a row as the space's own word: an agent a manager added as a reader suggests", async () => {
    const team = await seedSpace(org, { kind: "client", visibility: "org", members: [[admin.id, "manage"], [agent.id, "read"]], name: "Juniper Dental" });
    const doc = await call(ctxOf(admin), "save_page", { space: team.slug, title: "Plan", markdown: "# Plan\n\nOne.", base_version: null, idempotency_key: key() });
    expect(await listed(agent, team.id)).toMatchObject({ your_right: "read", can_save: false });
    const change = await call(ctxOf(agent), "save_page", { page_id: doc.data.page_id, markdown: "# Plan\n\nTwo.", base_version: 1, idempotency_key: key() });
    expect(change.data).toMatchObject({ outcome: "proposed" });
  });

  it("lets a person's own Claude save at once only where the person may edit", async () => {
    expect(await listed(member, client.id)).toMatchObject({ your_right: "read", can_save: false });
    // A reader's new doc waits as a proposed page (release 3), never a page.
    const proposed = await call(ctxOf(member), "save_page", { space: client.slug, title: "Mine", markdown: "x", base_version: null, idempotency_key: key() });
    expect(proposed.data).toMatchObject({ outcome: "proposed", page_id: null });
    await db().insert(spaceMembers).values({ organisationId: org.id, spaceId: client.id, userId: member.id, spaceRight: "edit" });
    expect(await listed(member, client.id)).toMatchObject({ your_right: "edit", can_save: true });
    const saved = await call(ctxOf(member), "save_page", { space: client.slug, title: "Mine", markdown: "# Mine", base_version: null, idempotency_key: key() });
    expect(saved.data).toMatchObject({ outcome: "version" });
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, client.id), eq(spaceMembers.userId, member.id)));
  });
});

describe("a type that says suggest, then read", () => {
  let pageId: string;
  beforeAll(async () => {
    const doc = await call(ctxOf(admin), "save_page", { space: client.slug, title: "Brief", markdown: "# Brief\n\nFirst.", base_version: null, idempotency_key: key() });
    pageId = doc.data.page_id;
  });

  it("on suggest: the agent's change becomes a suggestion, and a new page a proposed page (release 3)", async () => {
    await setAgents("suggest");
    expect(await listed(agent, client.id)).toMatchObject({ your_right: "read", can_save: false, agents: "suggest" });
    const change = await call(ctxOf(agent), "save_page", { page_id: pageId, markdown: "# Brief\n\nSecond.", base_version: 1, idempotency_key: key() });
    expect(change.data).toMatchObject({ outcome: "proposed" });
    const fresh = await call(ctxOf(agent), "save_page", { space: client.slug, title: "New", markdown: "x", base_version: null, idempotency_key: key() });
    expect(fresh.data).toMatchObject({ outcome: "proposed", page_id: null });
  });

  it("on suggest, a space's managers can still let AI save at once there, for whoever may edit", async () => {
    await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, client.id));
    expect(await listed(agent, client.id)).toMatchObject({ your_right: "read", can_save: false });
    await db().insert(spaceMembers).values({ organisationId: org.id, spaceId: client.id, userId: agent.id, spaceRight: "edit" });
    expect(await listed(agent, client.id)).toMatchObject({ your_right: "edit", can_save: true });
    await db().delete(spaceMembers).where(and(eq(spaceMembers.spaceId, client.id), eq(spaceMembers.userId, agent.id)));
    await db().update(spaces).set({ aiWritesDirectly: false }).where(eq(spaces.id, client.id));
  });

  it("on read: a save, a suggestion and a new page are refused, saying who can change it", async () => {
    await setAgents("read");
    expect(await listed(agent, client.id)).toMatchObject({ your_right: "read", can_save: false, agents: "read" });
    const ctx = ctxOf(agent);
    for (const r of [
      await call(ctx, "save_page", { page_id: pageId, markdown: "# Brief\n\nThird.", base_version: 1, idempotency_key: key() }),
      await call(ctx, "propose_edit", { page_id: pageId, markdown: "# Brief\n\nThird.", base_version: 1, idempotency_key: key() }),
      await call(ctx, "save_page", { space: client.slug, title: "New", markdown: "x", base_version: null, idempotency_key: key() }),
      await call(ctx, "save_page", { space: client.slug, title: "Logo", file_name: "logo.png", content_base64: PNG, base_version: null, idempotency_key: key() }),
    ]) {
      expect(r.data.error).toBe("forbidden");
      expect(r.data.message).toMatch(/^AI only reads in Clients/);
      expect(r.data.message).toMatch(/A manager decides what AI may do in each kind of space, under Settings, Space types/);
    }
    // Not even its own managers' switch lets AI write where the type says read.
    await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, client.id));
    expect((await call(ctx, "save_page", { page_id: pageId, markdown: "# Brief\n\nThird.", base_version: 1, idempotency_key: key() })).data.error).toBe("forbidden");
    await db().update(spaces).set({ aiWritesDirectly: false }).where(eq(spaces.id, client.id));
  });
});

describe("setting it over MCP", () => {
  it("lets a manager narrow it and widen it, as on screen (product owner, 17 Nov 2026)", async () => {
    await setAgents("write");
    const narrowed = await call(ctxOf(admin), "define_space_type", { key: "clients", agents: "suggest", idempotency_key: key() });
    expect(narrowed.data.type).toMatchObject({ key: "clients", agents: "suggest" });
    const widened = await call(ctxOf(admin), "define_space_type", { key: "clients", agents: "write", idempotency_key: key() });
    expect(widened.data.type).toMatchObject({ key: "clients", agents: "write" });
    expect((await call(ctxOf(admin), "list_space_types")).data.types.find((t: { key: string }) => t.key === "clients")).toMatchObject({ agents: "write" });
    expect((await call(ctxOf(admin), "define_space_type", { key: "clients", agents: "loud", idempotency_key: key() })).data.error).toBe("invalid-argument");
  });

  it("makes a new type with any of the three, write unless it says, and moving a space into one that lets AI do more is held only to a move's own rules", async () => {
    const made = await call(ctxOf(admin), "define_space_type", { singular: "Matter", plural: "Matters", idempotency_key: key() });
    expect(made.data.type).toMatchObject({ key: "matters", agents: "write" });
    await setAgents("suggest");
    const moved = await call(ctxOf(admin), "set_space_type", { space: client.slug, type: "matters", idempotency_key: key() });
    // No longer stopped for what AI may do there: only by the rule every move keeps, its linked record.
    expect(moved.data).toMatchObject({ error: "refused", message: expect.stringMatching(/linked to a record that Matters does not link to/) });
    const quiet = await call(ctxOf(admin), "define_space_type", { singular: "Archive", plural: "Archives", agents: "read", idempotency_key: key() });
    expect(quiet.data.type).toMatchObject({ key: "archives", agents: "read" });
  });

  it("is refused to an agent, as every type change is", async () => {
    expect((await call(ctxOf(agent), "define_space_type", { key: "clients", agents: "read", idempotency_key: key() })).data.error).toBe("forbidden");
  });
});
