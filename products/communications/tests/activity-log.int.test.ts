import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { activityPageSchema, activityRequest } from "@codefox/shared/contracts/activity.ts";
import { login, provisionUser } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { forgetAiBlock } from "@/lib/ai/client";
import { ASSISTANCE_CORPUS_VERSION, recordEvaluation } from "@/lib/ai/evaluations";
import { setAiPolicy } from "@/lib/ai/policy";
import { importKnowledge, publishKnowledge, withdrawKnowledge } from "@/lib/knowledge/service";
import { GET as exportRoute } from "@/app/api/export/route";
import { GET as activityRoute } from "@/app/api/admin/activity/route";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

// Dorian's report, fix 4: knowledge publish and withdraw, AI mode changes and data export were missing from
// Admin's Activity log, which reads audit_events through /api/admin/activity.
const BASE_URL = "https://communications.example.test";
const SECRET = "f".repeat(40);
const inboxId = "00000000-0000-4000-8000-000000000001";

describe("what Admin's Activity log sees", () => {
  let db: Database;
  let close: () => Promise<void>;
  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = BASE_URL;
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => {
    await resetTestDatabase();
    process.env.CODEFOX_AUTH_ORIGIN = "https://admin.fixture.test";
    process.env.CODEFOX_AUTH_FEED_SECRET = SECRET;
    forgetAiBlock();
    // Admin's status: Culpeo's reply tier has a model, so Draft and Auto may be chosen.
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ v: 1, limit: { allowed: true }, limits: {}, transcription: [], tiers: [{ tier: "fast", model: "claude-haiku-4-5", configured: true }] })));
  });
  afterEach(() => { vi.unstubAllGlobals(); forgetAiBlock(); });
  afterAll(async () => close?.());

  const admin = () => provisionUser(db, { email: "admin@example.test", name: "Admin", password: "a-long-test-password", role: "admin" });
  const rows = async (action: string) =>
    (await db.execute(sql`select inbox_id, conversation_id, actor_user_id, details from audit_events where action = ${action} order by created_at, id`)) as unknown as
      { inbox_id: string | null; conversation_id: string | null; actor_user_id: string | null; details: Record<string, unknown> }[];

  it("records each knowledge publish, internal and external, and each withdraw, once, on the inbox", async () => {
    const actor = await admin();
    const publish = async (audience: "external" | "internal") => {
      const source = await importKnowledge(db, actor, { inboxId, title: `Hours ${audience}`, audience, filename: "hours.txt", mediaType: "text/plain", bytes: Buffer.from("Weekdays.") });
      return publishKnowledge(db, actor, { versionId: source.versions[0].id, expectedRevision: source.revision, effectiveFrom: new Date(Date.now() - 1000).toISOString(), effectiveUntil: null, supersedesVersionId: null });
    };
    const external = await publish("external");
    await publish("internal");
    expect((await rows("knowledge_published")).map((row) => ({ ...row, details: row.details.audience }))).toEqual([
      { inbox_id: inboxId, conversation_id: null, actor_user_id: actor.id, details: "external" },
      { inbox_id: inboxId, conversation_id: null, actor_user_id: actor.id, details: "internal" },
    ]);
    const versionId = external.versions[0].id;
    const withdrawn = await withdrawKnowledge(db, actor, { versionId, expectedRevision: external.revision });
    // Withdrawing what is already withdrawn changes nothing, and records nothing.
    await withdrawKnowledge(db, actor, { versionId, expectedRevision: withdrawn.revision });
    expect(await rows("knowledge_withdrawn")).toEqual([{ inbox_id: inboxId, conversation_id: null, actor_user_id: actor.id, details: { sourceId: external.id, versionId } }]);
  });

  it("records every AI mode change with the old and new mode, and keeps ai_policy_auto_enabled", async () => {
    const actor = await admin();
    await setAiPolicy(db, actor, { inboxId, mode: "draft", expectedRevision: 0 });
    // A save that keeps the mode is not a mode change.
    await setAiPolicy(db, actor, { inboxId, mode: "draft", expectedRevision: 1, agentName: "Desk" });
    await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    await setAiPolicy(db, actor, { inboxId, mode: "auto", expectedRevision: 2, acknowledged: true });
    await setAiPolicy(db, actor, { inboxId, mode: "off", expectedRevision: 3 });
    expect((await rows("assistance_mode_changed")).map((row) => ({ ...row }))).toEqual([
      { inbox_id: inboxId, conversation_id: null, actor_user_id: actor.id, details: { from: "off", to: "draft" } },
      { inbox_id: inboxId, conversation_id: null, actor_user_id: actor.id, details: { from: "draft", to: "auto" } },
      { inbox_id: inboxId, conversation_id: null, actor_user_id: actor.id, details: { from: "auto", to: "off" } },
    ]);
    expect(await rows("ai_policy_auto_enabled")).toHaveLength(1);
  });

  it("records one row per data export, by the staff member who asked, and Admin reads all of it without details", async () => {
    const actor = await admin();
    const session = await login(db, { email: actor.email, password: "a-long-test-password" });
    const exported = await exportRoute(new Request(new URL("/api/export", BASE_URL), { headers: { cookie: `communications_session=${session.token}`, "X-Communications-User": actor.id } }));
    expect(exported.status).toBe(200);
    expect(await rows("data_exported")).toEqual([{ inbox_id: null, conversation_id: null, actor_user_id: actor.id, details: {} }]);

    const source = await importKnowledge(db, actor, { inboxId, title: "Hours", audience: "external", filename: "hours.txt", mediaType: "text/plain", bytes: Buffer.from("Weekdays.") });
    const published = await publishKnowledge(db, actor, { versionId: source.versions[0].id, expectedRevision: source.revision, effectiveFrom: new Date(Date.now() - 1000).toISOString(), effectiveUntil: null, supersedesVersionId: null });
    await withdrawKnowledge(db, actor, { versionId: source.versions[0].id, expectedRevision: published.revision });
    await setAiPolicy(db, actor, { inboxId, mode: "draft", expectedRevision: 0 });

    const { url, headers } = activityRequest(BASE_URL, SECRET, null);
    const response = await activityRoute(new Request(url, { headers }));
    expect(response.status).toBe(200);
    const page = activityPageSchema.parse(await response.json());
    const person = { kind: "person", ref: actor.id };
    const inbox = { type: "inbox", id: inboxId };
    expect(page.entries.map(({ action, actor: who, subject }) => ({ action, actor: who, subject }))).toEqual(expect.arrayContaining([
      { action: "data_exported", actor: person, subject: { type: null, id: null } },
      { action: "knowledge_published", actor: person, subject: inbox },
      { action: "knowledge_withdrawn", actor: person, subject: inbox },
      { action: "assistance_mode_changed", actor: person, subject: inbox },
    ]));
    // The schema is strict, so a details field would have failed the parse above; say it plainly too.
    expect(JSON.stringify(page)).not.toContain("audience");
  });
});
