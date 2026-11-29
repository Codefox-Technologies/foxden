import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { newId } from "@/common/ids";

/**
 * The deny list of P-7, checked against what a portal page actually renders.
 *
 * Every other portal test asserts against the objects the repository returns.
 * That is the right layer for the scoping law, and it is not enough for this
 * one: a page can interpolate something the repository never handed it. So
 * these tests call the real page components with a real partner session over a
 * real database, render the result, and grep the markup.
 *
 * The fixture plants a marked string in every column P-7 says a partner must
 * never see — loss reason, objections, competitor, the internal notes on a
 * payout, a staff email address, the partner's own commission and payment
 * details, and another partner's name. If any of them reaches the page, the
 * marker shows up in the HTML and the test fails by name.
 *
 * Translations are stubbed to return their key, so what is left in the markup
 * is data rather than copy — which is exactly what this is looking for.
 */

const FORBIDDEN_MARKER = "MUSTNEVERAPPEAR";

/** The session cookie the mocked `next/headers` hands back. Set in beforeAll. */
let sessionToken = "";

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "partner_session" && sessionToken ? { name, value: sessionToken } : undefined,
  }),
  headers: async () => new Headers(),
}));

// The portal's filter bar, pager and sortable headings are client components
// that read the router. `renderToStaticMarkup` mounts no app router, so without
// these the page throws before it renders and the deny-list assertions below
// never run — which would look like a pass. Nothing here relaxes what is
// asserted: the markup is still grepped for every forbidden marker.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/portal/referrals",
}));

vi.mock("next-intl", () => ({
  // The client half, for the one client component a portal page renders.
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key,
}));

vi.mock("next-intl/server", () => ({
  // `t(key)` → the key itself, and interpolated values appended so a leak
  // smuggled through a translation argument still shows up in the markup.
  getTranslations: async () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join(",")}` : key,
}));

describe("portal deny list, against the rendered page", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const ids = {
    brand: newId("br"),
    staff: newId("usr"),
    pipeline: newId("pl"),
    stageQualified: newId("pst"),
    contactA: newId("ct"),
    partnerA: newId("prt"),
    partnerUserA: newId("pu"),
    contactB: newId("ct"),
    partnerB: newId("prt"),
    leadContact: newId("ct"),
    leadCompany: newId("cmp"),
    lead: newId("lead"),
    deal: newId("dl"),
    payout: newId("ppo"),
  };

  /** Await an async server component and render the tree it returns. */
  async function render(
    page: (props: never) => Promise<ReactElement>,
    props: unknown = {},
  ): Promise<string> {
    const element = await page(props as never);
    return renderToStaticMarkup(element);
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, inArray } = await import("drizzle-orm"));

    await db.insert(schema.brands).values({ id: ids.brand, name: "Deny", slug: ids.brand });
    await db.insert(schema.users).values({
      id: ids.staff,
      // A staff address is on the deny list; the owner's NAME is not.
      email: `${FORBIDDEN_MARKER}-staff@codefox.ai`,
      name: "Rita Owner",
      role: "member",
    });
    await db.insert(schema.pipelines).values({
      id: ids.pipeline,
      brandId: ids.brand,
      name: "Deny pipeline",
      slug: ids.pipeline,
    });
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
      { id: ids.leadContact, firstName: "Cleo", lastName: "Client" },
    ]);
    await db.insert(schema.companies).values({ id: ids.leadCompany, name: "Nordic Retail" });
    await db.insert(schema.partners).values([
      {
        id: ids.partnerA,
        contactId: ids.contactA,
        brandId: ids.brand,
        ownerId: ids.staff,
        name: "Atlas Freight",
        status: "active",
        kind: "referral",
        partnershipNature: "Introduces logistics firms",
        // Staff-only columns on the partner's OWN row — the ones most likely to
        // be spread onto an account screen by accident.
        commissionPct: "5.00",
        paymentReference: `${FORBIDDEN_MARKER}-iban`,
        paymentNotes: `${FORBIDDEN_MARKER}-payment-notes`,
        notes: `${FORBIDDEN_MARKER}-internal-notes`,
        agreementNotes: `${FORBIDDEN_MARKER}-agreement-notes`,
        // The team's own fields on the partner (PART-09) are staff data too.
        customFields: { internal_rating: `${FORBIDDEN_MARKER}-custom-field` },
      },
      {
        id: ids.partnerB,
        contactId: ids.contactB,
        brandId: ids.brand,
        name: `${FORBIDDEN_MARKER}-other-partner`,
        status: "active",
        kind: "referral",
      },
    ]);
    await db.insert(schema.deals).values({
      id: ids.deal,
      pipelineId: ids.pipeline,
      stageId: ids.stageQualified,
      contactId: ids.leadContact,
      companyId: ids.leadCompany,
      ownerId: ids.staff,
      partnerId: ids.partnerA,
      title: "Nordic Retail — CRM rollout",
      valueCentimes: 4_500_000n,
      currency: "USD",
      expectedClose: "2026-12-01",
      // The loss context P-7 names explicitly.
      lostReason: `${FORBIDDEN_MARKER}-lost-reason`,
      objections: `${FORBIDDEN_MARKER}-objections`,
      competitor: `${FORBIDDEN_MARKER}-competitor`,
      // Unconfirmed: the percentage must read as a state, never as 0%.
      partnerPct: "0",
    });
    await db.insert(schema.leads).values({
      id: ids.lead,
      contactId: ids.leadContact,
      companyId: ids.leadCompany,
      brandId: ids.brand,
      partnerId: ids.partnerA,
      ownerId: ids.staff,
      status: "converted",
      qualifiedDealId: ids.deal,
    });
    await db.insert(schema.partnerPayouts).values({
      id: ids.payout,
      partnerId: ids.partnerA,
      dealId: ids.deal,
      amountCentimes: 80_000n,
      currency: "USD",
      paidOn: "2026-07-01",
      reference: "TRF-2026-07",
      // The staff's private column on the payout row.
      notes: `${FORBIDDEN_MARKER}-payout-notes`,
      createdBy: ids.staff,
    });

    const auth = await import("@/modules/portal/auth");
    await db.insert(schema.partnerUsers).values({
      id: ids.partnerUserA,
      partnerId: ids.partnerA,
      email: `${ids.partnerUserA}@partner.test`,
      name: "Alice PartnerA",
    });
    sessionToken = await auth.createPartnerSession(db, ids.partnerUserA);
  });

  afterAll(async () => {
    await db.delete(schema.partnerPayouts).where(eq(schema.partnerPayouts.id, ids.payout));
    await db.delete(schema.leads).where(eq(schema.leads.id, ids.lead));
    await db.delete(schema.deals).where(eq(schema.deals.id, ids.deal));
    await db.delete(schema.partnerUsers).where(eq(schema.partnerUsers.id, ids.partnerUserA));
    await db.delete(schema.partners).where(inArray(schema.partners.id, [ids.partnerA, ids.partnerB]));
    await db.delete(schema.pipelineStages).where(eq(schema.pipelineStages.pipelineId, ids.pipeline));
    await db.delete(schema.pipelines).where(eq(schema.pipelines.id, ids.pipeline));
    await db.delete(schema.companies).where(eq(schema.companies.id, ids.leadCompany));
    await db
      .delete(schema.contacts)
      .where(inArray(schema.contacts.id, [ids.contactA, ids.contactB, ids.leadContact]));
    await db.delete(schema.users).where(eq(schema.users.id, ids.staff));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
    await sql.end({ timeout: 5 });
  });

  // The four tests below read the same five pages of the same fixture, which
  // nothing changes between them, so the pages are rendered once.
  let rendered: Promise<Record<string, string>> | undefined;
  const everyPortalPage = () => (rendered ??= renderEveryPortalPage());

  async function renderEveryPortalPage(): Promise<Record<string, string>> {
    const overview = await import("@/app/portal/(signed-in)/page");
    const referrals = await import("@/app/portal/(signed-in)/referrals/(list)/page");
    const detail = await import("@/app/portal/(signed-in)/referrals/[id]/page");
    const account = await import("@/app/portal/(signed-in)/account/page");
    const earnings = await import("@/app/portal/(signed-in)/earnings/page");
    return {
      overview: await render(overview.default),
      referrals: await render(referrals.default, { searchParams: Promise.resolve({}) }),
      // The detail page pages its payout ledger, so it reads searchParams too.
      detail: await render(detail.default, {
        params: Promise.resolve({ id: ids.lead }),
        searchParams: Promise.resolve({}),
      }),
      account: await render(account.default),
      // The redesign's money screen: every share, value and payout the partner has.
      earnings: await render(earnings.default, { searchParams: Promise.resolve({}) }),
    };
  }

  it("renders the partner's own referral on every screen that should show it", async () => {
    const pages = await everyPortalPage();
    // Proof the fixture reached the pages at all — without this, a blank page
    // would pass every assertion below.
    expect(pages.referrals).toContain("Nordic Retail");
    expect(pages.detail).toContain("Nordic Retail");
    expect(pages.account).toContain("Atlas Freight");
    expect(pages.overview).toContain("Atlas Freight");
    expect(pages.earnings).toContain("Nordic Retail");
  });

  it("never renders anything on the deny list", async () => {
    const pages = await everyPortalPage();
    for (const [name, html] of Object.entries(pages)) {
      expect(html, `${name} leaked a denied value`).not.toContain(FORBIDDEN_MARKER);
    }
  });

  it("never renders a staff email address, or a link into the CRM", async () => {
    const pages = await everyPortalPage();
    for (const [name, html] of Object.entries(pages)) {
      expect(html, `${name} leaked a staff address`).not.toContain("@codefox.ai");
      for (const route of ['href="/deals', 'href="/leads', 'href="/partners', 'href="/contacts']) {
        expect(html, `${name} linked into the CRM`).not.toContain(route);
      }
    }
  });

  it("shows an unconfirmed percentage as a state, never as 0%", async () => {
    const pages = await everyPortalPage();
    expect(pages.detail).toContain("notYetAgreed");
    expect(pages.detail).not.toContain("0%");
  });

  it("shows a referral that is not this partner's as not found", async () => {
    const detail = await import("@/app/portal/(signed-in)/referrals/[id]/page");
    // `notFound()` throws Next's NEXT_HTTP_ERROR_FALLBACK;404 — the same
    // outcome as an id that never existed.
    await expect(
      render(detail.default, { params: Promise.resolve({ id: "lead_someone_elses" }) }),
    ).rejects.toThrow();
  });
});
