import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAssertionClient } from "@codefox/shared/assertions/client.ts";
import { createAccessFeedClient, memoryFeedStore } from "@codefox/shared/contracts/feed-client.ts";
import { createMcpEventProducer } from "@codefox/shared/contracts/mcp-events-client.ts";
import { createPeopleProfilesRuntime } from "@codefox/shared/contracts/people-profile.ts";
import { askSuiteSubscription, createSuiteEventProducer } from "@codefox/shared/contracts/suite-events-client.ts";
import { createWorkspaceProfileRuntime } from "@codefox/shared/contracts/workspace-profile.ts";
import { MCP_DIRECTIVE_CURSOR_START, type McpCallEvent } from "@codefox/shared/contracts/mcp-events.ts";
import { REVOCATION_CURSOR_START } from "@codefox/shared/contracts/revocations.ts";
import { subscriberDeliverySecret } from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { buildSuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import * as m from "@codefox/shared/suite/to-admin-messages.ts";
import { askerOf } from "@codefox/shared/testing/suite-door.ts";
import { newId } from "@/common/ids";

/** Each app about itself, and never as another. */
const secrets = { fennec: "suite-door-fennec-0123456789abcdef-0123", library: "suite-door-library-0123456789abcdef-012", corsac: "suite-door-corsac-0123456789abcdef-0123" };
Object.assign(process.env, { FEED_SECRET_FENNEC: secrets.fennec, FEED_SECRET_LIBRARY: secrets.library, FEED_SECRET_CORSAC: secrets.corsac, LIBRARY_ORIGIN: "https://docs.codefox.ai" });

describe("Admin's suite door", () => {
  let sql: typeof import("@/db/client").sql;
  let ask: ReturnType<typeof askerOf>;
  let home: string;
  let createdHome = false;
  const person = newId("idn");
  const tag = randomBytes(4).toString("hex");
  const email = `${tag}@door.test`;
  const userId = `usr_${tag}`;
  const call = (over: Partial<McpCallEvent> = {}): McpCallEvent => ({ v: 1, app: "fennec", requestId: `req_${tag}`, keyRef: "key_1", identityRef: "usr_1", tool: "list_deals", status: "succeeded", errorCode: null, bytesIn: 1, bytesOut: 1, startedAt: "2026-12-01T00:00:00.000Z", finishedAt: "2026-12-01T00:00:01.000Z", ...over });
  const signed = buildSuiteEvent({ id: `sev_${tag}`.padEnd(18, "0"), type: "corsac.document.completed", orgId: null, subject: { documentId: "doc_1" }, data: { recipientCount: 2 } });

  beforeAll(async () => {
    ({ sql } = await import("@/db/client"));
    const { POST } = await import("@/app/api/suite/call/route");
    ask = askerOf(POST, "management", secrets);
    const [org] = await sql`select id from orgs where kind = 'home'`;
    home = org?.id ?? newId("org");
    if (!org) {
      createdHome = true;
      await sql`insert into orgs (id, name, kind) values (${home}, 'Door test', 'home')`;
    }
    await sql`insert into identities (id, email, org_id, name) values (${person}, ${email}, ${home}, 'Ada Quill')`;
    await sql`insert into app_grants (id, identity_id, app, role) values (${newId("grt")}, ${person}, 'fennec', 'member')`;
  });
  afterAll(async () => {
    await sql`delete from event_subscriptions where url like 'https://docs.codefox.ai/%'`;
    await sql`delete from suite_events where event_id = ${signed.id}`;
    await sql`delete from mcp_call_events where request_id = ${`req_${tag}`}`;
    await sql`delete from access_events where identity_id = ${person}`;
    await sql`delete from app_identities where identity_id = ${person}`;
    await sql`delete from app_grants where identity_id = ${person}`;
    await sql`delete from audit_log where entity_id = ${person}`;
    await sql`delete from identities where id = ${person}`;
    if (createdHome) await sql`delete from orgs where id = ${home}`;
    await sql.end();
  });

  it("answers an app about itself alone", async () => {
    expect(await ask("fennec", m.workspaceRead, {})).toMatchObject({ ok: true, data: { name: expect.any(String) } });
    expect(JSON.stringify(await ask("fennec", m.peopleRead, {}))).toContain(email);
    expect(JSON.stringify(await ask("corsac", m.peopleRead, {}))).not.toContain(email);
    expect(await ask("fennec", m.personLink, { identityId: person, externalUserId: userId })).toMatchObject({ ok: true, data: { identityId: person } });
    expect(await ask("fennec", m.personLink, { identityId: "idn_none", externalUserId: userId })).toMatchObject({ status: 404, error: "unknown_identity" });
    expect(await ask("fennec", m.personLink, { provider: "google", subject: `none-${tag}`, externalUserId: userId })).toMatchObject({ status: 404, error: "unknown_subject" });
    const page = await ask("fennec", m.accessChanges, { since: REVOCATION_CURSOR_START, limit: 1000 });
    expect(page).toMatchObject({ ok: true });
    expect(JSON.stringify(page)).toContain(userId);
    expect(JSON.stringify(await ask("corsac", m.accessChanges, { since: REVOCATION_CURSOR_START, limit: 1000 }))).not.toContain(userId);
    expect(await ask("fennec", m.toolSwitches, { since: MCP_DIRECTIVE_CURSOR_START })).toMatchObject({ ok: true, data: { v: 1, directives: expect.any(Array) } });
  });

  it("takes what an app tells it once, whole, and only in its own name", async () => {
    expect(await ask("corsac", m.eventsTell, { v: 1, events: [signed] })).toMatchObject({ ok: true, data: { inserted: 1 } });
    expect(await ask("corsac", m.eventsTell, { v: 1, events: [signed] })).toMatchObject({ ok: true, data: { inserted: 0, duplicates: 1 } });
    expect(await ask("fennec", m.eventsTell, { v: 1, events: [signed] })).toMatchObject({ status: 403, error: "wrong_app" });
    expect(await ask("fennec", m.toolCallsTell, { v: 1, events: [call()] })).toMatchObject({ ok: true, data: { inserted: 1 } });
    expect(await ask("corsac", m.toolCallsTell, { v: 1, events: [call()] })).toMatchObject({ status: 403, error: "wrong_app" });
    expect(await ask("fennec", m.toolCallsTell, { v: 1, events: [call({ finishedAt: "2026-11-01T00:00:00.000Z" })] })).toMatchObject({ status: 400, error: "time_order" });
  });

  it("delivers the events an app follows with a key made from the secret it asked with", async () => {
    const wants = { v: 1 as const, app: "library" as const, types: ["corsac.document.completed" as const] };
    expect(await ask("library", m.eventsFollow, wants)).toMatchObject({ ok: true, data: { types: wants.types } });
    const { decryptSecret } = await import("@/common/crypto");
    const [row] = await sql<{ secret: string }[]>`select secret_encrypted as secret from event_subscriptions where url = 'https://docs.codefox.ai/api/suite/events'`;
    expect(decryptSecret(row!.secret, "event_subscription")).toBe(subscriberDeliverySecret(secrets.library));
    expect(await ask("corsac", m.eventsFollow, wants)).toMatchObject({ status: 403, error: "wrong_app" });
  });

  it("mints tokens to read other apps only for an app that is given them", async () => {
    const wants = { v: 1, appUserId: "usr_none", asks: [{ app: "fennec", op: "find" }] };
    expect(await ask("library", m.readTokensMint, wants)).toMatchObject({ ok: true, data: { answers: [{ refused: "not_linked" }] } });
    expect(await ask("library", m.readTokensMint, { nothing: true })).toMatchObject({ status: 400, error: "invalid_body" });
    expect(await ask("corsac", m.readTokensMint, wants)).toMatchObject({ status: 403, error: "not_allowed" });
  });

  it("is where every app's own client asks, the older addresses never", async () => {
    const { POST } = await import("@/app/api/suite/call/route");
    const paths: string[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      paths.push(new URL(url).pathname);
      return POST(new Request(url, init));
    }) as typeof fetch;
    const origin = "https://admin.codefox.ai";
    const admin = { origin, secret: secrets.fennec };
    const feed = createAccessFeedClient({ baseUrl: origin, secret: secrets.fennec, app: "fennec", store: memoryFeedStore(), fetchImpl });
    expect(await feed.poll()).toMatchObject({ ok: true, caughtUp: true });
    const workspace = createWorkspaceProfileRuntime({ app: "fennec", config: () => admin, fetchImpl });
    expect(await workspace.current()).toMatchObject({ name: expect.any(String) });
    const people = createPeopleProfilesRuntime({ app: "fennec", config: () => admin, fetchImpl });
    expect(await people.person(email)).toMatchObject({ email, name: "Ada Quill" });
    const client = createAssertionClient({ issuer: origin, appId: "fennec", linkSecret: secrets.fennec, fetchImpl });
    expect(await client.reportLink({ identityId: person, externalUserId: userId })).toEqual({ ok: true });
    expect(await client.reportLink({ identityId: "idn_none", externalUserId: userId })).toMatchObject({ ok: false });

    const posted: string[] = [];
    const outbox = (event: unknown) => ({ readPending: async () => [{ id: "row_1", event }] as never, markPosted: async (ids: string[]) => void posted.push(...ids), recordFailure: async () => {} });
    expect(await createSuiteEventProducer({ adminOrigin: origin, secret: secrets.corsac, app: "corsac", store: outbox(signed), fetchImpl }).flush()).toMatchObject({ ok: true, posted: 1 });
    expect(await createMcpEventProducer({ adminOrigin: origin, secret: secrets.fennec, app: "fennec", store: outbox(call()), fetchImpl } as never).flush()).toMatchObject({ ok: true, posted: 1 });
    expect(posted).toEqual(["row_1", "row_1"]);
    expect(await askSuiteSubscription({ adminOrigin: origin, secret: secrets.library, app: "library", types: ["corsac.document.completed"], fetchImpl })).toMatchObject({ ok: true });
    expect(await askSuiteSubscription({ adminOrigin: origin, secret: secrets.corsac, app: "library", types: [], fetchImpl })).toEqual({ ok: false, why: "refused" });
    expect(new Set(paths)).toEqual(new Set(["/api/suite/call"]));

    // A wrong secret keeps what the app knew: nobody is let back in, and nobody is put out.
    expect(await createAccessFeedClient({ baseUrl: origin, secret: secrets.corsac, app: "fennec", store: memoryFeedStore(), fetchImpl }).poll()).toMatchObject({ ok: false, error: expect.stringContaining("401") });
  });

  it("answers nobody without a secret of their own", async () => {
    expect(await ask("fennec", m.peopleRead, {}, secrets.corsac)).toMatchObject({ status: 401, error: "bad_signature" });
    expect(await ask("cape", m.peopleRead, {}, secrets.corsac)).toMatchObject({ status: 404, error: "not_configured" });
    expect(await ask("management", m.peopleRead, {}, secrets.corsac)).toMatchObject({ status: 404, error: "not_configured" });
  });
});
