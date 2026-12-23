import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { TodayEntry, TodayTick, TodayTicked } from "@codefox/shared/contracts/today.ts";
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { SUITE_CALL_PATH } from "@codefox/shared/suite/message.ts";
import { newId } from "@/common/ids";

const SECRET = "today-feed-secret-0123456789abcdef-0123";
process.env.FEED_SECRET_FENNEC = SECRET;
process.env.FEED_SECRET_RECALL = SECRET;
process.env.FEED_SECRET_CAPE = SECRET;
process.env.SECHURA_ORIGIN = "https://work.codefox.ai";

const entry = (id: string, over: Partial<TodayEntry> = {}): TodayEntry => ({ id, kind: "task", title: id, detail: null, at: null, due: "2020-01-01", href: `/${id}`, ...over });

const APPS: Record<string, AppId> = { crm: "fennec", meet: "recall", calls: "cape" };

describe("a person's day across the suite", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let todayFor: typeof import("@/modules/today/service").todayFor;
  let dayPageFor: typeof import("@/modules/today/service").dayPageFor;
  let markToday: typeof import("@/modules/today/service").markToday;
  let home: string;
  let createdHome = false;
  const ids: string[] = [];

  async function person(linked: string[], granted = linked): Promise<string> {
    const id = newId("idn");
    ids.push(id);
    await sql`insert into identities (id, email, org_id) values (${id}, ${`${randomBytes(4).toString("hex")}@today.test`}, ${home})`;
    for (const app of linked) await sql`insert into app_identities (id, identity_id, app, external_user_id) values (${newId("apl")}, ${id}, ${app}, ${`${app}-${id}`})`;
    for (const app of granted) await sql`insert into app_grants (id, identity_id, app, role) values (${newId("grt")}, ${id}, ${app}, 'member')`;
    return id;
  }
  /** Each host's entries, or a status it answers with; the rest never answer. Returns who was asked. */
  function products(at: Record<string, TodayEntry[] | number>) {
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const host = new URL(url).hostname.split(".")[0]!;
      const says = at[host];
      if (typeof says === "number") return new Response("{}", { status: says });
      if (!says) throw new Error("no answer");
      return chassisAdminRoutes(APPS[host]!, { secret: () => SECRET, today: async ({ user }) => (asked.push(user), { items: says }) }).door(new Request(url, init));
    });
    return asked;
  }

  /** What each says of a tick, else it never answers. Returns what each was asked. */
  function ticking(at: Record<string, TodayTicked | null>) {
    const asked: [string, TodayTick][] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const { hostname, pathname } = new URL(url);
      const host = hostname.split(".")[0]!;
      expect(pathname).toBe(SUITE_CALL_PATH);
      if (!(host in at)) throw new Error("no answer");
      return chassisAdminRoutes(APPS[host]!, { secret: () => SECRET, todayDone: async (tick) => (asked.push([host, tick]), at[host]!) }).door(new Request(url, init));
    });
    return asked;
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    ({ dayPageFor, todayFor, markToday } = await import("@/modules/today/service"));
    const [org] = await sql`select id from orgs where kind = 'home'`;
    home = org?.id ?? newId("org");
    if (!org) {
      createdHome = true;
      await sql`insert into orgs (id, name, kind) values (${home}, 'Today test', 'home')`;
    }
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const id of ids.splice(0)) await sql`delete from identities where id = ${id}`;
  });
  afterAll(async () => {
    if (createdHome) await sql`delete from orgs where id = ${home}`;
    await sql.end();
  });

  it("asks as who they are in each product, and never one they have no live grant to", async () => {
    const asked = products({ crm: [entry("a")], meet: [entry("b")], calls: [entry("c")] });
    const id = await person(["fennec", "recall", "cape"], ["fennec"]);
    await sql`insert into app_grants (id, identity_id, app, role, revoked_at) values (${newId("grt")}, ${id}, 'cape', 'member', now())`;
    const day = await todayFor(db, id, "UTC");
    expect(asked).toEqual([`fennec-${id}`]);
    expect(day.due).toMatchObject([{ id: "fennec:a", place: "Customers", overdue: true, href: "https://crm.codefox.ai/a" }]);
    expect(day.silent).toEqual([]);
  });

  it("names a product that is silent, and one too old to have Today, and still shows the rest", async () => {
    products({ crm: [entry("a")], meet: 404 });
    const day = await todayFor(db, await person(["fennec", "recall", "cape"]), "UTC");
    expect(day.due).toHaveLength(1);
    expect([...day.silent].sort()).toEqual(["Meetings", "Phone"]);
  });

  it("puts what waits with no due date after what is due", async () => {
    products({ crm: [entry("task")], meet: [entry("reply", { due: null, since: "2019-01-01T09:00:00Z" })] });
    const day = await todayFor(db, await person(["fennec", "recall"]), "UTC");
    expect(day.due).toMatchObject([{ id: "fennec:task", due: "2020-01-01" }, { id: "recall:reply", due: null, since: "2019-01-01T09:00:00Z", overdue: false }]);
  });

  it("shows one thing two products list once, and keeps two that one product lists", async () => {
    products({
      crm: [entry("task", { of: "agreed:m_1:abc", due: "2020-01-03" }), entry("own", { due: "2020-01-04" })],
      meet: [entry("item", { of: "agreed:m_1:abc" }), entry("again", { of: "agreed:m_1:abc" })],
    });
    const day = await todayFor(db, await person(["fennec", "recall"]), "UTC");
    expect(day.due.map((row) => row.id)).toEqual(["recall:again", "recall:item", "fennec:own"]);
  });

  it("offers a tick where the product does, and not where another place lists the same and cannot", async () => {
    const can = ["done"];
    products({ crm: [entry("a", { can }), entry("b"), entry("c", { can, of: "call:1" })], calls: [entry("d", { due: "2020-01-02", of: "call:1" }), entry("e", { can })] });
    const day = await todayFor(db, await person(["fennec", "cape"]), "UTC");
    expect(day.due.map((row) => [row.id, row.tick])).toEqual([["fennec:a", true], ["fennec:b", false], ["fennec:c", false], ["cape:e", false]]);
  });

  it("ticks as who they are there, and never where they have no live grant", async () => {
    const asked = ticking({ crm: { changed: ["a"] }, meet: { changed: ["b"] } });
    const id = await person(["fennec", "recall"], ["fennec"]);
    expect(await markToday(db, id, ["fennec:a"], true)).toEqual({ changed: ["fennec:a"], refused: null, left: null });
    expect(await markToday(db, id, ["recall:b"], true)).toEqual({ changed: [], refused: { place: "Meetings", why: "gone" }, left: null });
    expect(asked).toEqual([["crm", { user: `fennec-${id}`, id: "a", done: true }]]);
  });

  it("ticks what a meeting agreed in both places, says when one did not answer, and takes back only what it changed", async () => {
    const of = "agreed:m_1:0123456789ab";
    const id = await person(["fennec", "recall", "cape"]);
    let asked = ticking({ meet: { changed: ["m_1:ai_x"], of }, crm: { changed: ["tsk_1"], of } });
    expect(await markToday(db, id, ["recall:m_1:ai_x"], true)).toEqual({ changed: ["recall:m_1:ai_x", "fennec:tsk_1"], refused: null, left: null });
    expect(asked).toEqual([["meet", { user: `recall-${id}`, id: "m_1:ai_x", done: true }], ["crm", { user: `fennec-${id}`, of, done: true }]]);
    asked = ticking({ meet: { changed: ["m_1:ai_x"], of }, crm: { changed: ["tsk_1"], of } });
    await markToday(db, id, ["recall:m_1:ai_x", "fennec:tsk_1"], false);
    expect(asked.map(([host, tick]) => [host, "id" in tick && tick.id, tick.done]).sort()).toEqual([["crm", "tsk_1", false], ["meet", "m_1:ai_x", false]]);
    ticking({ meet: { changed: ["m_1:ai_x"], of } });
    expect(await markToday(db, id, ["recall:m_1:ai_x"], true)).toMatchObject({ refused: null, left: "Customers" });
  });

  it("says why when the product refused or did not answer", async () => {
    const id = await person(["fennec", "recall"]);
    ticking({ crm: null });
    expect((await markToday(db, id, ["fennec:a"], true)).refused).toEqual({ place: "Customers", why: "gone" });
    expect((await markToday(db, id, ["recall:b"], true)).refused).toEqual({ place: "Meetings", why: "silent" });
  });

  it("leaves out the product whose page is asking", async () => {
    const asked = products({ crm: [entry("a")], meet: [entry("b")] });
    const id = await person(["fennec", "recall"]);
    expect((await todayFor(db, id, "UTC", "fennec")).due.map((row) => row.id)).toEqual(["recall:b"]);
    expect(asked).toEqual([`recall-${id}`]);
  });

  it("leads to Work's Home only for somebody who may open Work now", async () => {
    expect(await dayPageFor(db, await person(["fennec"]))).toBeNull();
    const id = await person([], ["sechura"]);
    expect(await dayPageFor(db, id)).toBe("https://work.codefox.ai/");
    await sql`update app_grants set revoked_at = now() where identity_id = ${id}`;
    expect(await dayPageFor(db, id)).toBeNull();
  });

  it("takes a tick from a suite origin only", async () => {
    const { POST } = await import("@/app/api/today/route");
    const { appUrl } = await import("@/lib/app-url");
    const post = (origin?: string) => POST(new Request(appUrl("/api/today"), { method: "POST", headers: origin ? { origin } : {}, body: JSON.stringify({ ids: ["fennec:a"], done: true }) }));
    expect((await post()).status).toBe(403);
    expect((await post("https://crm.example.org")).status).toBe(403);
    const { OPTIONS } = await import("@/app/api/today/route");
    const allowed = (origin: string) => OPTIONS(new Request(appUrl("/api/today"), { method: "OPTIONS", headers: { origin } })).headers.get("access-control-allow-origin");
    expect([allowed("https://crm.codefox.ai"), allowed("https://crm.example.org")]).toEqual(["https://crm.codefox.ai", null]);
  });
});
