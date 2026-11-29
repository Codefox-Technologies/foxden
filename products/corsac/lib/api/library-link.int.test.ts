import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, inArray } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { decryptSecret } from "@/lib/crypto/secretbox";
import { db } from "@/lib/db/client";
import { adminEvents, apiKeys, documents, jobOutbox, users, webhooks } from "@/lib/db/schema";
import { createDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { enqueueLibraryFiling } from "@/lib/library/filing";
import { updateInstanceSettings } from "@/lib/settings";
import { ensureLibraryLink, LIBRARY_AGENT_EMAIL } from "./library-link";

/**
 * The Library link against Postgres: the key foxden derives for Library acts as a Vulpes Library agent, reads the
 * organisation's shared template with Admin's feed denying (the box vouches for it), and what it makes is filed in
 * Library under the default rule (`products`). Before it, Library held a person's key and a room's NDA was never filed.
 */

const feed = vi.hoisted(() => ({ allow: true }));
vi.mock("@/lib/access/feed", async (original) => ({
  ...(await original<typeof import("@/lib/access/feed")>()),
  decideAccess: async () => ({ allow: feed.allow, wouldDeny: !feed.allow, reason: feed.allow ? null : "no_grant" }),
}));

const { GET: templateGET } = await import("@/app/api/v1/templates/[id]/route");

const KEY = `csk_${"l".repeat(43)}`;
const PEER = { LIBRARY_ORIGIN: "https://library.link.test", LIBRARY_CORSAC_SECRET: "library-corsac-pair-secret-for-the-link-test-0123456789abcdef" };

const HOOK_SECRET = `whsec_${"w".repeat(43)}`;

function setEnv(values: { key?: string; paired?: boolean; hook?: boolean }): void {
  const e = env();
  e.LIBRARY_SERVICE_KEY = values.key;
  e.LIBRARY_WEBHOOK_SECRET = values.hook ? HOOK_SECRET : undefined;
  e.LIBRARY_ORIGIN = values.paired ? PEER.LIBRARY_ORIGIN : undefined;
  e.LIBRARY_CORSAC_SECRET = values.paired ? PEER.LIBRARY_CORSAC_SECRET : undefined;
}

const agentRows = () => db.select().from(users).where(eq(users.email, LIBRARY_AGENT_EMAIL));
const readTemplate = (id: string, key: string) =>
  templateGET(new Request(`http://localhost/api/v1/templates/${id}`, { headers: { authorization: `Bearer ${key}` } }), {
    params: Promise.resolve({ id }),
  });

async function pdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

let owner: string;
let shared: string;

async function clearLink(): Promise<void> {
  const [agent] = await agentRows();
  if (!agent) return;
  const keys = await db.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.createdBy, agent.id));
  await db.delete(adminEvents).where(inArray(adminEvents.subjectId, [agent.id, ...keys.map((k) => k.id)]));
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, agent.id));
  await db.delete(webhooks).where(eq(webhooks.createdBy, agent.id));
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, agent.id));
  await db.delete(users).where(eq(users.id, agent.id));
}

beforeAll(async () => {
  owner = newId("usr");
  await db.insert(users).values({ id: owner, email: `library-link-${owner}@test.local`, name: "Template Owner", passwordHash: "x" });
  ({ id: shared } = await createDocument(db, { ownerId: owner, title: "Room NDA", kind: "template", pdf: { bytes: await pdf(), filename: "t.pdf" } }));
  await db.update(documents).set({ visibility: "org" }).where(eq(documents.id, shared));
  await clearLink();
});

afterEach(async () => {
  feed.allow = true;
  setEnv({});
  await clearLink();
});

afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, owner));
  await db.delete(users).where(eq(users.id, owner));
});

describe("ensureLibraryLink", () => {
  it("with nothing set makes nothing", async () => {
    await ensureLibraryLink(db);
    expect(await agentRows()).toEqual([]);
  });

  it("with Library paired but no key, makes the agent a manager can make a key for", async () => {
    setEnv({ paired: true });
    await ensureLibraryLink(db);
    const [agent] = await agentRows();
    expect(agent).toMatchObject({ kind: "agent", role: "member", name: "Vulpes Library", deactivatedAt: null });
    expect(await db.select().from(apiKeys).where(eq(apiKeys.createdBy, agent!.id))).toEqual([]);
  });

  it("keeps Library's key live for its agent, which reads the shared template while Admin's feed would deny it", async () => {
    setEnv({ key: KEY });
    await ensureLibraryLink(db);
    await ensureLibraryLink(db);
    const [agent, ...others] = await agentRows();
    expect(others).toEqual([]);
    expect(await db.select().from(apiKeys).where(eq(apiKeys.createdBy, agent!.id))).toHaveLength(1);
    feed.allow = false;
    expect((await readTemplate(shared, KEY)).status).toBe(200);
    setEnv({});
    await ensureLibraryLink(db);
    expect((await readTemplate(shared, KEY)).status).toBe(401);
  });

  it("keeps the agent's webhook to Library's /api/webhooks/corsac on the env's secret, and removes it when the secret goes", async () => {
    setEnv({ key: KEY, paired: true, hook: true });
    await ensureLibraryLink(db);
    await ensureLibraryLink(db);
    const [agent] = await agentRows();
    const hooks = await db.select().from(webhooks).where(eq(webhooks.createdBy, agent!.id));
    expect(hooks).toHaveLength(1);
    expect(hooks[0]).toMatchObject({ url: "https://library.link.test/api/webhooks/corsac", events: ["document.completed", "document.voided", "document.declined", "document.expired"] });
    expect(decryptSecret(hooks[0]!.secret)).toBe(HOOK_SECRET);
    setEnv({ key: KEY, paired: true });
    await ensureLibraryLink(db);
    expect(await db.select().from(webhooks).where(eq(webhooks.createdBy, agent!.id))).toEqual([]);
  });

  it("files a room's document made with the key under the default rule (documents made for a room or a deal)", async () => {
    setEnv({ key: KEY, paired: true });
    await ensureLibraryLink(db);
    const [agent] = await agentRows();
    await updateInstanceSettings(db, { libraryFiling: ["signed"], libraryFilingFrom: "products" });
    try {
      const { id } = await createDocument(db, { ownerId: agent!.id, title: "Room NDA - Ada", pdf: { bytes: await pdf(), filename: "nda.pdf" } });
      await enqueueLibraryFiling(db, id, { artifactId: newId("art"), sha256: "0".repeat(64), bytes: 1 });
      expect(await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `library.file:${id}`))).toHaveLength(1);
      await db.delete(jobOutbox).where(eq(jobOutbox.idempotencyKey, `library.file:${id}`));
    } finally {
      await updateInstanceSettings(db, { libraryFiling: [], libraryFilingFrom: "all" });
    }
  });
});
