import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/** Nobody is left off, and a list that is cut says so. */
describe("the list of everybody", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  const org = newId("org");
  const HOW_MANY = 230;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    await sql`insert into orgs (id, name, kind) values (${org}, 'People list test', 'client')`;
    await sql`insert into identities (id, email, org_id, kind)
      select 'idn_list_' || n, 'p' || lpad(n::text, 3, '0') || '@people-list.test', ${org}, 'person' from generate_series(1, ${HOW_MANY}::int) n`;
  });
  afterAll(async () => {
    await sql`delete from identities where org_id = ${org}`;
    await sql`delete from orgs where id = ${org}`;
    await sql.end();
  });

  it("holds everybody, unless a caller asks for fewer", async () => {
    const { listIdentities } = await import("@/modules/identities/service");
    const all = await listIdentities(db, { orgId: org });
    expect(all).toHaveLength(HOW_MANY);
    expect(all.at(-1)!.email).toBe("p230@people-list.test");
    expect(await listIdentities(db, { orgId: org, limit: 10 })).toHaveLength(10);
  });

  it("says beside an assistant's list when there are more", async () => {
    const { adminToolset } = await import("@/mcp/tools");
    const tool = adminToolset.find((t) => t.def.name === "list_people")!;
    const ask = async (args: Record<string, unknown>) => (await tool.handler({} as never, { orgId: org, ...args })) as { content: Array<{ text: string }> };
    const some = await ask({});
    expect(JSON.parse(some.content[0]!.text)).toHaveLength(100);
    expect(some.content[1]!.text).toContain("There are more people than these 100");
    const all = await ask({ limit: HOW_MANY });
    expect(JSON.parse(all.content[0]!.text)).toHaveLength(HOW_MANY);
    expect(all.content).toHaveLength(1);
  });
});
