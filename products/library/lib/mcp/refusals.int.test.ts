import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { settleNotices } from "@/lib/comments/test-jobs";
import { getDb } from "@/lib/db/client";
import { spaceTypes } from "@/lib/db/schema";
import { seedOrg, seedPage, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { HELP_ROLES, type HelpRole } from "./refusals";
import { call, ctxOf, key, type Caller } from "./test-calls";
import { libraryToolset } from "./tools";

/**
 * Refusals that say what to do (build phase release 2, item 6): this walks the tool list, calling every tool as a member
 * and as an agent with what gets refused (nothing, the wrong types, a space they cannot read, a space whose type lets
 * AI only read, one where it only suggests), and fails any refusal that does not say why, what would fix it and who
 * can, in the one shape. A refusal about a space the caller cannot read names nobody in it.
 */

const db = () => getDb();
let org: Org;
let cal: Awaited<ReturnType<typeof seedPerson>>;
let sam: Awaited<ReturnType<typeof seedPerson>>;
let member: Caller;
let agent: Caller;
const at: Record<string, { slug: string; page: string }> = {};

beforeAll(async () => {
  org = await seedOrg();
  await seedPerson(org, { name: "Ada Admin", role: "admin" });
  cal = await seedPerson(org, { name: "Cal Manager" });
  // Sam manages only the space nobody else reads: never named to anyone else.
  sam = await seedPerson(org, { name: "Sam Secret" });
  member = await seedPerson(org, { name: "Mo Member" });
  agent = { ...(await seedPerson(org, { kind: "agent", name: "Wiki agent" })), kind: "agent" };
  const typeId = async (legacy: string) => (await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, org.id), eq(spaceTypes.legacyKind, legacy as "team"))))[0]!.id;
  const spaces = {
    secret: await seedSpace(org, { name: "Secret", visibility: "private", members: [[sam.id, "manage"]] }),
    readOnly: await seedSpace(org, { kind: "company", name: "Archive", visibility: "org", members: [[cal.id, "manage"]] }),
    suggest: await seedSpace(org, { kind: "client", name: "Northwind", visibility: "org", members: [[cal.id, "manage"]] }),
  };
  await db().update(spaceTypes).set({ agents: "read" }).where(eq(spaceTypes.id, await typeId("company")));
  await db().update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.id, await typeId("client")));
  for (const [name, s] of Object.entries(spaces)) at[name] = { slug: s.slug, page: (await seedPage(org, s.id, { title: `${s.name} page`, authorId: s === spaces.secret ? sam.id : cal.id, markdown: "# Page" })).id };
});

afterAll(() => settleNotices([org.id]));

type Schema = { type?: string | string[]; enum?: unknown[] };

/** A value of the wrong type for a property. */
const wrong = (p: Schema): unknown => {
  const t = [p.type].flat()[0];
  return t === "string" ? 12345 : t === "integer" || t === "number" ? "not a number" : t === "boolean" ? "yes" : t === "array" ? "x" : t === "object" ? "x" : null;
};

/** What each property gets aimed at a place: the page or space there, else a plausible value. */
function aimed(props: Record<string, Schema>, place: { slug: string; page: string }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(props)) {
    const t = [p.type].flat();
    if (name === "idempotency_key") out[name] = key();
    else if (name === "space") out[name] = place.slug;
    else if (/page_id$|^from$|^to$/.test(name) && t.includes("string")) out[name] = place.page;
    else if (name === "base_version") out[name] = 1;
    else if (p.enum) out[name] = p.enum[0];
    else if (t.includes("string")) out[name] = name === "markdown" ? "# Changed" : "x";
    else if (t.includes("integer") || t.includes("number")) out[name] = 1;
    else if (t.includes("boolean")) out[name] = true;
  }
  return out;
}

describe("every refusal in the tool list", () => {
  it("says why, what would fix it and who can, and names nobody in a space the caller cannot read", async () => {
    const seen = new Map<string, Set<string>>();
    let refusals = 0;
    for (const caller of [member, agent]) {
      const ctx = ctxOf(caller);
      for (const tool of libraryToolset) {
        const props = (tool.def.inputSchema as { properties?: Record<string, Schema> }).properties ?? {};
        const variants: Array<[string, Record<string, unknown>]> = [
          ["nothing", {}],
          ["wrong types", Object.fromEntries(Object.entries(props).map(([n, p]) => [n, wrong(p)]))],
          ...Object.entries(at).map(([name, place]) => [name, aimed(props, place)] as [string, Record<string, unknown>]),
          // A new page where it lands, rather than an update.
          ...Object.entries(at).map(([name, place]) => [`${name}, new`, { ...aimed(props, place), page_id: undefined, base_version: null, title: "New page" }] as [string, Record<string, unknown>]),
        ];
        for (const [variant, args] of variants) {
          const r = await call(ctx, tool.def.name, JSON.parse(JSON.stringify(args)));
          if (!r.isError) continue;
          refusals++;
          const where = `${tool.def.name} (${variant}, as ${caller.kind ?? "person"}): ${JSON.stringify(r.data).slice(0, 300)}`;
          expect(typeof r.data.error, where).toBe("string");
          expect(typeof r.data.message, where).toBe("string");
          expect(typeof r.data.fix === "string" && r.data.fix.length > 0, `no fix: ${where}`).toBe(true);
          const who = r.data.who as { role: HelpRole; people?: Array<{ name: string; email: string }> } | undefined;
          expect(who && HELP_ROLES.includes(who.role), `no who: ${where}`).toBe(true);
          if (who!.role === "space-managers" || who!.role === "admins" || who!.role === "a-person") expect(Array.isArray(who!.people), where).toBe(true);
          if (who!.role !== "you") expect(r.data.message, where).toMatch(/Who can:/);
          // Nobody in the space the caller cannot read is ever named, by name or by address.
          expect(JSON.stringify(r.data), where).not.toMatch(new RegExp(`Sam Secret|${sam.email}`));
          seen.set(tool.def.name, (seen.get(tool.def.name) ?? new Set()).add(r.data.error));
        }
      }
    }
    // The walk reached most of the list: every tool that takes an argument refused something.
    const refusing = libraryToolset.filter((t) => Object.keys((t.def.inputSchema as { properties?: object }).properties ?? {}).length > 0).map((t) => t.def.name);
    expect(refusing.filter((name) => !seen.has(name))).toEqual([]);
    expect(refusals).toBeGreaterThan(100);
  }, 120_000);

  it("names the space's managers where they are who can, with their address", async () => {
    const r = await call(ctxOf(agent), "save_page", { page_id: at.readOnly!.page, base_version: 1, markdown: "# No", idempotency_key: key() });
    expect(r.data).toMatchObject({ error: "forbidden", who: { role: "admins" } });
    const file = await call(ctxOf(member), "save_page", { space: at.suggest!.slug, file_name: "a.txt", content_base64: Buffer.from("a").toString("base64"), base_version: null, idempotency_key: key() });
    expect(file.data).toMatchObject({ error: "forbidden", who: { role: "space-managers", people: [{ name: "Cal Manager", email: cal.email }] } });
    expect(file.data.message).toMatch(new RegExp(`Who can: Cal Manager \\(${cal.email.replace(/[.]/g, "\\.")}\\), who manages the space\\.`));
  });
});
