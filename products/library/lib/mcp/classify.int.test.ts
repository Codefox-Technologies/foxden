import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { randomId } from "@codefox/shared/ids/index.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, pages, roomItems, rooms, spaceMembers } from "@/lib/db/schema";
import { classifyPage } from "@/lib/pages/classification";
import { itemView } from "@/lib/rooms/deliver";
import { addItem } from "@/lib/rooms/items";
import { createRoom } from "@/lib/rooms/rooms";
import { addToRoomView } from "@/lib/rooms/screens";
import { seedRoomWorld, writeDoc, type RoomWorld } from "@/lib/test/rooms";
import { seedPerson } from "@/lib/test/shell-factories";
import { call, ctxOf, key, type Caller } from "./test-calls";
import { pageUrl } from "./answer";

/**
 * A page's classification (0059; build phase release 2, item 2): its editors mark it internal, for clients or
 * confidential on screen and over MCP (`classify_page`); an agent may only make it more restricted; reads and lists
 * return it; a room refuses a page marked internal or confidential, and withdraws one marked so later; and every
 * page an import had already called internal or confidential keeps that meaning.
 */

const db = () => getDb();
let w: RoomWorld;
let owner: Caller;
let agent: Caller;
let reader: Caller;

beforeAll(async () => {
  w = await seedRoomWorld({ spaceName: "Northwind" });
  owner = { ...w.owner, kind: "person" };
  agent = { ...(await seedPerson(w.org, { kind: "agent", name: "Filing agent" })), kind: "agent" };
  reader = { ...(await seedPerson(w.org, { name: "Rhea Reader" })), kind: "person" };
  await db().insert(spaceMembers).values([
    { organisationId: w.org.id, spaceId: w.space.id, userId: agent.id, spaceRight: "edit" },
    { organisationId: w.org.id, spaceId: w.space.id, userId: reader.id, spaceRight: "read" },
  ]);
});

const classify = (who: Caller, args: Record<string, unknown>) => call(ctxOf(who), "classify_page", { idempotency_key: key(), ...args });
const marks = async (pageId: string) => (await db().select({ audience: pages.audience, confidential: pages.confidential }).from(pages).where(eq(pages.id, pageId)))[0];

describe("classify_page", () => {
  it("an agent marks a page internal, and reads, lists and search say so", async () => {
    const sheet = await writeDoc(w.org, w.space.id, w.owner, "Review sheet", "# Review sheet\n\nWhat we think of the kumquat pitch.\n");
    const done = await classify(agent, { page_id: sheet, audience: "internal" });
    expect(done.data).toEqual({ page_id: sheet, classification: { audience: "internal", confidential: false }, changed: true, replayed: false, url: pageUrl(sheet) });

    expect((await call(ctxOf(agent), "read_page", { page_id: sheet })).data.classification).toEqual({ audience: "internal", confidential: false });
    const listed = (await call(ctxOf(agent), "list_pages", { space: w.space.id })).data.pages;
    expect(listed.find((p: { id: string }) => p.id === sheet).classification).toEqual({ audience: "internal", confidential: false });
    expect(listed.find((p: { id: string }) => p.id === w.doc).classification).toEqual({ audience: null, confidential: false });
    const hit = (await call(ctxOf(agent), "search", { query: "kumquat" })).data.hits[0];
    expect(hit).toMatchObject({ page_id: sheet, classification: { audience: "internal", confidential: false } });

    const [row] = await db().select().from(audit).where(and(eq(audit.action, "page.classified"), eq(audit.subjectId, sheet)));
    expect(row).toMatchObject({ actorId: agent.id, detail: { from: { audience: null, confidential: false }, to: { audience: "internal", confidential: false }, how: "mcp" } });
  });

  it("lets an agent only make a page more restricted, naming who can do the rest; a person does either", async () => {
    const page = await writeDoc(w.org, w.space.id, w.owner, "Proposal draft", "# Draft\n");
    expect((await classify(agent, { page_id: page, confidential: true })).data.classification).toEqual({ audience: null, confidential: true });
    const unmark = await classify(agent, { page_id: page, confidential: false });
    expect(unmark).toMatchObject({ isError: true, data: { error: "forbidden", managers: ["Ada Lovelace"] } });
    expect(unmark.data.message).toMatch(/only make a page more restricted.*Ask Ada Lovelace/);
    // Who can, in the one refusal shape (lib/mcp/refusals.ts): the space's managers, by name and address.
    expect(unmark.data).toMatchObject({ who: { role: "space-managers", people: [{ name: "Ada Lovelace" }] } });
    expect(unmark.data.message).toMatch(/Who can: Ada Lovelace \(/);
    expect((await classify(agent, { page_id: page, audience: "client" })).data.error).toBe("forbidden");
    expect(await marks(page)).toEqual({ audience: null, confidential: true });
    // More restricted on both counts is fine; back again is a person's.
    expect((await classify(agent, { page_id: page, audience: "internal" })).data.classification).toEqual({ audience: "internal", confidential: true });
    expect((await classify(agent, { page_id: page, audience: null })).data.error).toBe("forbidden");
    expect((await classify(owner, { page_id: page, audience: "client", confidential: false })).data.classification).toEqual({ audience: "client", confidential: false });
    // From for clients, not marked is more restricted, so an agent may take that mark off.
    expect((await classify(agent, { page_id: page, audience: null })).data.classification).toEqual({ audience: null, confidential: false });
  });

  it("is an editor's: a reader is refused, a page they cannot read is not found, and a retry answers once", async () => {
    const page = await writeDoc(w.org, w.space.id, w.owner, "Board notes", "# Notes\n");
    expect((await classify(reader, { page_id: page, audience: "internal" })).data.error).toBe("forbidden");
    const stranger = await seedPerson(w.org);
    expect((await classify({ ...stranger, kind: "person" }, { page_id: page, audience: "internal" })).data.error).toBe("not-found");
    expect((await classify(owner, { page_id: page, audience: "everyone" })).data.error).toBe("invalid-argument");

    const session = ctxOf(owner);
    const args = { page_id: page, audience: "internal", idempotency_key: key() };
    expect((await call(session, "classify_page", args)).data).toMatchObject({ changed: true, replayed: false });
    expect((await call(session, "classify_page", args)).data).toMatchObject({ classification: { audience: "internal" }, replayed: true });
    expect((await call(session, "classify_page", { ...args, audience: "client" })).data.error).toBe("idempotency-key-reused");
  });
});

describe("rooms and the classification", () => {
  it("refuses a page marked internal over MCP or on screen, or confidential, and withdraws one marked after it went in", async () => {
    const roomId = await createRoom(db(), w.owner, { spaceId: w.space.id, preset: "deal", name: "Northwind: the proposal", preparedFor: "Northwind" });
    const overMcp = await writeDoc(w.org, w.space.id, w.owner, "Source file", "# Source\n");
    await classify(agent, { page_id: overMcp, audience: "internal" });
    await expect(addItem(db(), w.owner, roomId, { pageId: overMcp, version: "latest" })).rejects.toThrow(/marked internal, so it cannot go in a room.*page's info/);
    // Add to a room says so before anything is picked.
    expect(await addToRoomView(db(), w.owner, overMcp)).toMatchObject({ marked: "internal" });
    expect(await addToRoomView(db(), w.owner, w.doc)).toMatchObject({ marked: null });

    const onScreen = await writeDoc(w.org, w.space.id, w.owner, "Pricing workings", "# Pricing\n");
    await classifyPage(db(), { viewer: w.owner, kind: "person" }, onScreen, { confidential: true }, "screen");
    await expect(addItem(db(), w.owner, roomId, { pageId: onScreen, version: "latest" })).rejects.toThrow(/marked confidential/);

    // For clients goes in; marked internal afterwards, the item reads withdrawn to a visitor.
    const brief = await writeDoc(w.org, w.space.id, w.owner, "Brief", "# Brief\n");
    await classify(owner, { page_id: brief, audience: "client" });
    const item = await addItem(db(), w.owner, roomId, { pageId: brief, version: "latest" });
    const [row] = await db().select().from(roomItems).where(eq(roomItems.id, item));
    const [room] = await db().select().from(rooms).where(eq(rooms.id, roomId));
    const visitor = { id: "inv_test", email: "visitor@northwind.test" };
    expect((await itemView(db(), room!, visitor, row!)).state).toBe("open");
    await classify(agent, { page_id: brief, audience: "internal" });
    expect((await itemView(db(), room!, visitor, row!)).state).toBe("withdrawn");
  });
});

describe("migration 0059", () => {
  const name = `library_marks_mig_${randomId(8).toLowerCase().replace(/[^a-z0-9]/g, "x")}_test`;
  let client: ReturnType<typeof postgres> | undefined;
  afterAll(async () => {
    await client?.end();
    await getDb().execute(sql.raw(`DROP DATABASE IF EXISTS ${name}`));
  });

  it("keeps what each page's client_meta said: internal stays internal, confidential stays confidential", async () => {
    await getDb().execute(sql.raw(`CREATE DATABASE ${name}`));
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    client = postgres(url.toString(), { max: 2, onnotice: () => {} });
    const dir = path.join(__dirname, "..", "db", "migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    for (const f of files.filter((f) => f < "0059")) await client.unsafe(readFileSync(path.join(dir, f), "utf8"));
    await client.unsafe(`
      INSERT INTO organisations (id, domain, name) VALUES ('org_m', 'm.test', 'Marks');
      INSERT INTO users (id, organisation_id, email, name, role) VALUES ('usr_m', 'org_m', 'm@m.test', 'M', 'admin');
      INSERT INTO space_types (id, organisation_id, key, singular, plural, position, look) VALUES ('spt_m', 'org_m', 'clients', 'Client', 'Clients', 1, 'face');
      INSERT INTO spaces (id, organisation_id, kind, type_id, slug, name, visibility, created_by, created_channel) VALUES ('spc_m', 'org_m', 'shared', 'spt_m', 'northwind', 'Northwind', 'org', 'usr_m', 'import');
    `);
    await client.unsafe(`
      INSERT INTO pages (id, organisation_id, space_id, sort_key, kind, title, client_meta) VALUES
        ('pge_internal', 'org_m', 'spc_m', 'a0', 'doc', 'Notes', '{"audience":"internal","confidential":false}'),
        ('pge_secret', 'org_m', 'spc_m', 'a1', 'doc', 'Audit', '{"audience":"client","confidential":true}'),
        ('pge_client', 'org_m', 'spc_m', 'a2', 'doc', 'Deck', '{"audience":"client","kind":"deck"}'),
        ('pge_kindonly', 'org_m', 'spc_m', 'a3', 'file', 'Quote', '{"kind":"quote"}'),
        ('pge_plain', 'org_m', 'spc_m', 'a4', 'doc', 'Handbook', NULL);`);
    const before = await client`SELECT id, client_meta FROM pages ORDER BY id`;
    await client.unsafe(readFileSync(path.join(dir, files.find((f) => f.startsWith("0059"))!), "utf8"));
    const after = await client<{ id: string; audience: string | null; confidential: boolean | null }[]>`SELECT id, audience, confidential FROM pages ORDER BY id`;
    // A page nobody marked keeps both columns unset (NULL), as a migration that changes nobody's page must.
    expect(after.map((r) => [r.id, r.audience, r.confidential])).toEqual([
      ["pge_client", "client", null],
      ["pge_internal", "internal", null],
      ["pge_kindonly", null, null],
      ["pge_plain", null, null],
      ["pge_secret", "client", true],
    ]);
    // client_meta itself is what the import said, untouched.
    expect(await client`SELECT id, client_meta FROM pages ORDER BY id`).toEqual(before);
  });
});
