import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";
import type { GatewayDeps } from "@/suite-mcp/types";

/** Who may decide, and that a yes makes the call once. */
describe("calls that wait for a person", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let waiting: typeof import("@/modules/suite-waiting/service");
  let release: typeof import("@/modules/suite-waiting/release").release;
  const org = newId("org");
  const people: Record<string, { identityId: string; keyId: string }> = {};
  const as = (who: string, owner = false) => ({ identityId: people[who]!.identityId, owner });
  const call = (n: number, more: object = {}) => ({ tool: "corsac_send_document", does: "send a document to its signers", arguments: { document_id: `doc_${n}`, ...more } });

  const sent: Array<Record<string, unknown>> = [];
  let isError = false;
  const corsac: Partial<GatewayDeps> = {
    reach: async () => ({ upstreams: [{ app: "corsac", prefix: "corsac", url: "https://corsac/api/suite/tools" }], skipped: [], admin: null }),
    mint: async () => ({ ok: true, token: "t" }),
    fetchImpl: (async (_url: string, init: { body: string }) => {
      const { params } = JSON.parse(init.body) as { params: { name: string; arguments: Record<string, unknown> } };
      if (params.name !== "send_document") return Response.json({ result: { isError: true, content: [{ type: "text", text: "Not found." }] } });
      // As the product does: nothing runs until the document is named twice.
      if (params.arguments.confirm === undefined) return Response.json({ result: { isError: true, content: [{ type: "text", text: `Confirmation required: call again with confirm set to "${String(params.arguments.document_id)}".` }] } });
      sent.push(params.arguments);
      return Response.json({ result: { ...(isError ? { isError } : {}), content: [{ type: "text", text: isError ? "It has no signers." : "Sent to 2 people." }] } });
    }) as unknown as typeof fetch,
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    waiting = await import("@/modules/suite-waiting/service");
    ({ release } = await import("@/modules/suite-waiting/release"));
    await sql`insert into orgs (id, name, kind) values (${org}, 'Waiting calls test', 'client')`;
    for (const [who, kind] of [["ada", "person"], ["ben", "person"], ["bot", "agent"]] as const) {
      const [identityId, keyId] = [newId("idn"), newId("mck")];
      people[who] = { identityId, keyId };
      await sql`insert into identities (id, email, org_id, kind) values (${identityId}, ${`${who}-${randomBytes(4).toString("hex")}@waiting.test`}, ${org}, ${kind})`;
      await sql`insert into mcp_api_keys (id, identity_id, token_hash, label, prefix, resource) values (${keyId}, ${identityId}, ${randomBytes(16).toString("hex")}, 'test', 'cfs_test', 'suite')`;
    }
  });
  beforeEach(async () => {
    sent.length = 0;
    isError = false;
    await sql`delete from suite_waiting_calls`;
  });
  afterAll(async () => {
    await sql`delete from audit_log where entity_type = 'suite_waiting_call'`;
    await sql`delete from inbox_notices where topic = 'waiting'`;
    await sql`delete from identities where org_id = ${org}`;
    await sql`delete from orgs where id = ${org}`;
    await sql.end();
  });

  it("keeps one call once, tells its person once, and a yes makes it once", async () => {
    const first = await waiting.keepCall(db, people.ada!, call(1, { idempotency_key: "a" }));
    expect(await waiting.keepCall(db, people.ada!, call(1, { idempotency_key: "b" }))).toEqual({ id: first!.id, again: true });
    await waiting.keepCall(db, people.ada!, call(2));
    expect(await sql`select title from inbox_notices where topic = 'waiting' and user_id = ${people.ada!.identityId}`).toHaveLength(1);

    const both = await Promise.all([release(db, first!.id, as("ada"), "[]", corsac), release(db, first!.id, as("ada"), "[]", corsac)]);
    expect(both.filter(Boolean)).toEqual([{ ok: true, answer: "Sent to 2 people." }]);
    expect(sent).toEqual([{ document_id: "doc_1", idempotency_key: "a", confirm: "doc_1" }]);
    expect(await waiting.listKept(db, people.ada!.identityId)).toMatchObject([{ status: "waiting" }, { status: "done", answer: "Sent to 2 people." }]);
    // Asked again after it went, it is a new question.
    expect((await waiting.keepCall(db, people.ada!, call(1)))!.again).toBe(false);
  });

  it("is decided by its own person, and an Owner decides only for agents", async () => {
    const adas = (await waiting.keepCall(db, people.ada!, call(1)))!.id;
    const bots = (await waiting.keepCall(db, people.bot!, call(2)))!.id;
    expect(await release(db, adas, as("ben", true), "[]", corsac)).toBeNull();
    expect(await waiting.decide(db, adas, as("ben", true), false)).toBeNull();
    expect(await release(db, bots, as("ben"), "[]", corsac)).toBeNull();
    expect(sent).toEqual([]);
    expect((await waiting.waitingFor(db, as("ben", true))).waiting.map((r) => r.id)).toEqual([bots]);
    expect((await waiting.waitingFor(db, as("ben"))).waiting).toEqual([]);
    expect(await release(db, bots, as("ben", true), "[]", corsac)).toMatchObject({ ok: true });

    expect(await waiting.decide(db, adas, as("ada"), false)).toMatchObject({ status: "declined" });
    expect(await release(db, adas, as("ada"), "[]", corsac)).toBeNull();
    expect((await waiting.listKept(db, people.ada!.identityId))[0]).toMatchObject({ status: "declined", answer: null });
  });

  it("sends nothing once the connection is gone or the week is over, and says when the app refused", async () => {
    isError = true;
    const refused = (await waiting.keepCall(db, people.ada!, call(1)))!.id;
    expect(await release(db, refused, as("ada"), "[]", corsac)).toEqual({ ok: false, answer: "It has no signers." });
    sent.length = 0;

    const old = (await waiting.keepCall(db, people.ada!, call(2), new Date(Date.now() - 8 * 86_400_000)))!.id;
    expect(await release(db, old, as("ada"), "[]", corsac)).toBeNull();
    expect(await waiting.purgeWaitingCalls(db)).toBe(1);

    const cut = (await waiting.keepCall(db, people.ada!, call(3)))!.id;
    await sql`update mcp_api_keys set revoked_at = now() where id = ${people.ada!.keyId}`;
    expect(await release(db, cut, as("ada"), "[]", corsac)).toMatchObject({ ok: false, answer: expect.stringContaining("disconnected") });
    expect(sent).toEqual([]);
  });

  it("shows what an id stands for, as its app says now, and only links into that app", async () => {
    const { aboutWaiting, describe: says, seenOf } = await import("@/modules/suite-waiting/about");
    await sql`update mcp_api_keys set revoked_at = null where id = ${people.ada!.keyId}`;
    const id = (await waiting.keepCall(db, people.ada!, call(1)))!.id;
    const { waiting: rows } = await waiting.waitingFor(db, as("ada"));
    const doc = { id: "doc_1", title: "Supply agreement", recipients: [{ name: "Hattie", email: "h@x.example" }] };
    const read = { ...corsac, fetchImpl: (async () => Response.json({ result: { content: [{ type: "text", text: JSON.stringify(doc) }] } })) as unknown as typeof fetch };
    expect((await aboutWaiting(db, rows, read)).get(id)).toEqual({ document_id: { title: "Supply agreement", url: null, to: ["Hattie <h@x.example>"] } });
    // What was read is what may go: a document whose signers changed since is not sent, and still waits.
    const seen = seenOf((await aboutWaiting(db, rows, read)).get(id));
    doc.recipients = [{ name: "Somebody else", email: "else@y.example" }];
    expect(await release(db, id, as("ada"), seen, read)).toBe("changed");
    expect((await waiting.waitingFor(db, as("ada"))).waiting).toHaveLength(1);
    expect(says({ rooms: [{ id: "a", name: "No" }, { id: "b", name: "Yes", url: "https://sign.example.evil/b" }] }, "b", "https://sign.example")).toEqual({ title: "Yes", url: null, to: [] });
    expect((await aboutWaiting(db, rows, { ...corsac, fetchImpl: async () => { throw new Error("down"); } })).size).toBe(0);
  });

  it("looks up every call it is handed, so one far down the list can still be approved", async () => {
    const { aboutWaiting, seenOf } = await import("@/modules/suite-waiting/about");
    const asked: string[] = [];
    for (let n = 0; n < 40; n++) asked.push((await waiting.keepCall(db, people.ada!, call(n)))!.id);
    const read = {
      ...corsac,
      fetchImpl: (async (_url: string, init: { body: string }) => {
        const { params } = JSON.parse(init.body) as { params: { name: string; arguments: Record<string, string> } };
        if (params.name === "send_document") return Response.json({ result: { content: [{ type: "text", text: "Sent to 2 people." }] } });
        const id = Object.values(params.arguments)[0];
        return Response.json({ result: { content: [{ type: "text", text: JSON.stringify({ id, title: `Agreement ${id}` }) }] } });
      }) as unknown as typeof fetch,
    };
    const about = await aboutWaiting(db, (await waiting.waitingFor(db, as("ada"))).waiting, read);
    expect(about.size).toBe(40);
    expect(await release(db, asked[39]!, as("ada"), seenOf(about.get(asked[39]!)), read)).toMatchObject({ ok: true });
  });

  it("waits unless an Owner turned it off", async () => {
    const { outsideWaits, setOutsideWaits } = await import("@/modules/orgs/service");
    expect(await outsideWaits(db, org)).toBe(true);
    await setOutsideWaits(db, { orgId: org, value: false, actorIdentityId: null });
    expect([await outsideWaits(db, org), await outsideWaits(db, "org_none")]).toEqual([false, true]);
  });
});
