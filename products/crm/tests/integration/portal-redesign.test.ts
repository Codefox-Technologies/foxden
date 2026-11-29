import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { newId } from "@/common/ids";

/**
 * The portal redesign of 13 October: what it added, held to the scoping law.
 *
 * Earnings (every referral that became a deal, with its share, value, window
 * and what was paid on it), the partner's own signed agreement as a download,
 * and the four-step home screen. Two partners over a real database: everything
 * A may see is planted with a name, and every page is rendered as B to prove
 * none of it reaches them. A's test-flagged deal carries a payout, and no figure
 * of A's may count it.
 *
 * Translations return their key, as in `portal-deny-list.test.ts`, so what is
 * left in the markup is data.
 */

/** Whose session the mocked `next/headers` hands back. */
let sessionToken = "";

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "partner_session" && sessionToken ? { name, value: sessionToken } : undefined,
  }),
  headers: async () => new Headers(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/portal",
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
}));

const translate = (key: string, values?: Record<string, unknown>) =>
  values ? `${key}:${Object.values(values).join(",")}` : key;
vi.mock("next-intl", () => ({ useTranslations: () => translate }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => translate }));

describe("the redesigned portal, against two partners", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let money: typeof import("@/modules/portal/money");
  let repo: typeof import("@/modules/portal/repository");
  let agreement: typeof import("@/modules/portal/agreement");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const ids = {
    brand: newId("br"),
    staff: newId("usr"),
    pipeline: newId("pl"),
    stageQualified: newId("pst"),
    contactA: newId("ct"),
    contactB: newId("ct"),
    contactC: newId("ct"),
    partnerA: newId("prt"),
    partnerB: newId("prt"),
    partnerC: newId("prt"),
    userA: newId("pu"),
    userB: newId("pu"),
    userC: newId("pu"),
    clientA: newId("ct"),
    clientB: newId("ct"),
    clientTest: newId("ct"),
    companyA: newId("cmp"),
    companyB: newId("cmp"),
    companyTest: newId("cmp"),
    leadA: newId("lead"),
    dealA: newId("dl"),
    dealB: newId("dl"),
    dealTest: newId("dl"),
    payoutA: newId("ppo"),
    payoutB: newId("ppo"),
    payoutTest: newId("ppo"),
  };
  const storedName = `${ids.partnerA}-agreement.pdf`;
  let uploads = "";
  let tokenA = "";
  let tokenB = "";
  let tokenC = "";

  async function render(page: (props: never) => Promise<ReactElement>, props: unknown = {}): Promise<string> {
    return renderToStaticMarkup(await page(props as never));
  }

  async function everyPage(): Promise<Record<string, string>> {
    const sp = { searchParams: Promise.resolve({}) };
    return {
      home: await render((await import("@/app/portal/(signed-in)/page")).default),
      referrals: await render((await import("@/app/portal/(signed-in)/referrals/(list)/page")).default, sp),
      earnings: await render((await import("@/app/portal/(signed-in)/earnings/page")).default, sp),
      account: await render((await import("@/app/portal/(signed-in)/account/page")).default),
    };
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    money = await import("@/modules/portal/money");
    repo = await import("@/modules/portal/repository");
    agreement = await import("@/modules/portal/agreement");
    ({ eq, inArray } = await import("drizzle-orm"));
    const { proposalsDir } = await import("@/config/env");

    await db.insert(schema.brands).values({ id: ids.brand, name: "Redesign", slug: ids.brand });
    await db.insert(schema.users).values({ id: ids.staff, email: `${ids.staff}@test.local`, name: "Rita Owner", role: "member" });
    await db.insert(schema.pipelines).values({ id: ids.pipeline, brandId: ids.brand, name: "Redesign pipeline", slug: ids.pipeline });
    await db.insert(schema.pipelineStages).values({
      id: ids.stageQualified,
      pipelineId: ids.pipeline,
      name: "Qualified",
      slug: "qualified-opportunity",
      position: 0,
    });
    await db.insert(schema.contacts).values([
      { id: ids.contactA, firstName: "Alice", lastName: "PartnerA" },
      { id: ids.contactB, firstName: "Bob", lastName: "PartnerB" },
      { id: ids.contactC, firstName: "Cara", lastName: "PartnerC" },
      { id: ids.clientA, firstName: "Cleo", lastName: "Nordic" },
      { id: ids.clientB, firstName: "Dan", lastName: "Baltic" },
      { id: ids.clientTest, firstName: "Tess", lastName: "Testing" },
    ]);
    await db.insert(schema.companies).values([
      { id: ids.companyA, name: "Nordic Retail" },
      { id: ids.companyB, name: "Baltic Foods" },
      { id: ids.companyTest, name: "Testco Sandbox" },
    ]);
    await db.insert(schema.partners).values([
      {
        id: ids.partnerA,
        contactId: ids.contactA,
        brandId: ids.brand,
        name: "Atlas Freight",
        status: "active",
        kind: "referral",
        agreementSigned: true,
        agreementSignedAt: "2026-08-18",
        agreementFileName: "atlas-agreement-signed.pdf",
        agreementStoredName: storedName,
        agreementContentType: "application/pdf",
      },
      { id: ids.partnerB, contactId: ids.contactB, brandId: ids.brand, name: "Bravo Consulting", status: "active", kind: "referral" },
      // New: no referral, no payout, no agreement yet.
      { id: ids.partnerC, contactId: ids.contactC, brandId: ids.brand, name: "Cobalt Advisory", status: "active", kind: "referral" },
    ]);
    const deal = (id: string, partnerId: string, contactId: string, companyId: string, title: string, isTest = false) => ({
      id,
      pipelineId: ids.pipeline,
      stageId: ids.stageQualified,
      contactId,
      companyId,
      ownerId: ids.staff,
      partnerId,
      title,
      valueCentimes: 2_000_000n,
      currency: "USD",
      partnerPct: "5.00",
      partnerPctConfirmedAt: new Date("2026-09-01T00:00:00Z"),
      isTest,
    });
    await db.insert(schema.deals).values([
      deal(ids.dealA, ids.partnerA, ids.clientA, ids.companyA, "Nordic Retail rollout"),
      deal(ids.dealB, ids.partnerB, ids.clientB, ids.companyB, "Baltic Foods rollout"),
      deal(ids.dealTest, ids.partnerA, ids.clientTest, ids.companyTest, "Testco rollout", true),
    ]);
    await db.insert(schema.leads).values({
      id: ids.leadA,
      contactId: ids.clientA,
      companyId: ids.companyA,
      brandId: ids.brand,
      partnerId: ids.partnerA,
      ownerId: ids.staff,
      status: "converted",
      qualifiedDealId: ids.dealA,
    });
    const payout = (id: string, partnerId: string, dealId: string, amount: bigint, currency: string) => ({
      id,
      partnerId,
      dealId,
      amountCentimes: amount,
      currency,
      paidOn: "2026-10-01",
      reference: `REF-${id}`,
      createdBy: ids.staff,
    });
    await db.insert(schema.partnerPayouts).values([
      payout(ids.payoutA, ids.partnerA, ids.dealA, 80_000n, "USD"),
      payout(ids.payoutB, ids.partnerB, ids.dealB, 50_000n, "EUR"),
      payout(ids.payoutTest, ids.partnerA, ids.dealTest, 99_900n, "USD"),
    ]);

    uploads = proposalsDir();
    await mkdir(uploads, { recursive: true });
    await writeFile(path.join(uploads, storedName), "%PDF-atlas");

    const auth = await import("@/modules/portal/auth");
    await db.insert(schema.partnerUsers).values([
      { id: ids.userA, partnerId: ids.partnerA, email: `${ids.userA}@partner.test`, name: "Alice PartnerA" },
      { id: ids.userB, partnerId: ids.partnerB, email: `${ids.userB}@partner.test`, name: "Bob PartnerB" },
      { id: ids.userC, partnerId: ids.partnerC, email: `${ids.userC}@partner.test`, name: "Cara PartnerC" },
    ]);
    tokenA = await auth.createPartnerSession(db, ids.userA);
    tokenB = await auth.createPartnerSession(db, ids.userB);
    tokenC = await auth.createPartnerSession(db, ids.userC);
  });

  afterAll(async () => {
    sessionToken = "";
    await rm(path.join(uploads, storedName), { force: true });
    await db.delete(schema.partnerPayouts).where(inArray(schema.partnerPayouts.id, [ids.payoutA, ids.payoutB, ids.payoutTest]));
    await db.delete(schema.leads).where(eq(schema.leads.id, ids.leadA));
    await db.delete(schema.deals).where(inArray(schema.deals.id, [ids.dealA, ids.dealB, ids.dealTest]));
    await db.delete(schema.partnerSessions).where(inArray(schema.partnerSessions.partnerUserId, [ids.userA, ids.userB, ids.userC]));
    await db.delete(schema.partnerUsers).where(inArray(schema.partnerUsers.id, [ids.userA, ids.userB, ids.userC]));
    await db.delete(schema.partners).where(inArray(schema.partners.id, [ids.partnerA, ids.partnerB, ids.partnerC]));
    await db.delete(schema.pipelineStages).where(eq(schema.pipelineStages.pipelineId, ids.pipeline));
    await db.delete(schema.pipelines).where(eq(schema.pipelines.id, ids.pipeline));
    await db.delete(schema.companies).where(inArray(schema.companies.id, [ids.companyA, ids.companyB, ids.companyTest]));
    await db
      .delete(schema.contacts)
      .where(inArray(schema.contacts.id, [ids.contactA, ids.contactB, ids.contactC, ids.clientA, ids.clientB, ids.clientTest]));
    await db.delete(schema.users).where(eq(schema.users.id, ids.staff));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
    await sql.end({ timeout: 5 });
  });

  it("lists each partner's own shares, with what was paid on each, and nobody else's", async () => {
    const a = await money.listPortalShares(db, ids.partnerA, 12);
    expect(a.map((s) => s.dealId)).toEqual([ids.dealA]);
    expect(a[0]).toMatchObject({
      referralId: ids.leadA,
      companyName: "Nordic Retail",
      percentage: { agreed: true, pct: "5.00" },
      value: { amountCentimes: "2000000", currency: "USD" },
      window: { state: "not_started" },
      paid: [{ currency: "USD", netCentimes: "80000" }],
    });
    const b = await money.listPortalShares(db, ids.partnerB, 12);
    expect(b.map((s) => s.dealId)).toEqual([ids.dealB]);
    expect(JSON.stringify(b)).not.toContain("Nordic");
    await expect(money.listPortalShares(db, "", 12)).resolves.toEqual([]);
  });

  it("leaves a payout on a test record out of net paid, the ledger and the shares", async () => {
    await expect(money.getPortalNetPaid(db, ids.partnerA)).resolves.toEqual([{ currency: "USD", netCentimes: "80000" }]);
    const ledger = await money.listPortalPayouts(db, ids.partnerA);
    expect(ledger.map((l) => l.id)).toEqual([ids.payoutA]);
    const shares = await money.listPortalShares(db, ids.partnerA, 12);
    expect(JSON.stringify(shares)).not.toContain("Testco");
  });

  it("hands a partner their own signed agreement, and only theirs", async () => {
    const mine = await agreement.readPortalAgreement(db, ids.partnerA);
    expect(mine).toMatchObject({ fileName: "atlas-agreement-signed.pdf", contentType: "application/pdf" });
    expect(mine?.bytes.toString()).toBe("%PDF-atlas");
    // B holds no file: there is no id to ask for A's with, and B's own is none.
    await expect(agreement.readPortalAgreement(db, ids.partnerB)).resolves.toBeNull();
    await expect(agreement.readPortalAgreement(db, "")).resolves.toBeNull();

    const termsA = await repo.getPortalPartnerTerms(db, ids.partnerA);
    expect(termsA).toMatchObject({ agreementSigned: true, agreementFileName: "atlas-agreement-signed.pdf" });
    const termsB = await repo.getPortalPartnerTerms(db, ids.partnerB);
    expect(termsB).toMatchObject({ agreementSigned: false, agreementFileName: null });
  });

  it("serves the download to the partner it belongs to, and a 404 to anyone else", async () => {
    const route = await import("@/app/portal/agreement/route");
    sessionToken = tokenA;
    const ok = await route.GET();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-disposition")).toContain("atlas-agreement-signed.pdf");
    expect(await ok.text()).toBe("%PDF-atlas");
    sessionToken = tokenB;
    expect((await route.GET()).status).toBe(404);
    sessionToken = "";
    expect((await route.GET()).status).toBe(404);
  });

  it("shows partner A their referral, their earnings and their agreement, without the test record", async () => {
    sessionToken = tokenA;
    const pages = await everyPage();
    expect(pages.home).toContain("Atlas Freight");
    expect(pages.home).toContain("Nordic Retail");
    expect(pages.referrals).toContain("Nordic Retail");
    expect(pages.earnings).toContain("Nordic Retail");
    expect(pages.earnings).toContain("REF-" + ids.payoutA);
    expect(pages.account).toContain("/portal/agreement");
    for (const html of Object.values(pages)) {
      expect(html).not.toContain("Testco");
      expect(html).not.toContain(ids.payoutTest);
    }
  });

  it("never shows partner B anything of partner A's, on any page", async () => {
    sessionToken = tokenB;
    const pages = await everyPage();
    expect(pages.earnings).toContain("Baltic Foods");
    for (const [name, html] of Object.entries(pages)) {
      for (const leak of ["Atlas Freight", "Nordic Retail", "Testco", ids.leadA, ids.dealA, ids.payoutA]) {
        expect(html, `${name} showed B ${leak}`).not.toContain(leak);
      }
    }
    // B's agreement is unsigned, so that is the step in focus, and there is no download to offer.
    expect(pages.home).toContain('data-next-step="agreement"');
    expect(pages.account).not.toContain("/portal/agreement");
    // And A's referral, asked for by id, does not exist for B.
    const detail = await import("@/app/portal/(signed-in)/referrals/[id]/page");
    for (const id of [ids.leadA, ids.dealA]) {
      await expect(
        render(detail.default, { params: Promise.resolve({ id }), searchParams: Promise.resolve({}) }),
      ).rejects.toThrow();
    }
  });

  // The screens the redesign had not reached yet.
  it("shows a new partner an empty referrals card beside how a share is paid, and nobody else's records", async () => {
    sessionToken = tokenC;
    const pages = await everyPage();
    expect(pages.home).toContain("noReferralsYet");
    expect(pages.home).toContain("howTitle");
    expect(pages.home).toContain('data-next-step="agreement"');
    expect(pages.earnings).toContain("sharesEmptyTitle");
    expect(pages.earnings).toContain("noPaymentsYet");
    expect(pages.account).toContain("agreementNotSigned");
    for (const [name, html] of Object.entries(pages)) {
      for (const leak of ["Atlas Freight", "Bravo Consulting", "Nordic Retail", "Baltic Foods", "Testco"]) {
        expect(html, `${name} showed C ${leak}`).not.toContain(leak);
      }
    }
  });

  it("answers an address that is not a portal screen with its own not-found, which names nothing", async () => {
    sessionToken = tokenA;
    const missing = await import("@/app/portal/(signed-in)/[...missing]/page");
    expect(() => missing.default()).toThrow("NEXT_NOT_FOUND");
    const notFound = await render((await import("@/app/portal/(signed-in)/not-found")).default);
    expect(notFound).toContain("notFoundTitle");
    expect(notFound).toContain('href="/portal"');
    for (const leak of ["Atlas Freight", "Nordic Retail", ids.leadA, ids.dealA]) expect(notFound).not.toContain(leak);
  });

  it("tells a browser whose session stopped resolving that it was signed out, the same way for every reason", async () => {
    const { requirePartner } = await import("@/lib/portal-session");
    sessionToken = "";
    // No cookie at all: the plain sign-in, with nothing to say.
    await expect(requirePartner()).rejects.toThrow(/^NEXT_REDIRECT:\/portal\/login$/);
    // Revoked: the account is disabled and its sessions go with it.
    const auth = await import("@/modules/portal/auth");
    const revoked = await auth.createPartnerSession(db, ids.userB);
    await db.update(schema.partnerUsers).set({ disabledAt: new Date() }).where(eq(schema.partnerUsers.id, ids.userB));
    for (const token of [revoked, "a-token-that-never-was"]) {
      sessionToken = token;
      await expect(requirePartner()).rejects.toThrow("NEXT_REDIRECT:/portal/login?ended=1");
    }
    await db.update(schema.partnerUsers).set({ disabledAt: null }).where(eq(schema.partnerUsers.id, ids.userB));
  });
});
