import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("where the company works", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let home: string;
  let made = false;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    const [row] = await sql`select id from orgs where kind = 'home'`;
    home = row?.id ?? "org_where_test";
    made = !row;
    if (made) await sql`insert into orgs (id, name, kind) values (${home}, 'Where test', 'home')`;
  });
  afterAll(async () => {
    await sql`delete from org_brand where org_id = ${home}`;
    if (made) await sql`delete from orgs where id = ${home}`;
    await sql.end();
  });

  it("reaches the products, is changed without touching the brand, and is refused when it is not a place", async () => {
    const { getOrgBrand, saveOrgBrand } = await import("@/modules/brand/service");
    const { readWorkspaceProfile } = await import("@/modules/workspace-profile/service");
    const save = (input: object) => saveOrgBrand(db, home, { ...input, actorIdentityId: null });
    await save({ accent: "#112233" });
    expect(await readWorkspaceProfile(db)).not.toHaveProperty("country");
    await save({ country: "za", timeZone: "Africa/Johannesburg" });
    expect(await readWorkspaceProfile(db)).toMatchObject({ country: "ZA", timeZone: "Africa/Johannesburg", brand: { accent: "#112233" } });
    await expect(save({ country: "Atlantis" })).rejects.toMatchObject({ code: "bad_country" });
    await expect(save({ timeZone: "Mars/Olympus" })).rejects.toMatchObject({ code: "bad_time_zone" });
    await save({ country: "" });
    expect(await getOrgBrand(db, home)).toMatchObject({ country: null, timeZone: "Africa/Johannesburg", accent: "#112233" });
  });
});
