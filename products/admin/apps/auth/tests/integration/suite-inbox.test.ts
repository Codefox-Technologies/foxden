import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";

/** The suite's one inbox (`modules/suite-inbox`) against a real database: which products are asked, and where a choice goes. */
const asked = vi.hoisted(() => ({ ops: [] as Array<{ app: string; op: Record<string, unknown> }>, silent: "" }));
vi.mock("@/modules/suite-ask", async (real) => ({
  ...(await real<object>()),
  askProduct: async (to: { app: string }, _ask: unknown, op: Record<string, unknown>) => {
    asked.ops.push({ app: to.app, op });
    if (to.app === asked.silent) return new Response(null, { status: 502 });
    if (op.op === "list") return Response.json({ data: [{ id: "n1", app: null, topic: "news", title: `From ${to.app}`, body: null, href: "/x", actorName: null, tone: null, count: 1, readAt: null, createdAt: new Date(0).toISOString() }], unread: 1 });
    return Response.json({
      mail: true,
      digest: { value: "daily", options: [{ value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }] },
      extras: [{ id: "recap", label: "Recap", value: "off", options: [{ value: "on", label: "On" }, { value: "off", label: "Off" }] }],
      topics: [{ id: "news", label: "News", offers: ["now", "off"], email: "off", own: false, inbox: true }],
    });
  },
}));

const who = vi.hoisted(() => ({ id: "" }));
vi.mock("@/modules/suite-inbox/http", async (real) => ({ ...(await real<object>()), whoAsks: async () => (who.id ? { identityId: who.id } : new Response(null, { status: 401 })) }));

for (const app of ["PAMPAS", "CORSAC", "CAPE"]) process.env[`FEED_SECRET_${app}`] = "suite-inbox-feed-secret-0123456789abcdef";

let sql: typeof import("@/db/client").sql;
let suite: typeof import("@/modules/suite-inbox/service");
const org = newId("org");
const ada = newId("idn");
beforeAll(async () => {
  ({ sql } = await import("@/db/client"));
  suite = await import("@/modules/suite-inbox/service");
  await sql`insert into orgs (id, name, kind) values (${org}, 'Suite inbox test', 'client')`;
  await sql`insert into identities (id, email, org_id, kind) values (${ada}, ${`ada-${randomBytes(4).toString("hex")}@inbox.test`}, ${org}, 'person')`;
  // She signed in to three apps once, and Corsac has been taken away since.
  for (const app of ["pampas", "corsac", "cape"] as const) await sql`insert into app_identities (id, identity_id, app, external_user_id) values (${newId("apl")}, ${ada}, ${app}, ${`${app}_ada`})`;
  for (const app of ["pampas", "cape"] as const) await sql`insert into app_grants (id, identity_id, app, role) values (${newId("grt")}, ${ada}, ${app}, 'member')`;
});
beforeEach(() => Object.assign(asked, { ops: [], silent: "" }));
afterAll(async () => {
  await sql`delete from identities where id = ${ada}`;
  await sql`delete from orgs where id = ${org}`;
  await sql.end();
});
const apps = () => [...new Set(asked.ops.map((o) => o.app))].sort();

it("never shows somebody the notices of an app they have lost", async () => {
  expect((await suite.suiteFeed(ada)).data.map((n) => n.title).sort()).toEqual(["From cape", "From pampas"]);
  expect(apps()).toEqual(["cape", "pampas"]);
  asked.ops = [];
  await suite.suiteSettle(ada, "read");
  await suite.suitePreferences(ada);
  expect(apps()).toEqual(["cape", "pampas"]);
});

it("sends each app its own choices only, the digest's schedule as its digest", async () => {
  await suite.applySuitePreferences(ada, { email: { "pampas:news": "now" }, inbox: {}, extras: { "cape:digest": "weekly", "cape:recap": "on", "corsac:recap": "on" } });
  expect(asked.ops.map((o) => [o.app, o.op.change]).sort()).toEqual([
    ["cape", { choices: {}, inbox: {}, digest: "weekly", extras: { recap: "on" } }],
    ["pampas", { choices: { news: "now" }, inbox: {} }],
  ]);
});

it("names an app that did not answer instead of leaving it out unsaid", async () => {
  asked.silent = "cape";
  const prefs = await suite.suitePreferences(ada);
  expect(prefs.silent).toEqual(["cape"]);
  expect(prefs.extras?.map((e) => e.id)).toEqual(["pampas:digest", "pampas:recap"]);
});

it("answers the bell at one address, and an older app's bell at the two it knows", async () => {
  const [now, read, choices] = await Promise.all([import("@/app/api/inbox/route"), import("@/app/api/inbox/read/route"), import("@/app/api/inbox/preferences/route")]);
  const ask = (path: string, method = "GET", body?: unknown) => new Request(`https://admin.test/api/inbox${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  who.id = "";
  expect((await now.GET(ask(""))).status).toBe(401);
  who.id = ada;
  expect((await (await now.GET(ask(""))).json()).data).toHaveLength(2);
  const mine = await (await now.GET(ask("?preferences=1"))).json();
  expect(mine.topics.map((t: { id: string }) => t.id).sort()).toEqual(expect.arrayContaining(["cape:news", "pampas:news"]));
  expect(await (await choices.GET(ask("/preferences"))).json()).toEqual(mine);
  for (const POST of [now.POST, read.POST]) {
    asked.ops = [];
    expect((await POST(ask("", "POST", { ids: ["pampas:n1"] }))).status).toBe(200);
    expect(asked.ops).toEqual([{ app: "pampas", op: expect.objectContaining({ op: "read", ids: ["n1"] }) }]);
  }
  expect((await now.POST(ask("", "POST", { ids: "n1" }))).status).toBe(400);
  for (const PATCH of [now.PATCH, choices.PATCH]) {
    expect((await PATCH(ask("", "PATCH", { choices: { "pampas:news": "now" } }))).status).toBe(200);
    expect((await PATCH(ask("", "PATCH", { choices: { "pampas:nothing": "now" } }))).status).toBe(400);
  }
});
