import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import { subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { buildSuiteEvent, signEventDelivery, type SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { POST } from "@/app/api/suite/events/route";
import { automation, drain, publish, q, runsOf, world, type World } from "@/lib/automations/test-support";
import { recordActivity } from "@/lib/core/card/history";
import { withReadSnapshot } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { resetDb } from "@/lib/test/db";
import { setEnv } from "@/lib/test/env";
import { handleSuiteDelivery } from "./receive";
import { wantedTypes } from "./subscribe";

const ADMIN = "https://admin.example.com";
const FEED = "sechura-feed-secret-0123456789abcdef0123";
afterAll(setEnv({ CODEFOX_AUTH_ORIGIN: ADMIN, CODEFOX_AUTH_FEED_SECRET: FEED, FENNEC_ORIGIN: "https://crm.example.com", CODEFOX_APEX: undefined }));

let w: World;

beforeEach(async () => {
  await resetDb();
  w = await world();
  // The answer to the ask a published automation queues.
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => Response.json({ types: (JSON.parse(String(init.body)) as { types: string[] }).types, enabled: true }));
});
afterEach(() => vi.unstubAllGlobals());

let n = 0;
const dealMoved = (toStageId: string, dealId = "dl_abc123") => buildSuiteEvent({
  id: `evt_${String(++n).padStart(10, "0")}`, type: "fennec.deal.stage_changed", orgId: null,
  subject: { dealId, pipelineId: "pl_1" }, data: { fromStageId: "stg_open", toStageId },
});

async function deliver(event: SuiteEvent, change: { secret?: string; headers?: Record<string, string>; body?: string } = {}) {
  const rawBody = change.body ?? JSON.stringify(event);
  const headers = { ...signEventDelivery({ rawBody, secret: change.secret ?? subscriberDeliverySecret(FEED), event }), ...change.headers };
  const res = await POST(new Request("https://boards.example.com/api/suite/events", { method: "POST", headers, body: rawBody }));
  return { status: res.status, json: await res.json() as Record<string, unknown> };
}

const counts = async () => (await q<{ events: number; runs: number; jobs: number }>(sql`
  SELECT (SELECT count(*) FROM inbound_event)::int AS events, (SELECT count(*) FROM automation_run)::int AS runs,
         (SELECT count(*) FROM ${sql.identifier(w.job.tableName)})::int AS jobs`))[0]!;

const wonDeal = (key = "won") => automation(key, {
  trigger: { kind: "suite.event", source: "fennec", event: "deal.stage_changed", only: { to_stage_id: "stg_won" } },
  actions: [{ kind: "create_record", objectType: "job", board: w.jobs, fields: { title: "Deliver {{trigger.id}}", note: "{{trigger.url}}" } }],
});

describe("a signed delivery", () => {
  it("becomes one kept event and one run, and the record it makes leads back to the deal", async () => {
    await publish(w, [wonDeal()]);
    const event = dealMoved("stg_won");
    expect(await deliver(event)).toEqual({ status: 200, json: { received: true, duplicate: false } });
    const [kept] = await q<{ source: string; channel: string; external_id: string; payload: { type: string; body: Record<string, unknown> } }>(sql`SELECT * FROM inbound_event`);
    expect(kept).toMatchObject({ source: "suite", channel: "fennec.deal.stage_changed", external_id: `fennec:${event.id}` });
    expect(kept!.payload).toMatchObject({ type: "fennec.deal.stage_changed", body: { id: "dl_abc123", toStageId: "stg_won" } });
    await drain();
    expect((await runsOf("won")).map((r) => r.state)).toEqual(["succeeded"]);
    const note = w.job.fields.find((f) => f.key === "note")!.columnName!;
    const [made] = await q<Record<string, unknown>>(sql`SELECT * FROM ${sql.identifier(w.job.tableName)}`);
    expect([made!.title, made![note]]).toEqual(["Deliver dl_abc123", "https://crm.example.com/deals/dl_abc123"]);
    const activity = await withReadSnapshot((tx) => recordActivity(tx, w.seed.admin, made!.id as string));
    expect(activity.entries.find((e) => e.kind === "created")!.madeFrom).toEqual({ app: "fennec", what: "a deal in Customers", href: "https://crm.example.com/deals/dl_abc123" });

    // Admin tries a delivery again when the answer was lost: kept once, run once.
    expect(await deliver(event)).toEqual({ status: 200, json: { received: true, duplicate: true } });
    await drain();
    expect(await counts()).toEqual({ events: 1, runs: 1, jobs: 1 });
  });

  it("is refused before anything is read or kept when its signature, its age or its id does not hold", async () => {
    await publish(w, [wonDeal()]);
    const event = dealMoved("stg_won");
    expect(await deliver(event, { secret: FEED })).toEqual({ status: 401, json: { error: "bad_signature" } });
    expect(await deliver(event, { secret: "another-install-secret-0123456789abcdef" })).toEqual({ status: 401, json: { error: "bad_signature" } });
    expect((await deliver(event, { headers: { [TIMESTAMP_HEADER]: String(Math.floor(Date.now() / 1000) - 3600) } })).status).toBe(401);
    expect(await deliver(event, { headers: { "x-codefox-event-id": "evt_someoneelse" } })).toEqual({ status: 400, json: { error: "invalid_body" } });
    // A field the catalogue does not name is not an event of the suite, whoever signed it.
    const stuffed = { ...event, data: { ...event.data, companyName: "Apex Rigging" } };
    expect(await deliver(stuffed as SuiteEvent, { body: JSON.stringify(stuffed) })).toEqual({ status: 400, json: { error: "invalid_body" } });
    await drain();
    expect(await counts()).toEqual({ events: 0, runs: 0, jobs: 0 });
  });

  it("is answered and not kept when no automation starts from it, whatever its type", async () => {
    await publish(w, [wonDeal()]);
    const signed = buildSuiteEvent({ id: "evt_signed0001", type: "corsac.document.completed", orgId: null, subject: { documentId: "doc_1" }, data: { recipientCount: 2 } });
    expect(await deliver(signed)).toEqual({ status: 200, json: { ignored: true } });
    const deleted = buildSuiteEvent({ id: "evt_deleted001", type: "cape.call.deleted", orgId: null, subject: { callId: "int_1" }, data: { reason: "retention" } });
    expect((await deliver(deleted)).json).toEqual({ ignored: true });
    const later = { ...deleted, id: "evt_later00001", type: "pampas.form.response" };
    expect(await deliver(later as unknown as SuiteEvent, { body: JSON.stringify(later) })).toEqual({ status: 200, json: { ignored: true } });
    await drain();
    expect(await counts()).toEqual({ events: 0, runs: 0, jobs: 0 });
  });

  it("never reaches a workspace that is not the one Admin is connected to", async () => {
    await publish(w, [wonDeal()]);
    // The install's own workspace is its first: with an earlier one here, `w` is somebody else's.
    await q(sql`INSERT INTO workspace (id, name, timezone, created_at) VALUES (${newId()}, 'The connected company', 'Europe/London', now() - interval '1 day')`);
    expect(await deliver(dealMoved("stg_won"))).toEqual({ status: 200, json: { ignored: true } });
    expect(await withReadSnapshot(wantedTypes)).toEqual([]);
    await drain();
    expect(await counts()).toEqual({ events: 0, runs: 0, jobs: 0 });
  });

  it("is turned away while Sechura runs alone", async () => {
    await publish(w, [wonDeal()]);
    const event = dealMoved("stg_won");
    const rawBody = JSON.stringify(event);
    const request = new Request("https://boards.example.com/api/suite/events", { method: "POST", headers: signEventDelivery({ rawBody, secret: subscriberDeliverySecret(FEED), event }), body: rawBody });
    const res = await handleSuiteDelivery(request, { env: { CODEFOX_AUTH_ORIGIN: undefined, CODEFOX_AUTH_FEED_SECRET: undefined } as never });
    expect([res.status, await res.json()]).toEqual([503, { error: "not_configured" }]);
    expect(await counts()).toEqual({ events: 0, runs: 0, jobs: 0 });
  });
});
