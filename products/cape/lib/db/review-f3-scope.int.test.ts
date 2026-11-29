import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "@/lib/db/client";
import { callFixture } from "@/lib/test/calls";

/**
 * Full review (database M1, M2, M9): rows the one writer never makes, which the schema let through. Each is cheap to
 * refuse in the database, and the tables were empty in production when the rule arrived.
 */
let f: Awaited<ReturnType<typeof callFixture>>;
let user: string, session: string;
const B = { tenant: "tnt_bbbbbbbbbbbbbbbb", client: "cli_bbbbbbbbbbbbbbbb" };

beforeEach(async () => {
  f = await callFixture();
  const a = await f.agent("jo@cape.test", "Jo");
  user = a.userId; session = a.agentSessionId;
  await sql`INSERT INTO tenants (id, name) VALUES (${B.tenant}, 'Other')`;
  await sql`INSERT INTO clients (id, tenant_id, name) VALUES (${B.client}, ${B.tenant}, 'Other client')`;
  for (const [id, tenant, client] of [["int_aaaaaaaaaaaaaaaa", f.tenantId, "cli_calls"], ["int_bbbbbbbbbbbbbbbb", B.tenant, B.client]])
    await sql`INSERT INTO interactions (id, tenant_id, client_id, direction, state) VALUES (${id}, ${tenant}, ${client}, 'inbound', 'closed')`;
});
const event = (id: string, interaction: string, tenant: string, client: string, type = "wrapup.recorded") =>
  sql`INSERT INTO call_events (id, tenant_id, client_id, interaction_id, type, payload, leader_epoch) VALUES (${id}, ${tenant}, ${client}, ${interaction}, ${type}, '{}', 1)`;
const note = (event: string, interaction: string, tenant: string) =>
  sql`INSERT INTO wrapup_notes (event_id, interaction_id, tenant_id, note) VALUES (${event}, ${interaction}, ${tenant}, 'a note')`;

describe("database M1: a wrap-up note is its own event's: that call, that tenant, a wrap-up", () => {
  it("accepts the note of a wrap-up on its own call", async () => {
    await event("evt_aaaaaaaaaaaaaaa1", "int_aaaaaaaaaaaaaaaa", f.tenantId, "cli_calls");
    await expect(note("evt_aaaaaaaaaaaaaaa1", "int_aaaaaaaaaaaaaaaa", f.tenantId)).resolves.toBeDefined();
  });
  it("refuses one filed under another call or tenant than its event's, or on an event that is not a wrap-up", async () => {
    await event("evt_aaaaaaaaaaaaaaa2", "int_aaaaaaaaaaaaaaaa", f.tenantId, "cli_calls");
    await expect(note("evt_aaaaaaaaaaaaaaa2", "int_bbbbbbbbbbbbbbbb", B.tenant)).rejects.toThrow(/wrapup_notes/);
    await expect(note("evt_aaaaaaaaaaaaaaa2", "int_aaaaaaaaaaaaaaaa", B.tenant)).rejects.toThrow(/wrapup_notes/);
    await event("evt_aaaaaaaaaaaaaaa3", "int_aaaaaaaaaaaaaaaa", f.tenantId, "cli_calls", "queue.left");
    await expect(note("evt_aaaaaaaaaaaaaaa3", "int_aaaaaaaaaaaaaaaa", f.tenantId)).rejects.toThrow(/wrapup_notes/);
  });
});

describe("database M2: a power run's campaign, session and user are one tenant's, its reason a known one", () => {
  async function campaign(id: string, tenant: string, client: string) {
    await sql`INSERT INTO campaigns (id, tenant_id, client_id, name, purpose, outcome_set_id, created_by, updated_by)
      VALUES (${id}, ${tenant}, ${client}, ${id}, 'service', 'ocs_builtinOutbound1', ${user}, ${user})`;
  }
  const run = (id: string, o: { campaign: string; tenant?: string; user?: string; reason?: string | null; state?: string; attempt?: string }) =>
    sql`INSERT INTO power_runs (id, tenant_id, user_id, agent_session_id, campaign_id, state, reason, last_attempt_id)
      VALUES (${id}, ${o.tenant ?? f.tenantId}, ${o.user ?? user}, ${session}, ${o.campaign}, ${o.state ?? "running"}, ${o.reason ?? null}, ${o.attempt ?? null})`;
  it("accepts a run in its own tenant", async () => {
    await campaign("cmp_aaaaaaaaaaaaaaaa", f.tenantId, "cli_calls");
    await expect(run("pwr_aaaaaaaaaaaaaaa1", { campaign: "cmp_aaaaaaaaaaaaaaaa" })).resolves.toBeDefined();
  });
  it("refuses another tenant's campaign, a session that is not the user's, an unknown reason, and an attempt that does not exist", async () => {
    await campaign("cmp_aaaaaaaaaaaaaaaa", f.tenantId, "cli_calls");
    await campaign("cmp_bbbbbbbbbbbbbbbb", B.tenant, B.client);
    await expect(run("pwr_aaaaaaaaaaaaaaa2", { campaign: "cmp_bbbbbbbbbbbbbbbb" })).rejects.toThrow(/power_runs/);
    const other = await f.user("max@cape.test", "Max");
    await expect(run("pwr_aaaaaaaaaaaaaaa3", { campaign: "cmp_aaaaaaaaaaaaaaaa", user: other })).rejects.toThrow(/power_runs/);
    await expect(run("pwr_aaaaaaaaaaaaaaa4", { campaign: "cmp_aaaaaaaaaaaaaaaa", state: "paused", reason: "because" })).rejects.toThrow(/power_runs/);
    await expect(run("pwr_aaaaaaaaaaaaaaa5", { campaign: "cmp_aaaaaaaaaaaaaaaa", attempt: "att_nosuchxxxxxxxxxx" })).rejects.toThrow(/power_runs/);
  });
});

describe("database M9: a reservation never settles below zero, and its state only moves forward", () => {
  const reservation = (id: string) => sql`INSERT INTO reservations (id, class, subject_class, subject_ref, tenant_id, client_id, interaction_id,
      scope_keys, amount, window_start) VALUES (${id}, 'spend', 'outbound-customer', ${"att_" + id.slice(4)}, ${f.tenantId}, 'cli_calls',
      'int_aaaaaaaaaaaaaaaa', ARRAY['tenant'], 1, now())`;
  it("refuses a negative settled amount", async () => {
    await reservation("rsv_aaaaaaaaaaaaaaa1");
    await expect(sql`UPDATE reservations SET settled_amount = -1 WHERE id = 'rsv_aaaaaaaaaaaaaaa1'`).rejects.toThrow(/reservations/);
  });
  it("refuses a released one coming back to held", async () => {
    await reservation("rsv_aaaaaaaaaaaaaaa2");
    await sql`UPDATE reservations SET state = 'released', released_at = now(), released_reason = 'test' WHERE id = 'rsv_aaaaaaaaaaaaaaa2'`;
    await expect(sql`UPDATE reservations SET state = 'held', released_at = NULL, released_reason = NULL WHERE id = 'rsv_aaaaaaaaaaaaaaa2'`)
      .rejects.toThrow(/reservation/);
  });
});
