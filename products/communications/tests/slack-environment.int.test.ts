import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { connectSlack, disconnectSlack, getSlackConnection } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";
import { importSlackEnvironment, slackEnvironment } from "@/lib/slack/environment";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { FAKE_APP_TOKEN, FAKE_SIGNING_SECRET, FAKE_TOKEN, startFakeSlack, type FakeSlack } from "./fakes/slack";

/**
 * Slice 7's product half: the install's environment connecting Slack at boot.
 *
 * One rule decides all of it — the environment is applied once, identified by a fingerprint of its own values — so
 * the tests are about what must *not* happen on the second start: an administrator's later change being overridden,
 * a disconnect being undone, another workspace being swapped out from under its threads.
 */

let db: Database;
let close: () => Promise<void>;
let fake: FakeSlack;
let admin: StaffUser;

const ENV = { SLACK_BOT_TOKEN: FAKE_TOKEN, SLACK_SIGNING_SECRET: FAKE_SIGNING_SECRET };

beforeAll(async () => {
  process.env.APP_SECRET = "a-communications-test-secret-long-enough";
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  process.env.BASE_URL = "https://chat.example.test";
  process.env.ORG_NAME = "Example team";
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
  fake = await startFakeSlack();
});
afterAll(async () => {
  await fake.close();
  await close();
});
beforeEach(async () => {
  await resetTestDatabase();
  fake.reset();
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Ana Ruiz", role: "admin" });
});
afterEach(() => {
  for (const key of ["SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET", "SLACK_APP_TOKEN"]) delete process.env[key];
});

const backend = () => directBackend(fake.fetch);
const importEnv = (env: Record<string, string | undefined> = ENV) => importSlackEnvironment(db, backend(), env);
const sourceRow = async () =>
  (await db.execute(sql`select source, state, env_fingerprint is not null as fingerprinted from slack_connections order by connected_at desc limit 1`))[0] as
    { source: string; state: string; fingerprinted: boolean } | undefined;
const audits = async () => (await db.execute(sql`select action, details from audit_events order by created_at, id`)) as unknown as { action: string; details: Record<string, unknown> }[];

describe("Slack from the install's environment", () => {
  it("does nothing at all without both values: a token that cannot be written to is worse than no connection", async () => {
    expect(slackEnvironment({})).toBeNull();
    expect(slackEnvironment({ SLACK_BOT_TOKEN: FAKE_TOKEN })).toBeNull();
    // The app-level token is independently optional: it is never what makes an environment complete.
    expect(slackEnvironment({ SLACK_APP_TOKEN: FAKE_APP_TOKEN })).toBeNull();
    expect(slackEnvironment({ SLACK_BOT_TOKEN: FAKE_TOKEN, SLACK_SIGNING_SECRET: FAKE_SIGNING_SECRET })).toEqual({ botToken: FAKE_TOKEN, signingSecret: FAKE_SIGNING_SECRET });
    expect(await importEnv({})).toBe("none");
    expect(await importEnv({ SLACK_BOT_TOKEN: FAKE_TOKEN })).toBe("none");
    expect(await getSlackConnection(db, admin)).toMatchObject({ state: "not_connected" });
    expect(fake.calls).toEqual([]);
  });

  it("never overrides what an administrator did in Settings, however many times the box restarts", async () => {
    await importEnv();
    // Settings replaces the credentials: the environment still names the old ones, and must not win them back.
    const pasted = "xoxb-fake-0000000000-pasted-in-settings";
    fake.tokens.add(pasted);
    const view = await getSlackConnection(db, admin);
    await connectSlack(db, backend(), admin, { expectedRevision: view.revision, botToken: pasted, signingSecret: FAKE_SIGNING_SECRET });
    expect(await sourceRow()).toMatchObject({ source: "settings" });

    expect(await importEnv()).toBe("unchanged");
    expect(await importEnv()).toBe("unchanged");

    // Still Settings' connection, with Settings' own revision history.
    expect(await sourceRow()).toMatchObject({ source: "settings", state: "active" });
    expect((await audits()).map((a) => a.action)).toEqual(["slack_connected", "slack_credentials_replaced"]);
  });

  it("does not undo a disconnect: an operator who turned Slack off stays off across restarts", async () => {
    await importEnv();
    const view = await getSlackConnection(db, admin);
    await disconnectSlack(db, admin, view.revision, "settings");
    expect(await getSlackConnection(db, admin)).toMatchObject({ state: "not_connected" });

    expect(await importEnv()).toBe("unchanged");
    expect(await importEnv()).toBe("unchanged");

    expect(await getSlackConnection(db, admin)).toMatchObject({ state: "not_connected" });
    // The fingerprint survives on the disconnected row, which is what makes the disconnect stick.
    expect(await db.execute(sql`select state, env_fingerprint is not null as fingerprinted, bot_token_box from slack_connections`))
      .toEqual([{ state: "disconnected", fingerprinted: true, bot_token_box: null }]);
  });

  it("leaves another workspace's connection alone, and says so where an operator will see it", async () => {
    const view = await getSlackConnection(db, admin);
    await connectSlack(db, backend(), admin, { expectedRevision: view.revision, botToken: FAKE_TOKEN, signingSecret: FAKE_SIGNING_SECRET });
    // The environment's token belongs to a different workspace than the connected one.
    fake.team = { id: "T0OTHERTEAM", name: "Another Workspace" };
    const other = "xoxb-fake-0000000000-other-workspace";
    fake.tokens.add(other);

    expect(await importEnv({ ...ENV, SLACK_BOT_TOKEN: other })).toBe("other_workspace");

    // Nothing moved: the threads of the connected workspace are not deleted by a restart.
    expect((await getSlackConnection(db, admin)).workspace).toEqual({ id: "T0FAKETEAM", name: "Fake Workspace" });
    const audited = await audits();
    expect(audited.map((a) => a.action)).toContain("slack_environment_ignored");
    expect(audited.at(-1)!.details).toMatchObject({ reason: "other_workspace", connected: "T0FAKETEAM" });
    // And it is reported once, not at every start.
    expect(await importEnv({ ...ENV, SLACK_BOT_TOKEN: other })).toBe("unchanged");
  });
});
