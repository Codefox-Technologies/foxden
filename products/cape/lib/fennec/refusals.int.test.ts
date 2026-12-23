import { answers, refuse } from "@codefox/shared/suite/door.ts";
import { callTell, contactByNumber, contactRefuseCalls } from "@codefox/shared/suite/fennec-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One "do not call" with Fennec, both ways, against a stand-in for Fennec's suite door.
 * Out: Cape's own entries in force reach it once each, old ones included, through a Fennec that is down or too old to
 * know the message; one said about a client of several goes as that client's, and with a single client it is the company's. In: an entry that came from Fennec ends when Fennec allows the number again, and on no lesser answer;
 * Cape's own never do.
 */
const SECRET = vi.hoisted(() => {
  const secret = "cape-fennec-pair-secret-0123456789abcdef";
  process.env.CAPE_FENNEC_SECRET = secret;
  process.env.FENNEC_ORIGIN = "http://127.0.0.1:9";
  return secret;
});

const { sql, db } = await import("@/lib/db/client");
const { env } = await import("@/lib/config/env");
const { callFixture } = await import("@/lib/test/calls");
const { decide } = await import("@/lib/engine/decide");
const { newId } = await import("@/lib/ids");
const { putLink } = await import("@/lib/fennec/settings");
const { exportCalls, fennecRunner } = await import("@/lib/fennec/deliver");
const { tellRefusals } = await import("@/lib/fennec/refusals");
const { matchesFor } = await import("@/lib/fennec/lookup");
const { completedEvent } = await import("@/lib/fennec/facts");
const { addSuppression, listSuppression, recordObjection, removeSuppression } = await import("@/lib/outbound/suppression");

type Person = { contactId: string; doNotCall: boolean };
const fake = { origin: "https://crm.test.invalid", refusals: [] as Array<Record<string, unknown>>, door: 200, asks: 0,
  people: [] as Person[], number: undefined as boolean | undefined, clients: undefined as string[] | undefined, beforeAnswer: null as null | (() => Promise<void>) };
beforeAll(() => {
  vi.stubGlobal("fetch", standInDoor("fennec", SECRET, [
    answers(contactByNumber, async () => {
      // What this answer says is read before the wait, as a slow Fennec's would be.
      const body = { matches: fake.people.map(p => ({ ...p, name: "Thandi", company: null, url: `${fake.origin}/contacts/${p.contactId}`, ownerEmail: null })),
        ...(fake.number === undefined ? {} : { doNotCall: fake.number }), ...(fake.clients ? { refusedClients: fake.clients } : {}) };
      const wait = fake.beforeAnswer; fake.beforeAnswer = null;
      await wait?.();
      return body;
    }),
    answers(contactRefuseCalls, refusal => {
      fake.asks++;
      if (fake.door !== 200) return refuse(fake.door === 404 ? "unknown_message" : "down", fake.door);
      fake.refusals.push(refusal);
      return { marked: 1 };
    }),
  ]));
});
afterAll(() => vi.unstubAllGlobals());

const NUMBER = "+27820000001";
const e = () => ({ ...env(), FENNEC_ORIGIN: fake.origin, CAPE_FENNEC_SECRET: SECRET });
let f: Awaited<ReturnType<typeof callFixture>>;
let admin: { userId: string; req: Request };
const link = (enabled: boolean) => db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_calls", enabled, orgId: "org_codefox_ai", userId: admin.userId }));
const add = async (number = NUMBER, reason?: string) => {
  const r = await addSuppression(admin, f.tenantId, { number, reason });
  if (r.status !== "ok") throw new Error(r.status);
  return r.entry.id;
};
const tell = () => tellRefusals({ env: e() });
const ask = () => matchesFor({ tenantId: f.tenantId, clientId: "cli_calls", e164: NUMBER }, { env: e(), force: true, maxAgeMs: 0 });
const retryNow = () => sql`UPDATE fennec_refusals SET try_after = clock_timestamp() WHERE told_at IS NULL`;
const inForce = async () => (await listSuppression(f.tenantId)).map(s => s.source).sort();
const entry = (over: Record<string, unknown>) => sql`INSERT INTO suppression_entries ${sql({ id: newId("sup"), tenant_id: f.tenantId, scope: "client", scope_id: "cli_calls",
  e164: NUMBER, source: "objection", ...over } as never)}`;

beforeEach(async () => {
  f = await callFixture();
  admin = { userId: await f.user("ada@example.com", "Ada"), req: new Request("http://localhost") };
  await link(true);
  Object.assign(fake, { refusals: [], door: 200, asks: 0, people: [], number: undefined, clients: undefined, beforeAnswer: null });
});

describe("Cape tells Fennec", () => {
  it("a number added by hand, with why, once, and logs it without the number", async () => {
    const id = await add(NUMBER, "Asked by email");
    expect(await tell()).toEqual({ told: 1, refused: null });
    expect(fake.refusals).toEqual([{ refusalId: id, e164: NUMBER, source: "tenant-block", reason: "Asked by email" }]);
    expect(await tell()).toEqual({ told: 0, refused: null });
    expect((await listSuppression(f.tenantId))[0].inFennec).toBe(true);
    const [log] = await sql`SELECT app, subject, detail FROM access_log WHERE action = 'fennec.do_not_call'`;
    expect(log).toEqual({ app: "fennec", subject: `suppression:${id}`, detail: { marked: 1 } });
  });

  it("an objection for a linked client, and nothing of a campaign's, an expired, a removed or Fennec's own entry, or another client's", async () => {
    await sql`INSERT INTO clients (id, tenant_id, name) VALUES ('cli_other', ${f.tenantId}, 'Other')`;
    await entry({ e164: "+27820000002" });
    await entry({ e164: "+27820000003", scope: "campaign", scope_id: "cmp_x" });
    await entry({ e164: "+27820000004", expires_at: new Date(Date.now() - 1000).toISOString() });
    await entry({ e164: "+27820000005", source: "fennec" });
    await entry({ e164: "+27820000006", scope_id: "cli_other" });
    await removeSuppression(admin, f.tenantId, await add("+27820000007"));
    await tell();
    expect(fake.refusals.map(r => r.e164)).toEqual(["+27820000002"]);
  });

  it("nothing while the link is off, and what was added meanwhile once it is on, newest first and a few a pass", async () => {
    await link(false);
    for (let n = 1; n <= 7; n++) await add(`+2782000001${n}`);
    expect((await tell()).told).toBe(0);
    await link(true);
    expect((await tell()).told).toBe(5);
    expect(fake.refusals[0].e164).toBe("+27820000017");
    expect((await tell()).told).toBe(2);
    expect(new Set(fake.refusals.map(r => r.e164)).size).toBe(7);
  });

  it("a Fennec without the door is asked once in a while, never given up on, and has everything once it is updated", async () => {
    fake.door = 404;
    await add("+27820000021"); await add("+27820000022");
    const runner = fennecRunner(null, { storageDir: "/tmp", env: e() });
    await runner.pass(() => false); await runner.pass(() => false);
    expect(fake.asks).toBe(1);
    // Far more tries than a call's delivery gets.
    for (let n = 0; n < 40; n++) { await retryNow(); expect((await tell()).refused).toBe("404"); }
    const [late] = await sql`SELECT max(try_after) <= clock_timestamp() + interval '61 minutes' AS hourly FROM fennec_refusals`;
    expect(late.hourly).toBe(true);
    expect((await listSuppression(f.tenantId)).map(s => s.inFennec)).toEqual([false, false]);
    fake.door = 200; await retryNow();
    expect(await tell()).toEqual({ told: 2, refused: null });
  });
});

describe("a no said about one client", () => {
  const second = async () => {
    await sql`INSERT INTO clients (id, tenant_id, name) VALUES ('cli_other', ${f.tenantId}, 'Other')`;
    await db.transaction(tx => putLink(tx, { tenantId: f.tenantId, clientId: "cli_other", enabled: true, orgId: "org_codefox_ai", userId: admin.userId }));
  };
  const askFor = (clientId: string, e164 = NUMBER) => matchesFor({ tenantId: f.tenantId, clientId, e164 }, { env: e(), force: true, maxAgeMs: 0 });
  const blockedFor = async () => (await sql`SELECT scope_id FROM suppression_entries WHERE source = 'fennec' AND removed_at IS NULL ORDER BY 1`).map(r => r.scope_id);
  const optedOut = async () => {
    const c = await f.customerCall("CA" + "1".repeat(32));
    const id = c.plan.interactionId;
    await decide(f.worker.engine, dx => dx.event("wrapup.recorded", { outcome: "do_not_call", outcomeSet: "outbound-p2", hasNote: false,
      flags: { humanAnswered: true, contact: true, optOut: true, terminal: true } }, { tenantId: f.tenantId, clientId: "cli_calls", interactionId: id }));
    await sql`UPDATE interactions SET state = 'closed', closed_at = clock_timestamp() WHERE id = ${id}`;
    return db.transaction(tx => completedEvent(tx, id, { link: { clientId: "cli_calls", tenantId: f.tenantId, enabled: true, orgId: "org_codefox_ai", enabledAt: null },
      storageDir: "/tmp", capeOrigin: fake.origin, now: new Date(), trigger: "wrap-up" }));
  };

  it("goes to Fennec with the client, and one added for every line goes without", async () => {
    await second();
    await entry({ e164: "+27820000031" });
    await add("+27820000032");
    await tell();
    expect(fake.refusals.map(r => [r.e164, r.client]).sort()).toEqual([["+27820000031", { id: "cli_calls", name: "Calls client" }], ["+27820000032", undefined]]);
  });

  it("is the company's where that client is the only one", async () => {
    await entry({ e164: "+27820000031" });
    await tell();
    expect(fake.refusals[0]).not.toHaveProperty("client");
  });

  it("the call's own record says it too", async () => {
    await second();
    expect(await optedOut()).toMatchObject({ disposition: { category: "do_not_contact" }, refusedClient: { id: "cli_calls", name: "Calls client" } });
  });

  it("and says nothing where that client is the only one, so Fennec marks the person", async () => {
    const event = await optedOut();
    expect(event).toMatchObject({ disposition: { category: "do_not_contact" } });
    expect(event).not.toHaveProperty("refusedClient");
  });

  it("Fennec's answer blocks that client on every number it names, never another, and ends once Fennec allows it", async () => {
    await second();
    fake.people = [{ contactId: "ct_1", doNotCall: false }]; fake.number = false; fake.clients = ["cli_calls"];
    await askFor("cli_calls"); await askFor("cli_other");
    expect(await blockedFor()).toEqual(["cli_calls"]);
    fake.clients = [];
    await askFor("cli_calls");
    expect(await blockedFor()).toEqual([]);
  });

  it("a Fennec from before clients were told refuses it for everybody, and Cape obeys that as it did", async () => {
    await second();
    fake.people = [{ contactId: "ct_1", doNotCall: true }];
    await askFor("cli_calls"); await askFor("cli_other");
    expect(await blockedFor()).toEqual(["cli_calls", "cli_other"]);
  });
});

describe("Fennec allows a number again", () => {
  const block = async () => { fake.people = [{ contactId: "ct_1", doNotCall: true }]; await ask(); expect(await inForce()).toEqual(["fennec"]); };

  it("ends the entry that came from it, says so, and blocks again when Fennec marks it again", async () => {
    await block();
    fake.people = [{ contactId: "ct_1", doNotCall: false }];
    await ask();
    expect(await inForce()).toEqual([]);
    expect((await listSuppression(f.tenantId, { removed: true }))[0]).toMatchObject({ source: "fennec", removedBy: "Customers" });
    expect(await sql`SELECT app FROM access_log WHERE action = 'fennec.do_not_call_ended'`).toHaveLength(1);
    await block();
  });

  it("keeps it while anyone on the number is marked, the number itself is refused, nobody is there, or Fennec does not answer", async () => {
    await block();
    fake.people = [{ contactId: "ct_1", doNotCall: false }, { contactId: "ct_2", doNotCall: true }]; await ask();
    expect(await inForce()).toEqual(["fennec"]);
    fake.people = [{ contactId: "ct_1", doNotCall: false }]; fake.number = true; await ask();
    expect(await inForce()).toEqual(["fennec"]);
    fake.people = []; fake.number = false; await ask();
    expect(await inForce()).toEqual(["fennec"]);
    await matchesFor({ tenantId: f.tenantId, clientId: "cli_calls", e164: NUMBER }, { env: { ...e(), FENNEC_ORIGIN: "http://127.0.0.1:9" }, force: true, maxAgeMs: 0 });
    expect(await inForce()).toEqual(["fennec"]);
  });

  it("a full five from an older Fennec, which says nothing about the number, may hide a sixth: kept", async () => {
    await block();
    fake.people = [1, 2, 3, 4, 5].map(n => ({ contactId: `ct_${n}`, doNotCall: false })); await ask();
    expect(await inForce()).toEqual(["fennec"]);
    fake.number = false; await ask();
    expect(await inForce()).toEqual([]);
  });

  it("an answer overtaken by a newer one that blocks ends nothing", async () => {
    await block();
    fake.people = [{ contactId: "ct_1", doNotCall: false }];
    fake.beforeAnswer = async () => { fake.people = [{ contactId: "ct_1", doNotCall: true }]; await ask(); };
    await ask();
    expect(await inForce()).toEqual(["fennec"]);
  });

  it("never touches Cape's own, an objection made while Fennec's entry was in force included", async () => {
    await block();
    const c = await f.customerCall("CA" + "1".repeat(32));
    const objection = await db.transaction(tx => recordObjection(tx, { tenantId: f.tenantId, clientId: "cli_calls", e164: NUMBER, userId: admin.userId, interactionId: c.plan.interactionId }));
    expect(objection).not.toBeNull();
    await add();
    fake.people = [{ contactId: "ct_1", doNotCall: false }]; fake.number = false; await ask();
    expect(await inForce()).toEqual(["objection", "tenant-block"]);
  });

  it("keeps its entry where an objection from before this was recorded only on the call", async () => {
    await block();
    const c = await f.customerCall("CA" + "1".repeat(32));
    await decide(f.worker.engine, dx => dx.event("suppression.added", { suppressionId: null, already: true, source: "objection", userId: admin.userId },
      { tenantId: f.tenantId, clientId: "cli_calls", interactionId: c.plan.interactionId }));
    fake.people = [{ contactId: "ct_1", doNotCall: false }]; fake.number = false; await ask();
    expect(await inForce()).toEqual(["fennec"]);
  });

  it("an entry an admin removed here is not added again, whatever Fennec says", async () => {
    await block();
    await removeSuppression(admin, f.tenantId, (await listSuppression(f.tenantId))[0].id);
    await ask();
    expect(await inForce()).toEqual([]);
  });

  it("taking Cape's own entry off does not allow a number Fennec holds: the next answer blocks it as Fennec's", async () => {
    const id = await add();
    fake.people = [{ contactId: "ct_1", doNotCall: true }]; await ask();
    expect(await inForce()).toEqual(["tenant-block"]);
    await removeSuppression(admin, f.tenantId, id);
    await ask();
    expect(await inForce()).toEqual(["fennec"]);
  });
});

describe("a call that cannot be sent", () => {
  const settled = async (sid: string, endedMinutesAgo: number) => {
    const c = await f.customerCall("CA" + sid.repeat(32));
    const id = c.plan.interactionId;
    await decide(f.worker.engine, dx => dx.event("wrapup.recorded", { outcome: "interested", outcomeSet: "outbound-p2", hasNote: false,
      flags: { humanAnswered: true, contact: true, optOut: false, terminal: true } }, { tenantId: f.tenantId, clientId: "cli_calls", interactionId: id }));
    await sql`UPDATE interactions SET state = 'closed', closed_at = clock_timestamp() - ${endedMinutesAgo} * interval '1 minute' WHERE id = ${id}`;
    return id;
  };
  const deliveries = async () => sql`SELECT interaction_id, state, last_code FROM fennec_deliveries ORDER BY created_at`;

  it("says so to the leads, and does not hold up the calls after it", async () => {
    await sql`UPDATE fennec_links SET enabled_at = clock_timestamp() - interval '1 day'`;
    const bad = await settled("1", 90);
    // A number no contract carries: what the call holds is refused every time it is built.
    await sql`UPDATE caller_numbers SET e164 = 'not-a-number' WHERE interaction_id = ${bad}`;
    const good = await settled("2", 80);
    await exportCalls({ storageDir: "/tmp", env: e(), owner: f.worker.engine });
    expect(await deliveries()).toMatchObject([
      { interaction_id: bad, state: "dead", last_code: "not_sendable" },
      { interaction_id: good, state: "pending" },
    ]);
    expect(await sql`SELECT 1 FROM call_events WHERE type = 'alert.raised' AND payload->>'kind' = 'fennec_undelivered'`).toHaveLength(1);
  });

  it("is told to Fennec through its door: taken, given up when Fennec says no, tried again when it is down", async () => {
    await sql`UPDATE fennec_links SET enabled_at = clock_timestamp() - interval '1 day'`;
    const id = await settled("4", 90);
    const told: unknown[] = [];
    let reply: () => unknown = () => refuse("down", 503);
    const door = standInDoor("fennec", SECRET, [answers(callTell, (event) => (told.push(event), reply() as never))]);
    const pass = async () => {
      await sql`UPDATE job_outbox SET run_at = clock_timestamp() WHERE status IN ('pending', 'failed')`;
      await fennecRunner(f.worker.engine, { storageDir: "/tmp", env: e(), fetchImpl: door }).pass(() => false);
    };
    await pass();
    expect(await deliveries()).toMatchObject([{ interaction_id: id, state: "pending", last_code: "503" }]);
    reply = () => ({ accepted: true, replay: false });
    await pass();
    expect(await deliveries()).toMatchObject([{ interaction_id: id, state: "delivered" }]);
    expect(told).toHaveLength(2);
    expect(told[1]).toMatchObject({ type: "call.completed" });
    await settled("5", 80);
    reply = () => refuse("wrong_organisation", 403);
    await pass();
    expect((await deliveries())[1]).toMatchObject({ state: "dead", last_code: "403" });
  });

  it("an agent whose sign-in address is not one the contract carries costs the call nothing but the agent", async () => {
    await sql`UPDATE fennec_links SET enabled_at = clock_timestamp() - interval '1 day'`;
    const id = await settled("3", 90);
    const owner = await f.user("admin@localhost", "Ada");
    await sql`UPDATE interactions SET owner_user_id = ${owner} WHERE id = ${id}`;
    await exportCalls({ storageDir: "/tmp", env: e(), owner: f.worker.engine });
    expect(await sql`SELECT state, body->>'agentEmail' AS agent FROM fennec_deliveries`).toMatchObject([{ state: "pending", agent: null }]);
  });
});
