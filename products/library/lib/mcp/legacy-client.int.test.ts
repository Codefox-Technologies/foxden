/**
 * A client written before space types (0043), pinned: the calls such a client makes to find, make and walk a client's
 * space, exactly as it makes them, so space types change nothing it reads or sends:
 *
 * - `list_spaces` with no arguments, read as `{ spaces: [...] }`; a client's space is the one whose `kind` is
 *   `"client"` and whose `fennec_company_id` is the company's, else a `"client"` space of the same name.
 * - `create_space { name, kind: "client", fennec_company_id, idempotency_key: "client-space:<company>" }`, read as
 *   `r.space`, made only for a company with no space; sent again with the same key it replays, and for a company
 *   whose space the agent cannot read it is refused in words that neither confirm nor deny one.
 * - `list_pages { space, depth: 20 }` on the space it found.
 *
 * And the two things space types could have broken: an admin renaming Clients ("Matters") changes no `kind`, and a
 * retry whose key was first sent before space types (its receipt hashed the old way) still replays.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { spaceReceipts, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { defineSpaceType } from "@/lib/spaces/types";
import { createSpace } from "@/lib/spaces/write";
import { seedOrg, seedPerson, type Org } from "@/lib/test/shell-factories";
import { call, ctxOf, type Caller } from "./test-calls";

const db = () => getDb();
/** The fields list_spaces answered before space types, every one of which it still answers. */
const PRE_0043_FIELDS = ["ai_writes_directly", "allow_outside_sharing", "ask_reads", "can_save", "comments_from", "id", "kind", "name", "offer_organisation_templates", "review_asks", "slug", "suggestions_from", "visibility", "your_right"];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** How such a client finds a client's space in list_spaces: by its company, else by its name. */
const clientSpace = (list: Array<Record<string, any>>, companyId: string | null, name: string | null) => {
  const mine = list.filter((s) => s.kind === "client");
  let hit = mine.filter((s) => companyId && s.fennec_company_id === companyId);
  if (!hit.length) hit = mine.filter((s) => name && norm(s.name ?? "") === norm(name));
  return hit[0] ?? null;
};

let org: Org;
let admin: Caller & { email: string; role: "admin" };
let agent: Caller;
const linked = `cmp_${newId("spc").slice(4)}`;
const hidden = `cmp_${newId("spc").slice(4)}`;

beforeAll(async () => {
  org = await seedOrg();
  const a = await seedPerson(org, { role: "admin", name: "Ada Admin" });
  admin = { ...a, role: "admin", kind: "person" };
  const ag = await seedPerson(org, { kind: "agent", name: "Agent" });
  await db().update(users).set({ ownerUserId: admin.id }).where(eq(users.id, ag.id));
  agent = { ...ag, kind: "agent", role: "member" };
  // A client's space linked to its company, readable by everyone (as Fennec's are); one only by name; one the agent cannot read.
  await createSpace(db(), admin, { name: "Northwind Traders", kind: "client", visibility: "org", fennecCompanyId: linked });
  await createSpace(db(), admin, { name: "Acme University", kind: "client", visibility: "org" });
  await createSpace(db(), admin, { name: "Hidden Holdings", kind: "client", visibility: "private", fennecCompanyId: hidden });
});

describe("a client written before space types, its calls as it makes them", () => {
  it("list_spaces: every field it read before, kind \"client\" and fennec_company_id on a linked client's space", async () => {
    const r = await call(ctxOf(agent), "list_spaces");
    expect(Array.isArray(r.data.spaces)).toBe(true);
    for (const s of r.data.spaces) expect(Object.keys(s)).toEqual(expect.arrayContaining(PRE_0043_FIELDS));
    const northwind = clientSpace(r.data.spaces, linked, "Northwind Traders");
    expect(northwind).toMatchObject({ name: "Northwind Traders", kind: "client", fennec_company_id: linked, type: "clients", linked_record: { app: "fennec", type: "company", id: linked } });
    expect(clientSpace(r.data.spaces, `cmp_${newId("spc").slice(4)}`, "acme university")).toMatchObject({ name: "Acme University", kind: "client" });
    expect(clientSpace(r.data.spaces, hidden, "Hidden Holdings")).toBeNull();
    expect(r.data.spaces.find((s: any) => s.name === "Acme University")).not.toHaveProperty("fennec_company_id");
  });

  it("create_space: makes a client's space for a company with none, read as r.space, and replays with the same key", async () => {
    const company = `cmp_${newId("spc").slice(4)}`;
    const args = { name: "Gamma Grain", kind: "client", fennec_company_id: company, idempotency_key: `client-space:${company}` };
    const r = await call(ctxOf(agent), "create_space", args);
    expect(r.isError).toBeFalsy();
    expect(r.data.space).toMatchObject({ name: "Gamma Grain", kind: "client", fennec_company_id: company, visibility: "org", ai_writes_directly: true, can_save: true });
    const again = await call(ctxOf(agent), "create_space", args);
    expect(again.data).toMatchObject({ space: { id: r.data.space.id }, replayed: true });
    expect(clientSpace((await call(ctxOf(agent), "list_spaces")).data.spaces, company, null)).toMatchObject({ id: r.data.space.id });
    const tree = await call(ctxOf(agent), "list_pages", { space: r.data.space.id, depth: 20 });
    expect(tree.isError).toBeFalsy();
  });

  it("create_space: a company whose space the agent cannot read is refused, never named, never made twice", async () => {
    const r = await call(ctxOf(agent), "create_space", { name: "Hidden Holdings", kind: "client", fennec_company_id: hidden, idempotency_key: `client-space:${hidden}` });
    expect(r).toMatchObject({ isError: true, data: { error: "refused" } });
    expect(JSON.stringify(r)).not.toContain("hidden-holdings");
    expect(await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.linkedRecordId, hidden)))).toHaveLength(1);
  });

  it("a retry whose key was first sent before space types still replays: the receipt's hash is the four fields it always was", async () => {
    const company = `cmp_${newId("spc").slice(4)}`;
    const key = `client-space:${company}`;
    const made = await createSpace(db(), { id: agent.id, organisationId: agent.organisationId, role: "member" }, { name: "Delta Dairies", kind: "client", visibility: "org", fennecCompanyId: company }, { channel: "mcp" });
    // What create_space stored before 0043: sha256 of [name, kind, visibility (defaulted by kind), fennec_company_id].
    const old = createHash("sha256").update(JSON.stringify(["Delta Dairies", "client", "org", company])).digest("hex");
    await db().insert(spaceReceipts).values({ organisationId: org.id, actorId: agent.id, idempotencyKey: key, spaceId: made.id, requestHash: old });
    const r = await call(ctxOf(agent), "create_space", { name: "Delta Dairies", kind: "client", fennec_company_id: company, idempotency_key: key });
    expect(r.data).toMatchObject({ space: { id: made.id, kind: "client", fennec_company_id: company }, replayed: true });
  });

  it("a manager renaming Clients changes no kind the client reads", async () => {
    await defineSpaceType(db(), admin, { key: "clients", singular: "Matter", plural: "Matters" });
    const r = await call(ctxOf(agent), "list_spaces");
    expect(clientSpace(r.data.spaces, linked, null)).toMatchObject({ name: "Northwind Traders", kind: "client", fennec_company_id: linked, type: "clients" });
    const company = `cmp_${newId("spc").slice(4)}`;
    const made = await call(ctxOf(agent), "create_space", { name: "Echo Estates", kind: "client", fennec_company_id: company, idempotency_key: `client-space:${company}` });
    expect(made.data.space).toMatchObject({ kind: "client", fennec_company_id: company });
  });
});
