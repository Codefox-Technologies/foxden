import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * Instance settings against the real `app_settings` table.
 *
 * Two things here can only be proven with a live table. The first is the
 * migration of the company-match threshold onto the registry: that key already
 * existed, had its own hand-written reader and writer, and three callers (the
 * settings screen, its action, the MCP tool since folded into `set_setting`) that
 * must keep working unchanged — so `getCompanyMatchThreshold` still returning
 * what `setCompanyMatchThreshold` wrote is the assertion that says the swap was
 * a swap and not a rewrite. The second is the currency guard: the whole point of
 * the change is that a workspace can bill in a currency this repository has
 * never heard of, which is not something a fake can demonstrate.
 *
 * No truncation — the settings table is keyed by name and every write here is an
 * upsert on a key this suite owns, so it composes with whatever else has run.
 */
describe("runtime settings", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let reg: typeof import("@/modules/settings/registry");
  let getCompanyMatchThreshold: typeof import("@/modules/contacts/repository").getCompanyMatchThreshold;
  let setCompanyMatchThreshold: typeof import("@/modules/contacts/service").setCompanyMatchThreshold;
  let setTarget: typeof import("@/modules/targets/service").setTarget;
  let createPriceList: typeof import("@/modules/products/service").createPriceList;

  let userId: string;
  const stamp = newId("x").slice(-6);

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    reg = await import("@/modules/settings/registry");
    ({ getCompanyMatchThreshold } = await import("@/modules/contacts/repository"));
    ({ setCompanyMatchThreshold } = await import("@/modules/contacts/service"));
    ({ setTarget } = await import("@/modules/targets/service"));
    ({ createPriceList } = await import("@/modules/products/service"));

    userId = newId("usr");
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@test.local`,
      name: `Settings Admin ${stamp}`,
      role: "admin",
    });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  /**
   * The risky half of this change: the threshold's read and write were both
   * hand-rolled and are now one line each over the registry. Same names, same
   * signatures, same round trip — and the fall-back-on-nonsense rule preserved,
   * because the dedup gate runs on every contact import and a settings row must
   * never be able to stop one.
   */
  it("round-trips the company-match threshold through its original API", async () => {
    // No assertion about the starting value: migration 0055 seeds this row, and
    // `dedup.test.ts` writes it too — the integration files run sequentially
    // against one database (`fileParallelism: false`), so whichever ran first
    // owns whatever is in there now. What this test is about is the round trip.
    await db.transaction((tx) => setCompanyMatchThreshold(tx, 0.85, userId));
    expect(await getCompanyMatchThreshold(db)).toBe(0.85);

    // Overwriting the same key updates in place rather than colliding.
    await db.transaction((tx) => setCompanyMatchThreshold(tx, 0.42, userId));
    expect(await getCompanyMatchThreshold(db)).toBe(0.42);

    // The refusal is the sentence the old writer used, and nothing was stored.
    await expect(
      db.transaction((tx) => setCompanyMatchThreshold(tx, 2, userId)),
    ).rejects.toThrow(/between 0 and 1/i);
    expect(await getCompanyMatchThreshold(db)).toBe(0.42);

    // A hand-edited row falls back rather than throwing on the read path.
    await db.transaction((tx) => reg.setSetting(tx, "company_match_threshold", 0.7, userId));
    // Straight through the driver: the point is a value the registry itself
    // would never write, i.e. a row somebody edited by hand.
    await sql`UPDATE app_settings SET value = 'wildly wrong' WHERE key = 'company_match_threshold'`;
    expect(await getCompanyMatchThreshold(db)).toBe(0.6);
    await db.transaction((tx) => setCompanyMatchThreshold(tx, 0.6, userId));
  });

  it("audits every write to the settings table", async () => {
    await db.transaction((tx) => setCompanyMatchThreshold(tx, 0.55, userId));
    // The action name predates the registry and is deliberately unchanged, so
    // the existing history stays one continuous stream.
    const events = await db
      .select({ entityId: schema.auditEvents.entityId })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.action, "settings.company_match_threshold"));
    expect(events.some((e) => e.entityId === "company_match_threshold")).toBe(true);

    // Continues from the test above, which left 0.6 stored: the row says what
    // the setting read before the write as well as what it holds now.
    const [latest] = await db
      .select({ before: schema.auditEvents.before, after: schema.auditEvents.after })
      .from(schema.auditEvents)
      .where(
        and(
          eq(schema.auditEvents.action, "settings.company_match_threshold"),
          eq(schema.auditEvents.actorUserId, userId),
        ),
      )
      .orderBy(desc(schema.auditEvents.createdAt))
      .limit(1);
    expect(latest).toEqual({ before: { value: "0.6" }, after: { value: "0.55" } });
  });

  /**
   * The reason the registry exists. A South African instance bills in ZAR; until
   * this landed, `["USD","AED"]` was a literal in `src/common/money.ts` and the
   * only way to open a ZAR opportunity was a deploy.
   */
  it("lets a workspace bill in a currency the code has never heard of", async () => {
    // Out of the box: exactly what Codefox had before.
    const before = await reg.getSettings(db);
    expect(before.currencies).toEqual(["USD", "AED"]);
    expect(before.defaultCurrency).toBe("USD");

    // Add, repoint, then drop — the order the refusals below insist on.
    await db.transaction((tx) => reg.setSetting(tx, "currencies", "usd, aed, zar", userId));
    expect((await reg.getSettings(db)).currencies).toEqual(["USD", "AED", "ZAR"]);

    await db.transaction((tx) => reg.setSetting(tx, "default_currency", "zar", userId));
    await db.transaction((tx) => reg.setSetting(tx, "currencies", "ZAR", userId));

    const after = await reg.getSettings(db);
    expect(after.currencies).toEqual(["ZAR"]);
    expect(after.defaultCurrency).toBe("ZAR");

    // And the guard every write path shares now answers in ZAR.
    expect(await reg.resolveCurrency(db, undefined)).toBe("ZAR");
    await expect(reg.resolveCurrency(db, "USD")).rejects.toThrow(/not one of this workspace/i);
  });

  it("refuses a currency list that drops the current default", async () => {
    // Continues from the test above: the instance is ZAR-only.
    await expect(
      db.transaction((tx) => reg.setSetting(tx, "currencies", "GBP", userId)),
    ).rejects.toThrow(/ZAR is the default currency/i);
    // Refused means unchanged, not half-written.
    expect((await reg.getSettings(db)).currencies).toEqual(["ZAR"]);

    await expect(
      db.transaction((tx) => reg.setSetting(tx, "default_currency", "GBP", userId)),
    ).rejects.toThrow(/GBP is not one of this workspace's currencies/i);

    await expect(
      db.transaction((tx) => reg.setSetting(tx, "not_a_setting", "x", userId)),
    ).rejects.toThrow(/not a workspace setting/i);
  });

  /**
   * The configured list reaches an actual write path, not just the settings
   * screen. `setTarget` is the cheapest one to prove it on — no pipeline, no
   * contact, one row — and it used to carry the same `z.enum(["USD","AED"])`.
   */
  it("applies the configured currencies to a real write", async () => {
    // Still ZAR-only from above. Omitting the currency takes the instance default.
    const first = await db.transaction((tx) =>
      setTarget(tx, {
        ownerId: userId,
        period: "month",
        periodStart: "2026-09-14",
        targetValueCentimes: "25000000",
      }),
    );
    const [stored] = await db
      .select({ currency: schema.salesTargets.currency })
      .from(schema.salesTargets)
      .where(eq(schema.salesTargets.id, first.targetId));
    expect(stored?.currency).toBe("ZAR");

    // A code this instance does not bill in is refused by name — the invariant
    // the compile-time enum used to carry, now applied to a runtime list.
    await expect(
      db.transaction((tx) =>
        setTarget(tx, {
          ownerId: userId,
          period: "month",
          periodStart: "2026-09-14",
          targetValueCentimes: "25000000",
          currency: "USD",
        }),
      ),
    ).rejects.toThrow(/USD is not one of this workspace's currencies/i);

    // Put the instance back the way an unconfigured one behaves, so a later
    // suite reading these keys is not surprised by this one's leftovers.
    await db.transaction((tx) => reg.setSetting(tx, "currencies", "ZAR,USD,AED", userId));
    await db.transaction((tx) => reg.setSetting(tx, "default_currency", "USD", userId));
    await db.transaction((tx) => reg.setSetting(tx, "currencies", "USD,AED", userId));
    expect(await reg.getSettings(db)).toMatchObject({
      currencies: ["USD", "AED"],
      defaultCurrency: "USD",
    });
  });

  /**
   * The catalogue was the one money write that never asked. `createPriceList`
   * shape-checked the code and inserted, so an instance billing only in ZAR
   * could carry a USD price list — and `createQuote` copies `list.currency`
   * straight onto the quote, which is the document a customer reads.
   */
  it("refuses a price list in a currency the workspace does not bill in", async () => {
    await expect(
      db.transaction((tx) =>
        createPriceList(tx, { name: `Off-list ${stamp}`, currency: "JPY" }, userId),
      ),
    ).rejects.toThrow(/JPY is not one of this workspace's currencies/i);

    // And a code this repository has never heard of, once the workspace says so
    // — the same proof the currency test above makes for a deal, on the one
    // money write that used to bypass the list entirely.
    await db.transaction((tx) => reg.setSetting(tx, "currencies", "USD,AED,ZAR", userId));
    const { priceListId } = await db.transaction((tx) =>
      createPriceList(tx, { name: `On-list ${stamp}`, currency: "ZAR" }, userId),
    );
    const [stored] = await db
      .select({ currency: schema.priceLists.currency })
      .from(schema.priceLists)
      .where(eq(schema.priceLists.id, priceListId));
    expect(stored?.currency).toBe("ZAR");

    // Put the list back, same housekeeping as the test above.
    await db.transaction((tx) => reg.setSetting(tx, "currencies", "USD,AED", userId));
  });

  it("lists every setting for the MCP read tool", async () => {
    const rows = await reg.listSettings(db);
    expect(rows.filter((r) => !r.variable).map((r) => r.key).sort()).toEqual([
      "brand_kit_auto_scrape",
      "brandfetch_client_id",
      "calendar_lead_status",
      "calendar_lead_status_cap",
      "calendar_lead_status_from",
      "client_documents_in",
      "client_spaces_for",
      "closed_on_board_days",
      "company_match_threshold",
      "company_sizes",
      "company_website_from_email",
      "confidential_documents_visible_to",
      "connected_call_seconds",
      "contact_photo_auto_scrape",
      "copilot",
      "corsac_view_push",
      "corsac_view_push_unowned",
      "coverage_bands",
      "currencies",
      "date_format",
      "deal_moved_days",
      "deal_stage_age_shown_days",
      "deal_stuck_days",
      "deal_warmth_bands",
      "deal_warmth_score",
      "default_currency",
      "default_dashboard",
      "default_pipeline",
      "delivery_owner",
      "discovery_meeting_title",
      "document_open_email",
      "document_view_windows",
      "engagement_bands",
      "engagement_quiet_days",
      "engagement_score",
      "expected_commission_pct",
      "file_documents_in_library",
      "first_response_business_days",
      "fiscal_year_start_month",
      "gravatar_photos",
      "hidden_columns",
      "hidden_fields",
      "lead_noun",
      "lead_sources",
      "lead_stage_labels",
      "logo_dev_key",
      "meeting_length_minutes",
      "meeting_not_recorded_hours",
      "missed_call_blocklist",
      "new_lead_alert_sources",
      "new_lead_alerts",
      "opportunity_noun",
      "outbound_agent_post_formats",
      "outreach_channels",
      "outreach_credit_days",
      "overview_cards_config",
      "overview_cards_off",
      "overview_cards_order",
      "pages_off",
      "paper_fields",
      "paper_stale_days",
      "paper_subject_from_calls",
      "paper_templates",
      "partner_commission_pool_pct",
      "partner_lead_alerts",
      "partner_lead_form",
      "partner_noun",
      "partner_pool_split",
      "partner_terms_note",
      "portal_closing_soon_days",
      "portal_show_deal_value",
      "portal_stalled_days",
      "portal_step_words",
      "prediction_model",
      "prediction_temperature",
      "prospect_ready_when",
      "quote_layout",
      "quote_numbering",
      "quote_seller_details",
      "quote_tax_label",
      "quote_tax_pct",
      "rebook_overdue_days",
      "record_layout",
      "referral_alert_email",
      "referral_period_months",
      "reply_task_sources",
      "report_tabs_off",
      "required_fields",
      "task_reminder_minutes",
      "win_rate_good_pct",
      "winback_due_days",
      "winback_trend_months",
    ]);
    expect(rows.find((r) => r.key === "currencies")?.value).toEqual(["USD", "AED"]);
  });

  /**
   * The settings that live on the box are listed beside the workspace ones and
   * marked, because an agent asked "how is this instance configured" needs one
   * answer rather than three rows and a silence about the timezone.
   */
  it("reports the environment-backed settings with the variable to set", async () => {
    const rows = await reg.listSettings(db);
    // The box's keys; the clock's are stored on the instance where the box is silent.
    const env = rows.filter((r) => r.variable);
    expect(env.map((r) => r.key)).toEqual([
      "business_timezone",
      "business_week",
      "business_hours",
      "business_holidays",
      "business_week_start",
      "phone_region",
      "allowed_email_domains",
      "disabled_modules",
    ]);
    expect(env.every((r) => (r.variable ?? "").length > 0)).toBe(true);
    // Every row carries enough to be set without reading the source.
    expect(rows.every((r) => r.accepts.length > 20 && r.type.length > 0)).toBe(true);
  });
});
