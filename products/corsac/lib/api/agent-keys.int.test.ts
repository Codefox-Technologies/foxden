import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { db } from "@/lib/db/client";
import { adminEvents, apiKeys, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { FENNEC_AGENT_EMAIL } from "./fennec-link";
import { AgentKeyError, createAgentApiKey, createApiKey } from "./keys";

/**
 * A key for an agent (0033): the one key in Corsac minted by somebody other
 * than the creator it acts as. Only an admin mints one, only for an agent, the
 * plaintext comes back once, and the mint is recorded with the admin as actor.
 * Then GET /api/v1/me says whose key it is, and Codefox Admin's access feed
 * can stop a key whose creator it has revoked.
 */

// The access feed, switchable per test: `allow` false is Admin having revoked
// the key's creator under ACCESS_ENFORCEMENT=enforce.
const feed = vi.hoisted(() => ({ allow: true }));
vi.mock("@/lib/access/feed", async (original) => ({
  ...(await original<typeof import("@/lib/access/feed")>()),
  decideAccess: async () => ({ allow: feed.allow, wouldDeny: !feed.allow, reason: feed.allow ? null : "grant_revoked" }),
}));

const { GET: meGET } = await import("@/app/api/v1/me/route");

const made: string[] = [];
let admin: string;
let member: string;
let offAdmin: string;
let agent: string;
let offAgent: string;

async function user(kind: "person" | "agent", role: "admin" | "member", off = false) {
  const id = newId("usr");
  await db.insert(users).values({
    id,
    email: `agentkey-${kind}-${id}@test.local`,
    name: kind === "agent" ? "Service identity" : "Person",
    kind,
    role,
    deactivatedAt: off ? new Date() : null,
  });
  made.push(id);
  return id;
}

const me = (key: string) =>
  meGET(new Request("http://localhost/api/v1/me", { headers: { authorization: `Bearer ${key}` } }));

beforeAll(async () => {
  admin = await user("person", "admin");
  member = await user("person", "member");
  offAdmin = await user("person", "admin", true);
  agent = await user("agent", "member");
  offAgent = await user("agent", "member", true);
});

afterAll(async () => {
  const keys = await db.select({ id: apiKeys.id }).from(apiKeys).where(inArray(apiKeys.createdBy, made));
  if (keys.length > 0) await db.delete(adminEvents).where(inArray(adminEvents.subjectId, keys.map((k) => k.id)));
  await db.delete(apiKeys).where(inArray(apiKeys.createdBy, made));
  await db.delete(users).where(inArray(users.id, made));
});

describe("createAgentApiKey", () => {
  it("only an active manager mints a key for an agent", async () => {
    for (const actor of [member, offAdmin, agent, "usr_nobody"]) {
      await expect(createAgentApiKey(db, { actorUserId: actor, agentId: agent, label: "x" })).rejects.toThrow(
        "Only a manager mints a key for an agent",
      );
    }
    expect(await db.select().from(apiKeys).where(eq(apiKeys.createdBy, agent))).toHaveLength(0);
  });

  it("refuses to mint for a person, so a person's key stays one only they have seen", async () => {
    await expect(createAgentApiKey(db, { actorUserId: admin, agentId: member, label: "x" })).rejects.toBeInstanceOf(
      AgentKeyError,
    );
    await expect(createAgentApiKey(db, { actorUserId: admin, agentId: admin, label: "x" })).rejects.toThrow(
      "a person mints their own",
    );
    await expect(createAgentApiKey(db, { actorUserId: admin, agentId: offAgent, label: "x" })).rejects.toThrow(
      "switched off",
    );
    expect(await db.select().from(apiKeys).where(inArray(apiKeys.createdBy, [member, admin, offAgent]))).toHaveLength(0);
  });

  it("returns the plaintext once, stores only its digest, and the key acts as the agent", async () => {
    const minted = await createAgentApiKey(db, { actorUserId: admin, agentId: agent, label: "Fennec", scope: "full" });
    expect(minted.key).toMatch(/^csk_/);
    const [row] = await db.select().from(apiKeys).where(eq(apiKeys.id, minted.id));
    expect(row).toMatchObject({ createdBy: agent, label: "Fennec", scope: "full", digestSha256: sha256Hex(minted.key) });
    expect(JSON.stringify(row)).not.toContain(minted.key);
  });

  it("records the mint, with the manager as the actor", async () => {
    const minted = await createAgentApiKey(db, { actorUserId: admin, agentId: agent, label: "Library", scope: "read" });
    const events = await db.select().from(adminEvents).where(eq(adminEvents.subjectId, minted.id));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorUserId: admin,
      action: "api_key.minted_for_agent",
      detail: { agentId: agent, label: "Library", scope: "read", expiresAt: null },
    });
    expect(JSON.stringify(events[0])).not.toContain(minted.key);
  });
});

describe("GET /api/v1/me", () => {
  it("names the key's creator, for a read-scope agent key", async () => {
    const minted = await createAgentApiKey(db, { actorUserId: admin, agentId: agent, label: "who", scope: "read" });
    const res = await me(minted.key);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: agent,
      name: "Service identity",
      email: expect.stringContaining("agentkey-agent-"),
      kind: "agent",
      role: "member",
    });
  });

  it("names a person for a person's key", async () => {
    const { key } = await createApiKey(db, { label: "mine", createdBy: admin, scope: "read" });
    expect(await (await me(key)).json()).toMatchObject({ id: admin, kind: "person", role: "admin" });
  });

  it("is a 401 once Codefox Admin's feed refuses the key's creator", async () => {
    const minted = await createAgentApiKey(db, { actorUserId: admin, agentId: agent, label: "feed" });
    expect((await me(minted.key)).status).toBe(200);
    feed.allow = false;
    try {
      const res = await me(minted.key);
      expect(res.status).toBe(401);
      expect(((await res.json()) as { code: string }).code).toBe("creator_off");
    } finally {
      feed.allow = true;
    }
  });
  it("lets a key an admin makes for the Fennec link's agent through, until the agent is switched off", async () => {
    let [fennec] = await db.select({ id: users.id }).from(users).where(eq(users.email, FENNEC_AGENT_EMAIL));
    if (!fennec) {
      fennec = { id: newId("usr") };
      await db.insert(users).values({ id: fennec.id, email: FENNEC_AGENT_EMAIL, name: "Fennec", kind: "agent", role: "member" });
      made.push(fennec.id);
    }
    const minted = await createAgentApiKey(db, { actorUserId: admin, agentId: fennec.id, label: "Fennec by hand" });
    feed.allow = false;
    try {
      expect((await me(minted.key)).status).toBe(200);
      await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, fennec.id));
      expect((await me(minted.key)).status).toBe(401);
    } finally {
      feed.allow = true;
      await db.update(users).set({ deactivatedAt: null }).where(eq(users.id, fennec.id));
      await db.delete(adminEvents).where(eq(adminEvents.subjectId, minted.id));
      await db.delete(apiKeys).where(eq(apiKeys.id, minted.id));
    }
  });
});
