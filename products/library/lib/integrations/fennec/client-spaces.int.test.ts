import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { buildFennecCompanyEvent, buildFennecCompanyMerged, LIBRARY_FENNEC_PATH, signFennecToLibrary, type FennecCompany } from "@codefox/shared/contracts/library-fennec.ts";
import { orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { POST } from "@/app/api/suite/fennec/route";
import { getDb } from "@/lib/db/client";
import { audit, fennecCompanies, fennecSettings, organisations, spaceMembers, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { defineSpaceType, ensureDefaultSpaceTypes, spaceTypeBy } from "@/lib/spaces/types";
import { createSpace } from "@/lib/spaces/write";
import { seedDocPage } from "@/lib/test/factories";
import { companiesWithoutSpace, makeSpacesForNamedCompanies, readableClientSpace } from "./client-spaces";
import { typeIdOf } from "@/lib/test/space-types";

/**
 * Fennec's company events through Library's own route (design §8.6, §14): signed as Fennec signs them,
 * with the pair's secret, into a real database. One client space per company whatever arrives twice, out
 * of order or at once; a rename relabels and a late one does not; a merge unlinks with its note; a space
 * made by hand is adopted; the manager is the one an admin chose.
 */

const SECRET = vi.hoisted(() => {
  const secret = "library-fennec-pair-secret-for-tests-0123456789";
  // Set before anything reads the environment: `env()` parses once.
  process.env.LIBRARY_FENNEC_SECRET = secret;
  process.env.FENNEC_ORIGIN = "https://crm.client-spaces.test";
  return secret;
});

const T = (minute: number) => new Date(Date.UTC(2026, 10, 1, 9, minute));

async function send(body: unknown, opts: { secret?: string; signedAt?: Date } = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const raw = JSON.stringify(body);
  const headers = signFennecToLibrary(raw, opts.secret ?? SECRET, opts.signedAt ? () => opts.signedAt! : undefined);
  const res = await POST(new Request(`http://library.test${LIBRARY_FENNEC_PATH}`, { method: "POST", headers, body: raw }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const created = (orgId: string, company: FennecCompany, at: Date, id = newId("job")) => buildFennecCompanyEvent({ type: "fennec.company.created", orgId, id, company, emittedAt: at });
const renamed = (orgId: string, company: FennecCompany, at: Date) => buildFennecCompanyEvent({ type: "fennec.company.renamed", orgId, id: newId("job"), company, emittedAt: at });

async function seedPersonIn(orgId: string) {
  const id = newId("usr");
  await getDb().insert(users).values({ id, organisationId: orgId, email: `${id.toLowerCase()}@people.test`, name: "Someone", role: "member" });
  return { id };
}

async function linked(orgId: string, companyId: string) {
  return getDb().select().from(spaces).where(and(eq(spaces.organisationId, orgId), eq(spaces.linkedRecordId, companyId)));
}

describe("Fennec's company events", () => {
  it("make one client space per company, however often an event arrives", async () => {
    const s = await seedDocPage();
    const company = { id: "cmp_once", name: "Acme Analytics" };
    const event = created(s.organisationId, company, T(0));
    expect(await send(event)).toEqual({ status: 200, json: { outcome: "created" } });
    expect(await send(event)).toEqual({ status: 200, json: { outcome: "duplicate" } });
    expect((await send(created(s.organisationId, company, T(1)))).json).toEqual({ outcome: "exists" });
    const rows = await linked(s.organisationId, company.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "shared", typeId: await typeIdOf(s.organisationId, "client"), visibility: "org", name: "Acme Analytics", createdBy: null, createdChannel: "fennec" });
    // Every member reads it, as a Fennec client is.
    expect(await readableClientSpace(getDb(), { id: s.userId, organisationId: s.organisationId, role: "member" }, company.id)).toBe(rows[0]!.slug);
  });

  it("make one space when two events about one company arrive at once", async () => {
    const s = await seedDocPage();
    const company = { id: "cmp_race", name: "Racing Co" };
    const answers = await Promise.all([send(created(s.organisationId, company, T(0))), send(created(s.organisationId, company, T(0)))]);
    expect(answers.map((a) => a.json.outcome).sort()).toEqual(["created", "exists"]);
    expect(await linked(s.organisationId, company.id)).toHaveLength(1);
  });

  it("keep the newest name, whatever order the events arrive in, and change only the label", async () => {
    const s = await seedDocPage();
    // The rename was sent after the creation but arrives first.
    expect((await send(renamed(s.organisationId, { id: "cmp_order", name: "Newer Name Ltd" }, T(5)))).json).toEqual({ outcome: "ignored" });
    expect((await send(created(s.organisationId, { id: "cmp_order", name: "Old Name Ltd" }, T(1)))).json).toEqual({ outcome: "created" });
    const [space] = await linked(s.organisationId, "cmp_order");
    expect(space!.name).toBe("Newer Name Ltd");
    // A rename older than what was applied changes nothing.
    expect((await send(renamed(s.organisationId, { id: "cmp_order", name: "Stale Name" }, T(3)))).json).toEqual({ outcome: "exists" });
    expect((await linked(s.organisationId, "cmp_order"))[0]!.name).toBe("Newer Name Ltd");
    // A newer one relabels, and the slug, which every link is written against, stays.
    expect((await send(renamed(s.organisationId, { id: "cmp_order", name: "Newest Name" }, T(9)))).json).toEqual({ outcome: "renamed" });
    const [after] = await linked(s.organisationId, "cmp_order");
    expect(after).toMatchObject({ id: space!.id, name: "Newest Name", slug: space!.slug });
  });

  it("unlink a merged company's space, keep the space, and write why", async () => {
    const s = await seedDocPage();
    const loser = { id: "cmp_loser", name: "Acme Analytics Ltd" };
    await send(created(s.organisationId, loser, T(0)));
    const [space] = await linked(s.organisationId, loser.id);
    const merge = buildFennecCompanyMerged({ orgId: s.organisationId, id: newId("job"), company: loser, into: { id: "cmp_keeper", name: "Acme Analytics" }, emittedAt: T(10) });
    expect((await send(merge)).json).toEqual({ outcome: "unlinked" });
    const [kept] = await getDb().select().from(spaces).where(eq(spaces.id, space!.id));
    expect(kept).toMatchObject({ name: "Acme Analytics Ltd", linkedRecordId: null });
    const [row] = await getDb().select().from(fennecCompanies).where(and(eq(fennecCompanies.organisationId, s.organisationId), eq(fennecCompanies.companyId, loser.id)));
    expect(row!.note).toBe("Merged into Acme Analytics in Fennec on 1 Nov 2026.");
    const [unlinked] = await getDb().select().from(audit).where(and(eq(audit.organisationId, s.organisationId), eq(audit.action, "fennec.space_unlinked")));
    expect(unlinked).toMatchObject({ subjectId: space!.id, reason: row!.note });
    // A creation sent before the merge, arriving after it, makes nothing.
    expect((await send(created(s.organisationId, loser, T(5)))).json).toEqual({ outcome: "ignored" });
    expect(await linked(s.organisationId, loser.id)).toHaveLength(0);
    // A deletion of a company with no space is nothing to do.
    const gone = buildFennecCompanyEvent({ type: "fennec.company.deleted", orgId: s.organisationId, id: newId("job"), company: { id: "cmp_never", name: "Never Linked" }, emittedAt: T(11) });
    expect((await send(gone)).json).toEqual({ outcome: "ignored" });
  });

  it("adopt a client space made by hand for the company, rather than make a second", async () => {
    const s = await seedDocPage();
    const viewer = { id: s.userId, organisationId: s.organisationId, role: "admin" as const };
    const byHand = await createSpace(getDb(), viewer, { name: "Acme Analytics", kind: "client", visibility: "org" });
    expect((await send(created(s.organisationId, { id: "cmp_adopt", name: "ACME analytics" }, T(0)))).json).toEqual({ outcome: "adopted" });
    const rows = await linked(s.organisationId, "cmp_adopt");
    expect(rows.map((r) => r.id)).toEqual([byHand.id]);
    expect(await getDb().select().from(spaces).where(and(eq(spaces.organisationId, s.organisationId), eq(spaces.typeId, (await spaceTypeBy(getDb(), s.organisationId, { legacyKind: "client" }))!.id)))).toHaveLength(1);
  });

  it("have a made space managed by the person a manager chose, else the oldest active manager", async () => {
    const s = await seedDocPage();
    const chosen = newId("usr");
    await getDb().insert(users).values({ id: chosen, organisationId: s.organisationId, email: `${chosen.toLowerCase()}@managers.test`, name: "Chosen Manager", role: "member" });
    const managersOf = async (companyId: string) => {
      const [space] = await linked(s.organisationId, companyId);
      return (await getDb().select({ userId: spaceMembers.userId, right: spaceMembers.spaceRight }).from(spaceMembers).where(eq(spaceMembers.spaceId, space!.id)));
    };
    await send(created(s.organisationId, { id: "cmp_default", name: "Default Managed" }, T(0)));
    expect(await managersOf("cmp_default")).toEqual([{ userId: s.userId, right: "manage" }]);
    await getDb().insert(fennecSettings).values({ organisationId: s.organisationId, defaultManagerId: chosen, updatedBy: s.userId });
    await send(created(s.organisationId, { id: "cmp_chosen", name: "Chosen Managed" }, T(0)));
    expect(await managersOf("cmp_chosen")).toEqual([{ userId: chosen, right: "manage" }]);
    // Switched off, the chosen person manages nothing new: the oldest admin does.
    await getDb().update(users).set({ deactivatedAt: new Date() }).where(eq(users.id, chosen));
    await send(created(s.organisationId, { id: "cmp_fallback", name: "Fallback Managed" }, T(0)));
    expect(await managersOf("cmp_fallback")).toEqual([{ userId: s.userId, right: "manage" }]);
  });

  it("with no space type linked to companies (0043): hear the company, answer ignored, and offer it a space once a type is linked", async () => {
    const s = await seedDocPage();
    const viewer = { id: s.userId, organisationId: s.organisationId, role: "admin" as const };
    await defineSpaceType(getDb(), viewer, { key: "clients", link: null });
    expect(await send(created(s.organisationId, { id: "cmp_early", name: "Early Bird" }, T(0)))).toEqual({ status: 200, json: { outcome: "ignored" } });
    expect(await linked(s.organisationId, "cmp_early")).toHaveLength(0);
    const [heard] = await getDb().select().from(fennecCompanies).where(and(eq(fennecCompanies.organisationId, s.organisationId), eq(fennecCompanies.companyId, "cmp_early")));
    expect(heard).toMatchObject({ name: "Early Bird", endedAt: null });
    expect(await companiesWithoutSpace(getDb(), s.organisationId)).toEqual([]);

    // An admin links a type of their own (Matters) to Fennec companies: the company Fennec named is offered a space, made on request.
    await defineSpaceType(getDb(), viewer, { singular: "Matter", plural: "Matters", look: "face", link: { app: "fennec", recordType: "company" }, defaultVisibility: "admins", forOneParty: true });
    expect(await companiesWithoutSpace(getDb(), s.organisationId)).toEqual([{ companyId: "cmp_early", name: "Early Bird" }]);
    await expect(makeSpacesForNamedCompanies(getDb(), { ...viewer, id: (await seedPersonIn(s.organisationId)).id, role: "member" })).rejects.toThrow(/Only a manager/);
    expect(await makeSpacesForNamedCompanies(getDb(), viewer)).toEqual([{ companyId: "cmp_early", outcome: "created" }]);
    const [made] = await linked(s.organisationId, "cmp_early");
    expect(made).toMatchObject({ name: "Early Bird", kind: "shared", visibility: "admins", typeId: (await spaceTypeBy(getDb(), s.organisationId, { key: "matters" }))!.id, createdChannel: "fennec" });
    expect(await readableClientSpace(getDb(), viewer, "cmp_early")).toBe(made!.slug);
    expect(await companiesWithoutSpace(getDb(), s.organisationId)).toEqual([]);
    // Its later events go to the type now linked.
    expect((await send(created(s.organisationId, { id: "cmp_late", name: "Late Comer" }, T(5)))).json).toEqual({ outcome: "created" });
    expect((await linked(s.organisationId, "cmp_late"))[0]!.typeId).toBe(made!.typeId);
  });

  it("make nothing, and say so, when nobody here can manage a new space", async () => {
    const domain = `${newId("usr").toLowerCase()}.test`;
    const orgId = orgIdForDomain(domain);
    await getDb().insert(organisations).values({ id: orgId, domain, name: "No managers" });
    await ensureDefaultSpaceTypes(getDb(), orgId);
    await getDb().insert(users).values({ id: newId("usr"), organisationId: orgId, email: `member@${domain}`, name: "Only Member", role: "member" });
    const event = created(orgId, { id: "cmp_nomanager", name: "Nobody Manages" }, T(0));
    expect(await send(event)).toEqual({ status: 503, json: { error: "no_manager" } });
    expect(await linked(orgId, "cmp_nomanager")).toHaveLength(0);
    // Not marked seen: the same event, sent again once there is an admin, makes the space.
    await getDb().insert(users).values({ id: newId("usr"), organisationId: orgId, email: `admin@${domain}`, name: "New Admin", role: "admin" });
    expect((await send(event)).json).toEqual({ outcome: "created" });
  });
});

describe("the Clients type on an install made before Fennec paired (build phase §10.3)", () => {
  it("is made with no link, then linked to Fennec companies by Fennec's first event, which makes the space", async () => {
    const domain = `${newId("usr").toLowerCase()}.test`;
    const orgId = orgIdForDomain(domain);
    await getDb().insert(organisations).values({ id: orgId, domain, name: "Before Fennec" });
    await ensureDefaultSpaceTypes(getDb(), orgId, { fennecPaired: false });
    await getDb().insert(users).values({ id: newId("usr"), organisationId: orgId, email: `admin@${domain}`, name: "An Admin", role: "admin" });
    expect(await spaceTypeBy(getDb(), orgId, { key: "clients" })).toMatchObject({ link: null });

    expect((await send(created(orgId, { id: "cmp_paired", name: "Northwind" }, T(0)))).json).toEqual({ outcome: "created" });
    const clients = await spaceTypeBy(getDb(), orgId, { key: "clients" });
    expect(clients).toMatchObject({ link: { app: "fennec", recordType: "company" } });
    expect((await linked(orgId, "cmp_paired"))[0]!.typeId).toBe(clients!.id);
  });

  it("is never linked again once a manager has unlinked it: only the first boot's waiting type is", async () => {
    const s = await seedDocPage();
    const clients = (await spaceTypeBy(getDb(), s.organisationId, { key: "clients" }))!;
    await defineSpaceType(getDb(), { id: s.userId, organisationId: s.organisationId }, { key: "clients", link: null });
    expect((await send(created(s.organisationId, { id: "cmp_unlinked", name: "Unlinked Ltd" }, T(0)))).json).toEqual({ outcome: "ignored" });
    expect(await spaceTypeBy(getDb(), s.organisationId, { key: "clients" })).toMatchObject({ id: clients.id, link: null });
  });
});

describe("Library's door for Fennec refuses what is not Fennec's", () => {
  const fixture = () => JSON.parse(readFileSync(new URL("../../../packages/shared/src/contracts/fixtures/library-fennec-company-created.json", import.meta.url), "utf8")).event as Record<string, unknown>;

  it("a request signed with another secret", async () => {
    const s = await seedDocPage();
    expect(await send(created(s.organisationId, { id: "cmp_x", name: "X" }, T(0)), { secret: "somebody-elses-secret-0123456789abcdef" })).toEqual({ status: 401, json: { error: "bad_signature" } });
    expect(await linked(s.organisationId, "cmp_x")).toHaveLength(0);
  });

  it("a request replayed after the window", async () => {
    const s = await seedDocPage();
    const old = new Date(Date.now() - 10 * 60_000);
    expect(await send(created(s.organisationId, { id: "cmp_y", name: "Y" }, T(0)), { signedAt: old })).toEqual({ status: 401, json: { error: "stale_request" } });
  });

  it("a body edited after it was signed", async () => {
    const s = await seedDocPage();
    const raw = JSON.stringify(created(s.organisationId, { id: "cmp_z", name: "Zed" }, T(0)));
    const headers = signFennecToLibrary(raw, SECRET);
    const res = await POST(new Request(`http://library.test${LIBRARY_FENNEC_PATH}`, { method: "POST", headers, body: raw.replace("Zed", "Evil") }));
    expect(res.status).toBe(401);
  });

  it("an organisation this install does not have", async () => {
    expect(await send(fixture())).toEqual({ status: 403, json: { error: "unknown_org" } });
  });

  it("a signed body that is not the contract", async () => {
    const s = await seedDocPage();
    expect(await send({ ...fixture(), orgId: s.organisationId, source: "cape" })).toEqual({ status: 400, json: { error: "invalid_body" } });
  });
});
