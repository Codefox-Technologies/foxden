import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { hashToken } from "@/common/crypto";
import { newId } from "@/common/ids";

/** The public API's door, against a real database: whose key opens it, and that a repeat of a request is done once. */
let sql: typeof import("@/db/client").sql;
let POST: typeof import("@/app/api/v1/[app]/[operation]/route").POST;
const org = newId("org");
const keys: Record<string, string> = {};
let uploads = 0;

const call = (who: string, body: string, headers: Record<string, string> = {}, [app, operation] = ["foxden", "upload_file"]) =>
  POST(new Request(`https://admin.test/api/v1/${app}/${operation}`, { method: "POST", body, headers: { authorization: `Bearer ${keys[who] ?? who}`, ...headers } }), { params: Promise.resolve({ app: app!, operation: operation! }) });
const file = (text: string) => JSON.stringify({ file_name: "note.txt", content_text: text });
const stored = async () => Number((await sql`select count(*) as n from suite_files where org_id = ${org}`)[0]!.n);

beforeAll(async () => {
  ({ sql } = await import("@/db/client"));
  ({ POST } = await import("@/app/api/v1/[app]/[operation]/route"));
  await sql`insert into orgs (id, name, kind) values (${org}, 'Public API test', 'client')`;
  for (const [who, kind] of [["ada", "person"], ["bot", "agent"]] as const) {
    const identityId = newId("idn");
    keys[who] = `cfs_${randomBytes(24).toString("base64url")}`;
    await sql`insert into identities (id, email, org_id, kind) values (${identityId}, ${`${who}-${randomBytes(4).toString("hex")}@api.test`}, ${org}, ${kind})`;
    await sql`insert into mcp_api_keys (id, identity_id, token_hash, label, prefix, resource) values (${newId("mck")}, ${identityId}, ${hashToken(keys[who]!, "mcp")}, 'test', 'cfs_test', 'suite')`;
  }
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await sql`delete from api_idempotency`;
  await sql`delete from suite_files where org_id = ${org}`;
  await sql`delete from audit_log where action = 'mcp_key.created'`;
  await sql`delete from identities where org_id = ${org}`;
  await sql`delete from orgs where id = ${org}`;
  await sql.end();
});

it("opens for an agent's key only: not for no key, a made-up one, or a person's", async () => {
  for (const [who, status, code] of [["cfs_nobody", 401, "unauthorized"], ["ada", 403, "agent_key_required"]] as const) {
    const res = await call(who, file("x"));
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ code });
  }
  expect(await stored()).toBe(uploads);
  const res = await call("bot", file("x"));
  expect(res.status, await res.clone().text()).toBe(200);
  expect(res.headers.get("ratelimit-remaining")).toBeTruthy();
  expect(await stored()).toBe(++uploads);
});

it("does a repeated request once, and refuses its key for another request", async () => {
  const once = { "idempotency-key": "k1" };
  const [first, again] = [await call("bot", file("one"), once), await call("bot", file("one"), once)];
  expect([first.status, again.status]).toEqual([200, 200]);
  expect(await again.json()).toEqual(await first.json());
  expect(await stored()).toBe(++uploads);
  expect((await call("bot", file("two"), once)).status).toBe(422);
  expect(await stored()).toBe(uploads);
});

it("holds an agent's key to what an Owner set on it, and lets only an agent's key be marked", async () => {
  const { db } = await import("@/db/client");
  const { authenticateSuiteKey, createAgentSuiteKey, suiteCallerByKeyId } = await import("@/modules/mcp-keys/service");
  const { suiteGatewayDeps } = await import("@/suite-mcp/deps");
  const { ToolCache } = await import("@/suite-mcp/gateway");
  const id = async (who: string) => (await authenticateSuiteKey(db, keys[who]!))!.identityId;
  const [bot, ada] = [await id("bot"), await id("ada")];
  await sql`insert into app_grants (id, identity_id, app, role) values (${newId("grt")}, ${bot}, 'corsac', 'member')`;
  const make = (limits: { onlyApps: AppId[] | null; readOnly: boolean; sendsAlone: boolean }, identityId = bot) => createAgentSuiteKey(db, { identityId, label: "limited", actorIdentityId: ada, limits });

  const read = await make({ onlyApps: ["corsac"], readOnly: true, sendsAlone: false });
  keys.read = read.token;
  expect((await call("read", file("x"))).status).toBe(403);
  expect(await (await call("read", "{}", {}, ["fennec", "list_deals"])).json()).toMatchObject({ code: "app_not_on_key" });
  // The stored answer of the agent's other key is not handed to this one.
  expect((await call("read", file("one"), { "idempotency-key": "k1" })).status).toBe(403);
  expect(await stored()).toBe(uploads);
  // A schedule and a kept call come back by the key's id, with the same limits.
  const again = await suiteCallerByKeyId(db, read.row.id, bot);
  expect(again).toMatchObject({ ok: true, caller: { onlyApps: ["corsac"], readOnly: true, sendsAlone: false } });

  const waits = async (key: string) => suiteGatewayDeps((await authenticateSuiteKey(db, keys[key]!))!, { cache: new ToolCache(), assistant: true }).waiting!.on();
  keys.marked = (await make({ onlyApps: null, readOnly: false, sendsAlone: true })).token;
  expect([await waits("read"), await waits("bot"), await waits("marked")]).toEqual([true, true, false]);
  await expect(make({ onlyApps: null, readOnly: false, sendsAlone: true }, ada)).rejects.toMatchObject({ reason: "not_an_agent" });
  await sql`update mcp_api_keys set sends_alone = true where identity_id = ${ada}`;
  expect(await waits("ada")).toBe(true);
  await expect(make({ onlyApps: ["nobody" as AppId], readOnly: false, sendsAlone: false })).rejects.toMatchObject({ reason: "unknown_app" });
  await expect(make({ onlyApps: [], readOnly: false, sendsAlone: false })).rejects.toMatchObject({ reason: "unknown_app" });
  expect(await sql`select after->>'sendsAlone' as marked from audit_log where action = 'mcp_key.created' and entity_id = ${read.row.id}`).toEqual([{ marked: "false" }]);
});

it("says what is wrong with a request that names nothing or is not an object", async () => {
  expect((await call("bot", "{}", {}, ["foxden", "shell"])).status).toBe(404);
  expect((await call("bot", "[1]")).status).toBe(400);
  expect((await call("bot", "{")).status).toBe(400);
  // An app this agent holds no level in.
  const res = await call("bot", "", {}, ["corsac", "list_documents"]);
  expect(res.status).toBe(403);
});
