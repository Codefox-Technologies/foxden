import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

vi.mock("@/lib/configured-apps", () => ({ installedProducts: () => ["pampas", "fennec"], configuredApps: () => ["pampas", "fennec"] }));
vi.mock("@/modules/provision/service", () => ({ inviteIntoProduct: async () => ({ ok: true }), describeInvitation: () => "sent." }));

describe("asking for an app", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let asks: typeof import("@/modules/access-asks/service");
  let save: typeof import("@/modules/grants/person-access").savePersonAccess;
  const client = newId("org");
  let home: string;
  let createdHome = false;
  const id: Record<string, string> = {};
  const bell = async (who: string) => (await sql`select title, href, count, read_at from inbox_notices where user_id = ${id[who]!} order by created_at`).map((n) => ({ ...n }));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    asks = await import("@/modules/access-asks/service");
    ({ savePersonAccess: save } = await import("@/modules/grants/person-access"));
    // There is one home organisation, whoever made it first.
    const [org] = await sql`select id from orgs where kind = 'home'`;
    home = org?.id ?? newId("org");
    createdHome = !org;
    if (createdHome) await sql`insert into orgs (id, name, kind) values (${home}, 'Asks home', 'home')`;
    await sql`insert into orgs (id, name, kind) values (${client}, 'Asks client', 'client')`;
    for (const [who, org] of [["owner", home], ["ada", home], ["guest", client]] as const) {
      id[who] = newId("idn");
      await sql`insert into identities (id, email, name, org_id, kind) values (${id[who]!}, ${`${who}-${randomBytes(4).toString("hex")}@asks.test`}, ${who === "ada" ? "Ada Lane" : null}, ${org}, 'person')`;
    }
    await sql`insert into app_grants (id, identity_id, app, role) values (${newId("grt")}, ${id.owner!}, 'management', 'owner')`;
  });
  afterAll(async () => {
    await sql`delete from inbox_notices where user_id in ${sql(Object.values(id))}`;
    await sql`delete from inbox_choices where user_id in ${sql(Object.values(id))}`;
    await sql`delete from identities where id in ${sql(Object.values(id))}`;
    await sql`delete from orgs where id = ${client}`;
    if (createdHome) await sql`delete from orgs where id = ${home}`;
    await sql.end();
  });

  it("reaches the Owner once, however often it is pressed, and opens the person with the app chosen", async () => {
    expect(await asks.askForApp(db, id.ada!, "pampas")).toBe("asked");
    expect(await asks.askForApp(db, id.ada!, "pampas")).toBe("asked");
    expect(await bell("owner")).toEqual([{ title: "Ada Lane asks for Pampas Forms", href: `/people/${id.ada}?give=pampas`, count: 2, read_at: null }]);
  });

  it("is not a way into an app that is not installed, already held, or kept from the person's organisation", async () => {
    expect(await asks.askForApp(db, id.ada!, "cape")).toBe("not_askable");
    expect(await asks.askForApp(db, id.guest!, "fennec")).toBe("not_askable");
    expect(await bell("owner")).toHaveLength(1);
  });

  it("is answered by giving the app: gone from the Owner's bell, and the person is told", async () => {
    await save(db, { identityId: id.ada!, levels: [["pampas", "member"]], actorIdentityId: id.owner! });
    expect(await bell("owner")).toEqual([]);
    expect(await bell("ada")).toEqual([{ title: "You can use Pampas Forms now", href: "/profile", count: 1, read_at: null }]);
    expect(await asks.askForApp(db, id.ada!, "pampas")).toBe("not_askable");
  });

  it("is seen and answered over MCP too, by the person's address", async () => {
    const { adminToolset } = await import("@/mcp/tools");
    const [{ email }] = (await sql`select email from identities where id = ${id.ada!}`) as unknown as [{ email: string }];
    const caller = { identityId: id.owner!, orgId: home, email: "owner@asks.test", role: "owner" } as never;
    const call = async (name: string, args: Record<string, unknown>) => {
      const answer = await adminToolset.find((tool) => tool.def.name === name)!.handler(caller, args);
      return { error: answer.isError === true, text: answer.content.map((part) => ("text" in part ? part.text : "")).join("\n") };
    };
    await save(db, { identityId: id.ada!, levels: [["pampas", ""]], actorIdentityId: id.owner! });
    await sql`delete from inbox_notices where user_id = ${id.ada!}`;
    await asks.askForApp(db, id.ada!, "pampas");
    expect((await call("list_access_requests", {})).text).toContain(id.ada!);
    expect((await call("check_access", { identityId: email, app: "pampas" })).text).toContain("They have not been given this product");

    expect((await call("grant_app", { identityId: email.toUpperCase(), app: "pampas", role: "member" })).text).toContain("Granted pampas:member");
    expect((await call("list_access_requests", {})).text).not.toContain(id.ada!);
    expect(await bell("ada")).toEqual([{ title: "You can use Pampas Forms now", href: "/profile", count: 1, read_at: null }]);
    const missing = await call("grant_app", { identityId: "nobody@asks.test", app: "pampas", role: "member" });
    expect(missing).toMatchObject({ error: true, text: expect.stringContaining("invite_person") });
    expect(await call("grant_app", { identityId: email, app: "management", role: "owner" })).toMatchObject({ error: true });
    await sql`delete from inbox_notices where user_id = ${id.ada!}`;
  });

  it("says so when no Owner takes these notices, rather than that it was asked", async () => {
    await save(db, { identityId: id.ada!, levels: [["pampas", ""]], actorIdentityId: id.owner! });
    for (const [owner] of await sql`select identity_id from app_grants where app = 'management' and role = 'owner' and revoked_at is null`.values()) {
      await sql`insert into inbox_choices (user_id, topic, inbox, email_when) values (${owner as string}, 'access', false, 'off') on conflict (user_id, topic) do update set inbox = false`;
    }
    expect(await asks.askForApp(db, id.ada!, "pampas")).toBe("unheard");
    await sql`delete from inbox_choices where topic = 'access'`;
  });
});
