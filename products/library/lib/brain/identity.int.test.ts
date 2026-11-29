import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { revertSession } from "@/lib/ai-sessions/revert";
import { getDb } from "@/lib/db/client";
import { pages, spaceMembers, spaces, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { createDocPage } from "@/lib/mcp/save";
import { getPage } from "@/lib/pages/queries";
import { seedDocPage } from "@/lib/test/factories";
import { seedKind } from "@/lib/test/space-types";
import { fakeGateway } from "@/lib/ask/test-gateway";
import { parseEnv } from "@/lib/config/env";
import { brainIdentity, IdentityRefused, namedIdentity, setBrainIdentity } from "./identity";
import { beginRun } from "./runs";

/**
 * The identity the brain acts as (B1): a local agent an admin owns on an install without
 * Admin, made once; an agent Admin provisioned and an admin named, with Admin; nothing it may not read; stopped when
 * suspended; and a run's writes one session that one revert undoes.
 */

const db = () => getDb();
const STANDALONE = parseEnv({ DATABASE_URL: process.env.DATABASE_URL ?? "postgres://x/library_test", BASE_URL: "http://127.0.0.1:3480", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" });
const WITH_ADMIN = fakeGateway().env();
const allow = async () => ({ allow: true, wouldDeny: false, reason: null });
const deny = async () => ({ allow: false, wouldDeny: true, reason: "revoked" as never });

async function adminAgent(organisationId: string, ownerId: string) {
  const id = newId("usr");
  await db().insert(users).values({ id, organisationId, kind: "agent", ownerUserId: ownerId, email: `ops-${id.slice(4).toLowerCase()}@agents.test`, name: "Ops agent", role: "member" });
  return id;
}

describe("the brain's identity", () => {
  it("without Admin, the first need makes one local agent, owned by a manager, with its personal space beside them", async () => {
    const s = await seedDocPage();
    const [a, b] = await Promise.all([brainIdentity(db(), s.organisationId, { env: STANDALONE, decide: allow }), brainIdentity(db(), s.organisationId, { env: STANDALONE, decide: allow })]);
    expect(a.ok && b.ok && a.userId === b.userId).toBe(true);
    if (!a.ok) throw new Error("no identity");
    const [u] = await db().select().from(users).where(eq(users.id, a.userId));
    expect(u).toMatchObject({ kind: "agent", ownerUserId: s.userId, role: "member", passwordHash: null });
    expect(a.madeHere).toBe(true);
    const [personal] = await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.ownerId, a.userId), eq(spaces.kind, "personal")));
    const managers = await db().select({ userId: spaceMembers.userId }).from(spaceMembers).where(eq(spaceMembers.spaceId, personal!.id));
    expect(managers.map((m) => m.userId).sort()).toEqual([a.userId, s.userId].sort());
    expect(await namedIdentity(db(), s.organisationId)).toMatchObject({ userId: a.userId, madeHere: true, active: true });
  });

  it("with Admin, it waits for a manager to name an agent Admin provisioned, and never makes one", async () => {
    const s = await seedDocPage();
    const none = await brainIdentity(db(), s.organisationId, { env: WITH_ADMIN, decide: allow });
    expect(none).toMatchObject({ ok: false, why: "none" });
    expect(await db().select().from(users).where(and(eq(users.organisationId, s.organisationId), eq(users.kind, "agent")))).toEqual([]);
    const agent = await adminAgent(s.organisationId, s.userId);
    const admin = { id: s.userId, organisationId: s.organisationId, role: "admin" as const };
    await expect(setBrainIdentity(db(), admin, s.userId)).rejects.toBeInstanceOf(IdentityRefused);
    await expect(setBrainIdentity(db(), { ...admin, id: agent, role: "member" }, agent)).rejects.toBeInstanceOf(IdentityRefused);
    expect(await setBrainIdentity(db(), admin, agent)).toBe(true);
    expect(await setBrainIdentity(db(), admin, agent)).toBe(false);
    expect(await brainIdentity(db(), s.organisationId, { env: WITH_ADMIN, decide: allow })).toMatchObject({ ok: true, userId: agent, madeHere: false });
  });

  it("a suspended identity, here or by Admin's feed, acts no more", async () => {
    const s = await seedDocPage();
    const agent = await adminAgent(s.organisationId, s.userId);
    await setBrainIdentity(db(), { id: s.userId, organisationId: s.organisationId, role: "admin" }, agent);
    expect(await brainIdentity(db(), s.organisationId, { env: WITH_ADMIN, decide: deny })).toMatchObject({ ok: false, why: "suspended" });
    await db().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, agent));
    expect(await brainIdentity(db(), s.organisationId, { env: WITH_ADMIN, decide: allow })).toMatchObject({ ok: false, why: "suspended" });
  });

  it("reads what the organisation's agents read, and nothing in a space it cannot open", async () => {
    const s = await seedDocPage();
    const id = await brainIdentity(db(), s.organisationId, { env: STANDALONE, decide: allow });
    if (!id.ok) throw new Error("no identity");
    // An org-wide space it opens; a private team space with no member row it does not.
    const secret = newId("spc");
    await db().insert(spaces).values({ id: secret, organisationId: s.organisationId, ...(await seedKind(s.organisationId, "team")), slug: "secret", name: "Secret", visibility: "private", createdBy: s.userId, createdChannel: "editor" });
    const hidden = newId("pge");
    await db().insert(pages).values({ id: hidden, organisationId: s.organisationId, spaceId: secret, sortKey: "a0", kind: "doc", title: "Hidden" });
    expect(await getPage(db(), id.viewer, s.pageId)).not.toBeNull();
    expect(await getPage(db(), id.viewer, hidden)).toBeNull();
  });

  it("a run's writes carry its brn_ session, and one revert undoes them all", async () => {
    const s = await seedDocPage();
    const id = await brainIdentity(db(), s.organisationId, { env: STANDALONE, decide: allow });
    if (!id.ok) throw new Error("no identity");
    const run = (await beginRun(db(), { organisationId: s.organisationId, capability: "listen", slot: "test-slot", actorId: id.userId }))!;
    expect(run.id).toMatch(/^brn_/);
    for (const title of ["One", "Two"]) {
      const made = await createDocPage({ actor: id.actor, viewer: id.viewer, spaceId: s.spaceId, parentId: null, title, markdown: `${title}.\n`, idempotencyKey: `${run.id}:${title}`, mcpSessionId: run.id });
      expect(made.ok).toBe(true);
    }
    const written = await db().select({ session: versions.mcpSessionId, channel: versions.channel }).from(versions).where(eq(versions.mcpSessionId, run.id));
    expect(written).toEqual([{ session: run.id, channel: "mcp" }, { session: run.id, channel: "mcp" }]);
    const reverted = await revertSession({ id: s.userId, organisationId: s.organisationId, role: "admin", kind: "person" }, { sessionId: run.id, idempotencyKey: "undo-1" });
    expect(reverted.ok).toBe(true);
    const live = await db().select({ title: pages.title }).from(pages).where(and(eq(pages.spaceId, s.spaceId), isNull(pages.trashedAt)));
    expect(live.map((p) => p.title)).toEqual(["Test page"]);
  });
});
