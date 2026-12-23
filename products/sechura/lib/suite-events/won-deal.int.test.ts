import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SechuraDealResponse } from "@codefox/shared/contracts/fennec-sechura.ts";
import { subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { buildSuiteEvent, signEventDelivery } from "@codefox/shared/contracts/suite-events.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { dealRead } from "@codefox/shared/suite/fennec-sechura-messages.ts";
import { SUITE_CALL_PATH } from "@codefox/shared/suite/message.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { POST as eventsDoor } from "@/app/api/suite/events/route";
import type { Actor } from "@/lib/access/actor";
import { drain, q } from "@/lib/automations/test-support";
import { applyProposal, approveProposal } from "@/lib/changesets/proposals";
import { dealWork } from "@/lib/fennec/work";
import { installTemplate } from "@/lib/templates/install";
import { resetDb } from "@/lib/test/db";
import { setEnv } from "@/lib/test/env";
import { makePrincipal, makeTeam, seedWorkspace, type Seed } from "@/lib/test/factories";
import { registerAppWriteHooks } from "@/lib/write-hooks";
import { bundledTemplates } from "@/templates/catalog";

/** Once for each deal, however often it is told, and only for a deal Fennec itself says is won. */
const FEED = "sechura-feed-secret-0123456789abcdef0123";
const PAIR = "fennec-sechura-secret-0123456789abcdef01";
const CRM = "https://crm.test.invalid";
afterAll(setEnv({ CODEFOX_AUTH_ORIGIN: "https://admin.test.invalid", CODEFOX_AUTH_FEED_SECRET: FEED, FENNEC_ORIGIN: CRM, SECHURA_FENNEC_SECRET: PAIR, CODEFOX_APEX: undefined }));

let seed: Seed;
let ruth: Actor;
let tom: Actor;
let deals: Record<string, SechuraDealResponse | "down">;
let asked: string[];

const won = (over: Partial<Extract<SechuraDealResponse, { state: "won" }>> = {}): SechuraDealResponse => ({
  state: "won", value: 3_040_000, currency: "GBP", title: "Santini: racking for two sites",
  company: { id: "cmp_santini", name: "Santini Tiles", url: `${CRM}/companies/cmp_santini` }, ownerEmail: ruth.principal.email!, ...over,
});

let n = 0;
async function wonEvent(dealId: string, id = `evt_${String(++n).padStart(10, "0")}`) {
  const event = buildSuiteEvent({ id, type: "fennec.deal.won", orgId: null, subject: { dealId, companyId: "cmp_santini" }, data: { value: 3_040_000, currency: "GBP" } });
  const rawBody = JSON.stringify(event);
  const headers = signEventDelivery({ rawBody, secret: subscriberDeliverySecret(FEED), event });
  const res = await eventsDoor(new Request("https://work.test.invalid/api/suite/events", { method: "POST", headers, body: rawBody }));
  await drain();
  return { id, status: res.status };
}

async function on(type: string): Promise<Array<Record<string, unknown>>> {
  const [t] = await q<{ id: string; table_name: string }>(sql`SELECT id, table_name FROM object_type WHERE key LIKE ${`%.${type}`}`);
  const fields = await q<{ key: string; column_name: string }>(sql`SELECT key, column_name FROM field WHERE object_type_id = ${t!.id} AND column_name IS NOT NULL`);
  const got = await q(sql`SELECT * FROM ${sql.identifier(t!.table_name)} ORDER BY id`);
  return got.map((r) => ({ id: r.id, title: r.title, ...Object.fromEntries(fields.map((f) => [f.key, r[f.column_name]])) }));
}
const failures = () => q(sql`SELECT error FROM automation_run WHERE state = 'failed'`);

beforeAll(() => registerAppWriteHooks());
beforeEach(async () => {
  await resetDb();
  seed = await seedWorkspace();
  ruth = await makePrincipal(seed, { name: "Ruth" });
  tom = await makePrincipal(seed, { name: "Tom" });
  await makeTeam(seed, "delivery", [tom]);
  await makeTeam(seed, "finance", [tom]);
  deals = {};
  asked = [];
  const fennec = standInDoor("fennec", PAIR, [answers(dealRead, ({ dealId }) => {
    asked.push(dealId);
    const deal = deals[dealId] ?? { state: "gone" as const };
    return deal === "down" ? new Response("down", { status: 502 }) : deal;
  })]);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const raw = String(init.body);
    if (new URL(url).pathname !== SUITE_CALL_PATH) return Response.json({ types: (JSON.parse(raw) as { types: string[] }).types, enabled: true });
    return fennec(url, init);
  });
  const projects = bundledTemplates().find((t) => t.key === "projects")!;
  const report = await installTemplate(seed.admin, { file: projects.file } as never);
  for (const p of report.proposals) {
    await approveProposal(seed.admin, { proposalId: p.id, version: p.version, hash: p.hash });
    await applyProposal(seed.admin, { proposalId: p.id, version: p.version });
  }
  await drain();
}, 300_000);
afterEach(() => vi.unstubAllGlobals());

describe("a deal won in Fennec", () => {
  it("makes its client and its project, filled in, and only once however often it is told", async () => {
    deals.dl_1 = won();
    const first = await wonEvent("dl_1");
    expect(first.status).toBe(200);
    expect(asked).toEqual(["dl_1"]);
    const [client, ...moreClients] = await on("client");
    expect(moreClients).toEqual([]);
    expect(client).toMatchObject({ title: "Santini Tiles", fennec_company_id: "cmp_santini", fennec_company: `${CRM}/companies/cmp_santini`, account_manager: ruth.principal.id });
    // The person who won it owns it; delivery leads it.
    const project = { title: "Santini: racking for two sites", source_deal: "dl_1", fennec_deal: `${CRM}/deals/dl_1`, fennec_company_id: "cmp_santini", budget: "3040000", deal_value: "30,400.00 GBP", owner: ruth.principal.id, lead: tom.principal.id };
    expect(await on("project")).toMatchObject([project]);
    expect(await q(sql`SELECT 1 FROM record_link WHERE to_record = ${client!.id as string}`)).toHaveLength(1);

    // The same event again, the same event replayed under another id, and the deal reopened and won a second time.
    await wonEvent("dl_1", first.id);
    await wonEvent("dl_1");
    deals.dl_1 = won({ title: "Won again" });
    await wonEvent("dl_1");
    expect(await on("project")).toMatchObject([project]);
    expect(await on("client")).toHaveLength(1);
    expect(await failures()).toEqual([]);

    // Its owner has no place here, so delivery holds it. Its value is in another currency than the board's
    // money: left out, never relabelled.
    deals.dl_2 = won({ title: "Santini: spare parts", currency: "USD", ownerEmail: "nobody@elsewhere.example" });
    await wonEvent("dl_2");
    expect(await on("client")).toHaveLength(1);
    expect((await on("project"))[1]).toMatchObject({ title: "Santini: spare parts", source_deal: "dl_2", owner: tom.principal.id, budget: null, deal_value: "30,400.00 USD" });
  });

  it("is what Fennec says it is: a deal reopened, lost or gone before the event arrives makes nothing, nor one with no company", async () => {
    deals = { dl_open: { state: "open" }, dl_lost: { state: "lost" }, dl_alone: won({ company: null }) };
    for (const id of ["dl_open", "dl_lost", "dl_gone", "dl_alone"]) expect((await wonEvent(id)).status).toBe(200);
    expect(await on("project")).toEqual([]);
    expect(await on("client")).toEqual([]);
    expect(await failures()).toEqual([]);
  });

  it("is not lost while Fennec is down: the event is refused, kept nowhere, and works when it comes again", async () => {
    deals.dl_1 = "down";
    const { id, status } = await wonEvent("dl_1");
    expect(status).toBe(500);
    expect(await q(sql`SELECT 1 FROM inbound_event`)).toEqual([]);
    deals.dl_1 = won();
    expect((await wonEvent("dl_1", id)).status).toBe(200);
    expect(await on("project")).toHaveLength(1);
  });
});

describe("what Fennec's deal page reads back", () => {
  const read = (who: string, dealId = "dl_1") => dealWork({ dealId, viewerEmail: who }, "https://work.test.invalid", async () => true);

  it("is the project, for somebody who may open it, and only that one was made for somebody who may not", async () => {
    deals.dl_1 = won();
    await wonEvent("dl_1");
    const [project] = await on("project");
    expect(await read(ruth.principal.email!)).toMatchObject({ state: "found", hidden: 0, records: [{ id: project!.id, title: project!.title, due: null, url: `https://work.test.invalid/records/${project!.id as string}` }] });
    expect(await read(ruth.principal.email!, "dl_other")).toEqual({ state: "found", records: [], hidden: 0 });

    await q(sql`UPDATE board SET visibility = 'private', owner_id = ${seed.admin.principal.id}`);
    expect(await read(ruth.principal.email!)).toEqual({ state: "found", records: [], hidden: 1 });
    const guest = await makePrincipal(seed, { name: "Gail", kind: "guest" });
    for (const who of [guest.principal.email!, "stranger@elsewhere.example"]) expect(await read(who)).toEqual({ state: "no_access" });
  });
});
