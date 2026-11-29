import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { identities, invitations, orgs, auditLog } from "@/db/schema";
import { createInvitation } from "@/modules/invitations/service";
import { findPendingInvitationByEmail } from "@/modules/signin/policy";
import { newId } from "@/common/ids";

describe("invitations describe configured products", () => {
  const orgId = newId("org");
  const created: string[] = [];
  beforeAll(async () => {
    await db.insert(orgs).values({ id: orgId, name: "Deployment test", kind: "client" });
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    for (const id of created) await db.delete(auditLog).where(eq(auditLog.entityId, id));
    await db.delete(invitations).where(eq(invitations.orgId, orgId));
    await db.delete(orgs).where(eq(orgs.id, orgId));
  });
  it("refuses an undeployed product even when an API caller supplies it directly", async () => {
    vi.stubEnv("RECALL_ORIGIN", "");
    vi.stubEnv("CODEFOX_SUITE", "management");
    vi.stubEnv("CODEFOX_APEX", "den.example.com");
    await expect(createInvitation(db, {
      orgId, email: "member@example.test", apps: [{ app: "recall", role: "member" }], actorIdentityId: null,
    })).rejects.toMatchObject({ code: "app_not_configured" });
    expect(await db.select().from(invitations).where(eq(invitations.orgId, orgId))).toHaveLength(0);
  });
  it("creates the same invitation once the customer's product is configured", async () => {
    vi.stubEnv("RECALL_ORIGIN", "https://meet.den.example.com");
    const invitation = await createInvitation(db, {
      orgId, email: "member@example.test", apps: [{ app: "recall", role: "member" }], actorIdentityId: null,
    });
    created.push(invitation.id);
    const [row] = await db.select().from(invitations).where(eq(invitations.id, invitation.id));
    expect(row?.apps).toEqual([{ app: "recall", role: "member" }]);
  });
});

describe("a second invitation to the same person (FL-10)", () => {
  const orgId = newId("org");
  const identityId = newId("idn");
  const email = `${orgId.replace(/_/g, "-")}@example.test`;
  beforeAll(async () => {
    await db.insert(orgs).values({ id: orgId, name: "Second invite test", kind: "client" });
    await db.insert(identities).values({ id: identityId, email: `member-${email}`, name: "Already here", orgId });
  });
  afterAll(async () => {
    const rows = await db.select({ id: invitations.id }).from(invitations).where(eq(invitations.orgId, orgId));
    for (const row of rows) await db.delete(auditLog).where(eq(auditLog.entityId, row.id));
    await db.delete(invitations).where(eq(invitations.orgId, orgId));
    await db.delete(identities).where(eq(identities.id, identityId));
    await db.delete(orgs).where(eq(orgs.id, orgId));
  });

  it("replaces the open one, says so, and leaves only the new link usable", async () => {
    const first = await createInvitation(db, { orgId, email, apps: [], actorIdentityId: null });
    expect(first.replaced).toEqual([]);

    const second = await createInvitation(db, { orgId, email: email.toUpperCase(), apps: [], actorIdentityId: null });
    expect(second.replaced.map((r) => r.id)).toEqual([first.id]);

    const open = await db.select({ id: invitations.id }).from(invitations).where(
      and(eq(invitations.email, email), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)),
    );
    expect(open.map((r) => r.id)).toEqual([second.id]);
    // Sign-in claims the oldest open invitation for the address: it must be the new one.
    expect((await findPendingInvitationByEmail(db, email))?.id).toBe(second.id);
    const audit = await db.select().from(auditLog).where(eq(auditLog.entityId, first.id));
    expect(audit.map((a) => a.action)).toContain("invitation.revoked");
  });

  it("refuses an address that already has an account, and writes nothing", async () => {
    await expect(createInvitation(db, {
      orgId, email: `member-${email}`, apps: [], actorIdentityId: null,
    })).rejects.toMatchObject({ code: "already_has_account" });
    expect(await db.select().from(invitations).where(eq(invitations.email, `member-${email}`))).toHaveLength(0);
  });
});
