import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AssertionClaims } from "@codefox/shared/assertions/types.ts";
import { noPeopleYet, seedAutomaticDefaults } from "@/lib/ai/automatic";
import { policyRow } from "@/lib/ai/policy";
import { provisionCodefoxUser, provisionUser } from "@/lib/auth/service";
import { createDatabase, type Database } from "@/lib/db/client";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * The automatic defaults (product owner, lib/ai/automatic.ts): a new installation connected to Codefox
 * Admin starts its inboxes in drafts for human review, never Auto, and an installation from before reads as it did.
 */
let db: Database;
let close: () => Promise<void>;
const GENERAL = "00000000-0000-4000-8000-000000000001";
const CONNECTED = { CODEFOX_AUTH_ORIGIN: "https://admin.globex.test", CODEFOX_AUTH_FEED_SECRET: "culpeo-feed-secret-0123456789abcdef" };
const person = (email: string) => provisionUser(db, { email, name: "Ada", password: "a-long-test-password", role: "admin" });
const stored = async () => (await db.execute(sql`select inbox_id, mode, revision from ai_policies order by inbox_id`)).map((row) => ({ ...row }));
const audited = async () => (await db.execute(sql`select inbox_id, actor_user_id, details from audit_events where action = 'assistance_mode_changed'`)).map((row) => ({ ...row }));

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
beforeEach(async () => { await resetTestDatabase(); });
afterEach(() => { delete process.env.CODEFOX_AUTH_ORIGIN; delete process.env.CODEFOX_AUTH_FEED_SECRET; });
afterAll(async () => close?.());

const claims = (email: string): AssertionClaims => ({
  iss: CONNECTED.CODEFOX_AUTH_ORIGIN, aud: "communications", sub: `idn_${email}`, exp: 0, iat: 0, jti: `jti_${email}`,
  email, name: "Signed In", orgId: "org_globex", app_user_id: null, app_role: "admin", grants: [{ app: "communications", role: "admin" }],
});

describe("the automatic defaults", () => {
  it("a new installation connected to Admin starts every inbox it has in drafts, audited as first setup, and never in Auto", async () => {
    const second = randomUUID(), retired = randomUUID();
    await db.execute(sql`insert into inboxes (id, name, slug) values (${second}::uuid, 'Sales', 'sales')`);
    await db.execute(sql`insert into inboxes (id, name, slug, retired_at) values (${retired}::uuid, 'Old', 'old', now())`);
    // As `npm run provision-user` and the first sign-in with Codefox do: asked before the first person is made.
    expect(await noPeopleYet(db)).toBe(true);
    await person("ada@globex.test");
    expect((await seedAutomaticDefaults(db, CONNECTED)).sort()).toEqual([GENERAL, second].sort());

    expect((await policyRow(db, GENERAL)).mode).toBe("draft");
    expect((await policyRow(db, second)).mode).toBe("draft");
    expect((await policyRow(db, retired)).mode).toBe("off");
    expect((await stored()).map((row) => row.mode)).toEqual(["draft", "draft"]);
    expect(await audited()).toEqual(expect.arrayContaining([
      { inbox_id: GENERAL, actor_user_id: null, details: { from: "off", to: "draft", firstSetup: true } },
      { inbox_id: second, actor_user_id: null, details: { from: "off", to: "draft", firstSetup: true } },
    ]));
    // Running it again writes nothing, and a manager's later choice is never written over.
    await db.execute(sql`update ai_policies set mode = 'off' where inbox_id = ${GENERAL}`);
    expect(await seedAutomaticDefaults(db, CONNECTED)).toEqual([]);
    expect((await policyRow(db, GENERAL)).mode).toBe("off");
  });

  it("the first sign-in with Codefox is first setup; the second person's sign-in is not", async () => {
    Object.assign(process.env, CONNECTED);
    await provisionCodefoxUser(db, claims("ada@globex.test"));
    expect(await stored()).toEqual([{ inbox_id: GENERAL, mode: "draft", revision: 1 }]);
    // A manager switches it off; the next person to arrive does not switch it back on.
    await db.execute(sql`update ai_policies set mode = 'off', revision = 2 where inbox_id = ${GENERAL}`);
    const later = randomUUID();
    await db.execute(sql`insert into inboxes (id, name, slug) values (${later}::uuid, 'Later', 'later')`);
    await provisionCodefoxUser(db, claims("grace@globex.test"));
    expect(await stored()).toEqual([{ inbox_id: GENERAL, mode: "off", revision: 2 }]);
    // An inbox added after first setup starts off, as it always has.
    expect((await policyRow(db, later)).mode).toBe("off");
  });

  it("a new installation standing alone writes nothing: AI is off, as its settings say", async () => {
    expect(await noPeopleYet(db)).toBe(true);
    await person("ada@globex.test");
    expect(await seedAutomaticDefaults(db, {})).toEqual([]);
    expect(await seedAutomaticDefaults(db, { CODEFOX_AUTH_ORIGIN: CONNECTED.CODEFOX_AUTH_ORIGIN })).toEqual([]);
    expect([(await policyRow(db, GENERAL)).mode, await stored(), await audited()]).toEqual(["off", [], []]);
  });

  it("an installation from before reads as it always did: it has people, so first setup never runs, and no row is still off", async () => {
    await person("ada@globex.test");
    const before = { mode: (await policyRow(db, GENERAL)).mode, revision: (await policyRow(db, GENERAL)).revision, stored: await stored() };
    expect(before).toEqual({ mode: "off", revision: 0, stored: [] });
    // The gate both callers ask before making a person: closed once anybody has an account, an agent aside.
    expect(await noPeopleYet(db)).toBe(false);
    await db.execute(sql`insert into users (id, email, name, role, status, kind) values (${randomUUID()}::uuid, 'bot@agents.invalid', 'Bot', 'member', 'active', 'agent')`);
    expect(await noPeopleYet(db)).toBe(false);
    // A second person arriving, on a connected server, changes nothing for the inbox.
    await person("grace@globex.test");
    expect({ mode: (await policyRow(db, GENERAL)).mode, revision: (await policyRow(db, GENERAL)).revision, stored: await stored() }).toEqual(before);
  });
});
