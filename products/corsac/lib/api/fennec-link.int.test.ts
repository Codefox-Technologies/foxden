import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq, inArray } from "drizzle-orm";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { env } from "@/lib/config/env";
import { decryptSecret } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db/client";
import { adminEvents, apiKeys, documents, users, webhooks } from "@/lib/db/schema";
import { lookupSenderName, createDocument, ownerEmailOf } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { ensureFennecLink, FENNEC_AGENT_EMAIL } from "./fennec-link";
import { createAgentApiKey, createApiKey, revokeApiKey } from "./keys";

/**
 * The Fennec link end to end against Postgres: env in, then a template read
 * back through /api/v1 with the key foxden derived. A key that authenticates
 * proves nothing here (a wrong creator's key authenticates and sees no
 * templates), so the read is the check.
 */

// Admin's access feed, switchable: false is `enforce` denying a creator with no grant.
const feed = vi.hoisted(() => ({ allow: true }));
vi.mock("@/lib/access/feed", async (original) => ({
  ...(await original<typeof import("@/lib/access/feed")>()),
  decideAccess: async () => ({ allow: feed.allow, wouldDeny: !feed.allow, reason: feed.allow ? null : "no_grant" }),
}));

const { GET: templateGET } = await import("@/app/api/v1/templates/[id]/route");
const { GET: meGET } = await import("@/app/api/v1/me/route");

const KEY_A = `csk_${"a".repeat(43)}`;
const KEY_B = `csk_${"b".repeat(43)}`;
const HOOK = { url: "https://crm.example.com/api/webhooks/corsac/activity", secret: `whsec_${"s".repeat(43)}` };

function setEnv(values: { key?: string; hook?: { url: string; secret: string } }): void {
  const e = env();
  e.FENNEC_SERVICE_KEY = values.key;
  e.FENNEC_ACTIVITY_WEBHOOK_URL = values.hook?.url;
  e.FENNEC_ACTIVITY_WEBHOOK_SECRET = values.hook?.secret;
}

const readTemplate = (id: string, key: string) =>
  templateGET(new Request(`http://localhost/api/v1/templates/${id}`, { headers: { authorization: `Bearer ${key}` } }), {
    params: Promise.resolve({ id }),
  });

const agentRows = () => db.select().from(users).where(eq(users.email, FENNEC_AGENT_EMAIL));
const keyRows = (agentId: string) => db.select().from(apiKeys).where(eq(apiKeys.createdBy, agentId));
const hookRows = (agentId: string) => db.select().from(webhooks).where(eq(webhooks.createdBy, agentId));
const auditOf = async (action: string) =>
  (await db.select().from(adminEvents).where(eq(adminEvents.action, action))).filter((e) => e.detail.via === "foxden_link");

let owner: string;
let admin: string;
let shared: string;
let unshared: string;

async function template(title: string): Promise<string> {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId: owner,
    title,
    kind: "template",
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "t.pdf" },
  });
  return id;
}

async function clearLink(): Promise<void> {
  const [agent] = await agentRows();
  if (!agent) return;
  const keys = await keyRows(agent.id);
  const hooks = await hookRows(agent.id);
  await db.delete(adminEvents).where(inArray(adminEvents.subjectId, [agent.id, ...keys.map((k) => k.id), ...hooks.map((h) => h.id)]));
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, agent.id));
  await db.delete(webhooks).where(eq(webhooks.createdBy, agent.id));
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, agent.id));
  await db.delete(users).where(eq(users.id, agent.id));
}

beforeAll(async () => {
  owner = newId("usr");
  admin = newId("usr");
  await db.insert(users).values([
    { id: owner, email: `link-owner-${owner}@test.local`, name: "Template Owner", passwordHash: "x" },
    { id: admin, email: `link-admin-${admin}@test.local`, name: "Admin", passwordHash: "x", role: "admin" },
  ]);
  shared = await template("Mutual NDA");
  unshared = await template("Private draft");
  await db.update(documents).set({ visibility: "org" }).where(eq(documents.id, shared));
  // The agent has one fixed address, so a run that stopped part-way (or another suite on the shared test database)
  // can leave it behind; start from none, as afterEach ends with none.
  await clearLink();
});

afterEach(async () => {
  feed.allow = true;
  setEnv({});
  await clearLink();
});

afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, owner));
  await db.delete(users).where(inArray(users.id, [owner, admin]));
});

describe("ensureFennecLink", () => {
  it("with nothing set makes nothing", async () => {
    await ensureFennecLink(db);
    expect(await agentRows()).toEqual([]);
  });

  it("makes a clamped, audited agent whose key reads the organisation's shared template, and only that", async () => {
    setEnv({ key: KEY_A });
    await ensureFennecLink(db);

    const [agent] = await agentRows();
    expect(agent).toMatchObject({ kind: "agent", role: "member", passwordHash: null, name: "Fennec", deactivatedAt: null });
    expect(await auditOf("user.agent_provisioned")).toHaveLength(1);
    expect(await auditOf("api_key.minted_for_agent")).toHaveLength(1);

    // Only the digest is at rest.
    const [row] = await keyRows(agent!.id);
    expect(row).toMatchObject({ digestSha256: sha256Hex(KEY_A), scope: "full", expiresAt: null, revokedAt: null });
    expect(JSON.stringify(await db.select().from(adminEvents).where(eq(adminEvents.subjectId, row!.id)))).not.toContain(KEY_A);

    const res = await readTemplate(shared, KEY_A);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { title: string }).title).toBe("Mutual NDA");
    expect((await readTemplate(unshared, KEY_A)).status).toBe(404);

    const me = await meGET(new Request("http://localhost/api/v1/me", { headers: { authorization: `Bearer ${KEY_A}` } }));
    expect(await me.json()).toMatchObject({ kind: "agent", email: FENNEC_AGENT_EMAIL, role: "member" });
  });

  it("run again changes nothing", async () => {
    setEnv({ key: KEY_A, hook: HOOK });
    await ensureFennecLink(db);
    await ensureFennecLink(db);
    const [agent, ...others] = await agentRows();
    expect(others).toEqual([]);
    expect(await keyRows(agent!.id)).toHaveLength(1);
    expect(await hookRows(agent!.id)).toHaveLength(1);
    expect(await auditOf("api_key.minted_for_agent")).toHaveLength(1);
    expect(await auditOf("webhook.changed_for_agent")).toHaveLength(0);
  });

  it("rotating the env value revokes the old key, and the new one reads the template", async () => {
    setEnv({ key: KEY_A });
    await ensureFennecLink(db);
    setEnv({ key: KEY_B });
    await ensureFennecLink(db);

    expect((await readTemplate(shared, KEY_A)).status).toBe(401);
    expect((await readTemplate(shared, KEY_B)).status).toBe(200);
    expect(await auditOf("api_key.revoked_for_agent")).toHaveLength(1);
  });

  it("removing the env value revokes the key and the webhook; the agent stays on record", async () => {
    setEnv({ key: KEY_A, hook: HOOK });
    await ensureFennecLink(db);
    setEnv({});
    await ensureFennecLink(db);

    expect((await readTemplate(shared, KEY_A)).status).toBe(401);
    const [agent] = await agentRows();
    expect(agent).toBeDefined();
    expect(await hookRows(agent!.id)).toEqual([]);
  });

  it("a manager's revoke stands while the env still names the key", async () => {
    setEnv({ key: KEY_A });
    await ensureFennecLink(db);
    const [agent] = await agentRows();
    await revokeApiKey(db, (await keyRows(agent!.id))[0]!.id);
    await ensureFennecLink(db);
    expect((await readTemplate(shared, KEY_A)).status).toBe(401);
    expect(await keyRows(agent!.id)).toHaveLength(1);
  });

  it("a switched-off agent stays off, and its key with it", async () => {
    setEnv({ key: KEY_A });
    await ensureFennecLink(db);
    await db.update(users).set({ deactivatedAt: new Date() }).where(eq(users.email, FENNEC_AGENT_EMAIL));
    await ensureFennecLink(db);
    expect((await agentRows())[0]!.deactivatedAt).not.toBeNull();
    expect((await readTemplate(shared, KEY_A)).status).toBe(401);
  });

  it("a key a manager minted for the agent by hand survives the link's rotation", async () => {
    setEnv({ key: KEY_A });
    await ensureFennecLink(db);
    const [agent] = await agentRows();
    const { key: handMinted } = await createAgentApiKey(db, { actorUserId: admin, agentId: agent!.id, label: "By hand" });
    setEnv({ key: KEY_B });
    await ensureFennecLink(db);
    expect((await readTemplate(shared, handMinted)).status).toBe(200);
    await db.delete(adminEvents).where(and(eq(adminEvents.actorUserId, admin), eq(adminEvents.action, "api_key.minted_for_agent")));
  });

  it("Admin's feed under enforce cannot judge the link's key, and still judges every other key", async () => {
    setEnv({ key: KEY_A });
    await ensureFennecLink(db);
    const { key: person } = await createApiKey(db, { label: "Person", createdBy: owner });
    feed.allow = false;
    expect((await readTemplate(shared, KEY_A)).status).toBe(200);
    expect((await readTemplate(shared, person)).status).toBe(401);
    await db.delete(apiKeys).where(eq(apiKeys.createdBy, owner));
  });

  it("keeps one webhook on the env's secret and URL, and leaves a pause alone", async () => {
    setEnv({ hook: HOOK });
    await ensureFennecLink(db);
    const [agent] = await agentRows();
    const [first] = await hookRows(agent!.id);
    expect(first).toMatchObject({ url: HOOK.url, enabled: true });
    expect(first!.events).toEqual(["recipient.viewed", "recipient.signed", "document.sent", "document.declined", "recipient.declined",
      "document.voided", "document.expired"]);
    expect(decryptSecret(first!.secret)).toBe(HOOK.secret);
    expect(first!.secret).not.toContain(HOOK.secret);
    expect(await keyRows(agent!.id)).toEqual([]);

    await db.update(webhooks).set({ enabled: false }).where(eq(webhooks.id, first!.id));
    const rotated = `whsec_${"t".repeat(43)}`;
    setEnv({ hook: { ...HOOK, secret: rotated } });
    await ensureFennecLink(db);
    const [second, ...others] = await hookRows(agent!.id);
    expect(others).toEqual([]);
    expect(second).toMatchObject({ id: first!.id, enabled: false });
    expect(decryptSecret(second!.secret)).toBe(rotated);
    expect(await auditOf("webhook.changed_for_agent")).toHaveLength(1);

    // Sealed under an earlier APP_SECRET: it no longer opens, and the key beside it still has to sync.
    await db.update(webhooks).set({ secret: "not-a-sealed-value" }).where(eq(webhooks.id, first!.id));
    await ensureFennecLink(db);
    const [third] = await hookRows(agent!.id);
    expect(decryptSecret(third!.secret)).toBe(rotated);
  });

  it("a link made before the decline, void and expiry events gets them, and keeps an event a manager added", async () => {
    setEnv({ hook: HOOK });
    await ensureFennecLink(db);
    const [agent] = await agentRows();
    const [hook] = await hookRows(agent!.id);
    await db.update(webhooks).set({ events: ["recipient.viewed", "recipient.signed", "document.sent", "document.sealed"] }).where(eq(webhooks.id, hook!.id));
    const before = (await auditOf("webhook.changed_for_agent")).length;
    await ensureFennecLink(db);
    const [after] = await hookRows(agent!.id);
    expect(after!.events).toEqual(["recipient.viewed", "recipient.signed", "document.sent", "document.sealed", "document.declined",
      "recipient.declined", "document.voided", "document.expired"]);
    expect(await auditOf("webhook.changed_for_agent")).toHaveLength(before + 1);
    await ensureFennecLink(db);
    expect(await auditOf("webhook.changed_for_agent")).toHaveLength(before + 1);
  });
});

describe("a document an agent owns", () => {
  it("goes out in the organisation's name and mails no owner", async () => {
    setEnv({ key: KEY_A });
    await ensureFennecLink(db);
    const [agent] = await agentRows();
    expect(await lookupSenderName(db, agent!.id)).toBe(env().ORG_NAME);
    expect(await ownerEmailOf(db, agent!.id)).toBeNull();
    expect(await lookupSenderName(db, owner)).toBe("Template Owner");
    expect(await ownerEmailOf(db, owner)).toMatch(/^link-owner-/);
  });
});
