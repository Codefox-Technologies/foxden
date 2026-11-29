import { sql } from "drizzle-orm";
import type { ToolRegistrar } from "@/lib/mcp/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { inboxGrants } from "@/lib/db/schema";
import { registerSlackTools } from "@/lib/mcp/slack-tools";
import { connectSlack, getSlackConnection } from "@/lib/slack/connection";
import { directBackend } from "@/lib/slack/direct";
import { getSlackInboxSettings, setSlackInboxSettings } from "@/lib/slack/settings";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";
import { FAKE_SIGNING_SECRET, FAKE_TOKEN, startFakeSlack, type FakeSlack } from "./fakes/slack";

/**
 * The Slack connector over MCP.
 *
 * The transport, the read key and the per-connector gating are `tests/mcp.int.test.ts`'s; this file is about the
 * module itself — which tools exist, whether their annotations tell a client the truth, and that every write is
 * the Settings service underneath, so the administrator check and the revision check cannot drift from it.
 */

const INBOX = "00000000-0000-4000-8000-000000000001";
const CHANNEL_LINK = "https://fake.slack.com/archives/C0WEBSITE";

let db: Database;
let close: () => Promise<void>;
let fake: FakeSlack;
let admin: StaffUser;
let member: StaffUser;
let outsider: StaffUser;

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
  fake.channel("C0WEBSITE", { name: "culpeo-website" });
  admin = await provisionUser(db, { email: "admin@example.test", password: "admin-password-12", name: "Ana Ruiz", role: "admin" });
  member = await provisionUser(db, { email: "member@example.test", password: "member-password-12", name: "Ben Member", role: "member" });
  outsider = await provisionUser(db, { email: "outsider@example.test", password: "outsider-password-12", name: "Cal Outsider", role: "member" });
  await db.insert(inboxGrants).values({ inboxId: INBOX, userId: member.id });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

type Tool = {
  name: string;
  annotations: Record<string, boolean>;
  schema: { parse(value: unknown): unknown };
  call(args: Record<string, unknown>): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] }>;
};

/**
 * The tools as the module registers them, with the SDK's own parsing in front of each handler — so a test that
 * leaves out a required field is refused the way a caller would be, not the way a direct call would.
 */
function tools(actor: StaffUser): Map<string, Tool> {
  const found = new Map<string, Tool>();
  const server = {
    registerTool: (name: string, config: { annotations: Record<string, boolean>; inputSchema: { parse(value: unknown): unknown } }, handler: (args: unknown) => Promise<unknown>) => {
      found.set(name, {
        name,
        annotations: config.annotations,
        schema: config.inputSchema,
        call: async (args) => (await handler(config.inputSchema.parse(args))) as Awaited<ReturnType<Tool["call"]>>,
      });
      return undefined;
    },
  } as unknown as ToolRegistrar;
  registerSlackTools(server, db, actor);
  return found;
}

const call = (actor: StaffUser, name: string, args: Record<string, unknown> = {}) => tools(actor).get(name)!.call(args);
const errorOf = (result: Awaited<ReturnType<Tool["call"]>>) => JSON.parse(result.content[0]!.text).error as { code: string; message: string };

async function connect() {
  const current = await getSlackConnection(db, admin);
  return connectSlack(db, directBackend(fake.fetch), admin, { expectedRevision: current.revision, botToken: FAKE_TOKEN, signingSecret: FAKE_SIGNING_SECRET });
}

async function appInbox() {
  await connect();
  const current = await getSlackInboxSettings(db, admin, INBOX);
  return setSlackInboxSettings(db, admin, { inboxId: INBOX, expectedRevision: current.revision, delivery: "app", channel: CHANNEL_LINK });
}

describe("the Slack tools an agent is offered", () => {
  it("are these, and no tool takes a credential of any kind", () => {
    const registered = tools(admin);
    expect([...registered.keys()]).toEqual([
      "get_slack_connection",
      "get_slack_inbox_settings",
      "list_slack_deliveries",
      "get_slack_manifest",
      "list_slack_usergroups",
      "list_slack_users",
      "set_slack_inbox_settings",
      "check_slack_channel",
      "retry_slack_delivery",
      "discard_slack_delivery",
      "disconnect_slack",
    ]);
    // The attack this names: a credential handed to a tool travels through the agent's transcript and every log
    // between it and here. No field of any tool accepts one — the webhook URL included, which is also a credential.
    for (const tool of registered.values()) {
      const shape = Object.keys((tool.schema as unknown as { shape: Record<string, unknown> }).shape ?? {});
      for (const field of shape) expect(field).not.toMatch(/token|secret|webhook|url|password|key/i);
    }
    // And the settings write takes every other field of the HTTP body, so the omission is of one thing only.
    const set = Object.keys((registered.get("set_slack_inbox_settings")!.schema as unknown as { shape: Record<string, unknown> }).shape);
    expect(set).toContain("threadReplies");
    expect(set).toContain("content");
    expect(set).not.toContain("webhookUrl");
  });

  it("tell a client the truth about what each one does", () => {
    const registered = tools(admin);
    const annotations = (name: string) => registered.get(name)!.annotations;
    for (const name of ["get_slack_connection", "get_slack_inbox_settings", "list_slack_deliveries", "get_slack_manifest", "list_slack_usergroups", "list_slack_users"]) {
      expect(annotations(name)).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    }
    // A settings write can cancel a queue and drop a stored webhook URL, and neither comes back.
    expect(annotations("set_slack_inbox_settings")).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    // Check joins a channel and posts in it; twice is the same outcome as once.
    expect(annotations("check_slack_channel")).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true });
    // A retry exists so that the worker will post to Slack about it.
    expect(annotations("retry_slack_delivery")).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
    // A discarded update is never posted, and cannot be brought back.
    expect(annotations("discard_slack_delivery")).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
    // Disconnecting deletes the credentials and no tool can put them back: destructive, and the second call
    // finds nothing connected rather than being absorbed. Slack itself is told nothing, so not openWorld.
    expect(annotations("disconnect_slack")).toEqual({ readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
  });

  it("refuses a member's write, lets an administrator through, and refuses a revision it has not read", async () => {
    await appInbox();
    const current = await getSlackInboxSettings(db, admin, INBOX);

    // A member with access to the inbox can read its settings and cannot change them.
    expect(errorOf(await call(member, "set_slack_inbox_settings", { inboxId: INBOX, expectedRevision: current.revision, content: "metadata" })).code).toBe("auth.forbidden");
    expect((await getSlackInboxSettings(db, admin, INBOX)).content).toBe("full");

    const changed = await call(admin, "set_slack_inbox_settings", { inboxId: INBOX, expectedRevision: current.revision, content: "metadata", threadReplies: "visitor" });
    expect(changed.structuredContent).toMatchObject({ content: "metadata", threadReplies: "visitor", revision: current.revision + 1 });

    // The revision the caller read is now stale: a second write with it is refused rather than clobbering.
    const stale = await call(admin, "set_slack_inbox_settings", { inboxId: INBOX, expectedRevision: current.revision, content: "full" });
    expect(errorOf(stale).code).toBe("slack_settings_changed");
    expect((await getSlackInboxSettings(db, admin, INBOX)).content).toBe("metadata");
    // And it cannot be sent without one at all: the schema requires it, so there is no default to clobber with.
    expect(() => tools(admin).get("set_slack_inbox_settings")!.schema.parse({ inboxId: INBOX, content: "full" })).toThrow();
  });

  it("tells a caller the refusal and nothing else when something fails that is not a refusal", async () => {
    // `failure` collapses anything that is not an AppError, so a database error cannot carry table or column names
    // out to a caller who was refused for not being allowed to see them (lib/mcp/shared.ts).
    const broken = {
      execute: async () => {
        throw new Error('relation "slack_connections" does not exist, column bot_token_box');
      },
      transaction: async () => {
        throw new Error("nope");
      },
    } as unknown as Database;
    const server = { registerTool: (_name: string, _config: unknown, handler: (args: unknown) => Promise<unknown>) => void handlers.push(handler) } as unknown as ToolRegistrar;
    const handlers: ((args: unknown) => Promise<unknown>)[] = [];
    registerSlackTools(server, broken, admin);
    const result = (await handlers[0]!({})) as Awaited<ReturnType<Tool["call"]>>;

    expect(result.isError).toBe(true);
    expect(errorOf(result)).toEqual({ code: "internal_error", message: "The request could not be completed." });
    expect(JSON.stringify(result)).not.toContain("bot_token_box");
  });

  /**
   * Disconnecting over MCP, which existed as a Settings-only action earlier.
   *
   * The three assertions are the ones that matter for a one-way door: a member cannot open it, a revision that
   * has gone stale cannot clobber what changed under it, and the audit row says which door was used — the row
   * said "settings" for every disconnect until this tool, and an investigation reading it would have been told
   * a person pressed a button nobody pressed.
   */
  it("disconnects for an administrator, refuses a member, and records which door was used", async () => {
    await connect();
    const before = await call(admin, "get_slack_connection");
    const revision = (before.structuredContent as { revision: number }).revision;

    expect(errorOf(await call(member, "disconnect_slack", { expectedRevision: revision })).code).toBe("auth.forbidden");
    expect(errorOf(await call(admin, "disconnect_slack", { expectedRevision: revision + 5 })).code).toBe("slack_connection_changed");

    const gone = await call(admin, "disconnect_slack", { expectedRevision: revision });
    expect(gone.isError).not.toBe(true);
    expect(gone.structuredContent).toMatchObject({ state: "not_connected", revision: 0 });
    // And nothing reconnects it from here: the credential tools do not exist, by design.
    // `.connect`, not `connect$`: "disconnect" ends in "connect", which is how this line first matched the
    // very tool it exists to prove absent.
    expect([...tools(admin).keys()].filter((tool) => /\.connect$|credential/i.test(tool))).toEqual([]);

    const rows = await db.execute(sql`
      select details->>'source' as source from audit_events
      where action = 'slack_disconnected' order by created_at desc limit 1`);
    expect(rows[0]!.source).toBe("mcp");
  });
});
