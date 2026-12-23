import { beforeEach, expect, it, vi } from "vitest";

const SECRET = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_FEED_SECRET = "cape-feed-secret-0123456789abcdef-0123";
  process.env.CODEFOX_AUTH_ORIGIN = "https://admin.example.com";
  return process.env.CODEFOX_AUTH_FEED_SECRET;
});
const { sql } = await import("@/lib/db/client");
const { newId } = await import("@/lib/ids");
const { callFixture } = await import("@/lib/test/calls");
const { doNotContactAnswerSchema } = await import("@codefox/shared/contracts/do-not-contact.ts");
const { doNotContactRead } = await import("@codefox/shared/suite/admin-messages.ts");
const { adminAsks } = await import("@codefox/shared/testing/suite-door.ts");
const admin = adminAsks((await import("@/app/api/suite/call/route")).POST, "cape", SECRET);

let f: Awaited<ReturnType<typeof callFixture>>;
let ada: string;
const entry = (over: Record<string, unknown>) => sql`INSERT INTO suppression_entries ${sql({ id: newId("sup"), tenant_id: f.tenantId, scope: "client", scope_id: "cli_calls",
  source: "objection", ...over } as never)}`;
const ask = (secret?: string) => admin(doNotContactRead, {}, secret);
const read = async () => doNotContactAnswerSchema.parse(await (await ask()).json());

beforeEach(async () => { f = await callFixture(); ada = await f.user("ada@example.com", "Ada"); });

it("refuses a request Admin did not sign", async () => {
  await entry({ e164: "+27820000001" });
  expect((await ask("another-secret-0123456789abcdef-01234")).status).toBe(401);
});

it("keeps whom each entry covers, its expiry and its lift, and leaves out one that ran out", async () => {
  const soon = new Date(Date.now() + 86_400_000).toISOString();
  await sql`INSERT INTO campaigns ${sql({ id: "cmp_spring", tenant_id: f.tenantId, client_id: "cli_calls", name: "Spring", purpose: "service", outcome_set_id: "ocs_builtinOutbound1", created_by: ada, updated_by: ada } as never)}`;
  await entry({ e164: "+27820000001", scope: "tenant", scope_id: f.tenantId, source: "tenant-block", added_by: ada });
  await entry({ e164: "+27820000002" });
  await entry({ e164: "+27820000003", scope: "campaign", scope_id: "cmp_spring", expires_at: soon });
  await entry({ e164: "+27820000004", source: "fennec" });
  await entry({ e164: "+27820000005", expires_at: new Date(Date.now() - 1000).toISOString() });
  await entry({ e164: "+27820000006", removed_at: new Date().toISOString(), removed_by: ada });
  const { entries, total } = await read();
  expect(total).toBe(5);
  const of = (n: number) => entries.find((e) => e.address === `+2782000000${n}`);
  expect(of(1)).toMatchObject({ channels: ["phone"], scope: { kind: "company", name: null }, reason: "colleague", recordedBy: "Ada", from: null, liftedAt: null });
  expect(of(2)).toMatchObject({ scope: { kind: "client", name: "Calls client" }, reason: "asked" });
  expect(of(3)).toMatchObject({ scope: { kind: "campaign", name: "Spring" }, expiresAt: soon });
  expect(of(4)).toMatchObject({ reason: "unknown", from: "fennec" });
  expect(of(5)).toBeUndefined();
  expect(of(6)!.liftedAt).not.toBeNull();
  expect(entries.at(-1)).toEqual(of(6));
});

it("a tenant is the company only where it is the one tenant here", async () => {
  await sql`INSERT INTO tenants (id, name) VALUES ('tnt_other', 'Other')`;
  await entry({ e164: "+27820000001", scope: "tenant", scope_id: f.tenantId });
  expect((await read()).entries[0]!.scope).toEqual({ kind: "workspace", name: "Calls" });
});

it("a no to sales calls said on a call is that client's, and no more than sales calls", async () => {
  await f.customerCall();
  const [{ id }] = await sql`SELECT id FROM interactions LIMIT 1`;
  await sql`INSERT INTO recording_profiles ${sql({ id: "rpf_test", driver: "twilio", label: "Test", declared_channels: 1, channel_identity: "none", captures_hold: "no",
    pausable: "no", stoppable: "no", capture_stop_mechanism: "stop", start_boundary: "answer" } as never)}`;
  await sql`INSERT INTO recordings ${sql({ id: "rec_test", interaction_id: id, profile_id: "rpf_test", mode: "auto", policy_version: "1", notice_requirement: "none", retention_class: "standard" } as never)}`;
  const said = { tenant_id: f.tenantId, client_id: "cli_calls", e164: "+27820000001", kind: "consent", source: "on-call", interaction_id: id, recording_id: "rec_test", offset_ms: 10, recorded_by: ada };
  await sql`INSERT INTO consent_records ${sql({ id: "cns_1", outcome: "refused", ...said } as never)}`;
  await sql`INSERT INTO consent_records ${sql({ id: "cns_2", outcome: "given", ...said } as never)}`;
  // The "yes" is on the same call as the "no", so the "no" stands.
  expect((await read()).entries).toMatchObject([{ channels: ["phone.sales"], address: "+27820000001", scope: { kind: "client", name: "Calls client" }, reason: "asked", recordedBy: "Ada" }]);
});
