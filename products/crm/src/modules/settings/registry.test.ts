import { afterEach, describe, expect, it, vi } from "vitest";
import type { DbOrTx } from "@/db/client";
import { getTemplate } from "@/modules/integrations/corsac/client";
import {
  ENVIRONMENT_SETTING_KEYS,
  getSettings,
  intakeLeadSource,
  leadSourceRowsRefusal,
  listSettings,
  offeredOption,
  resolveCurrency,
  resolveLeadSource,
  refuseUnreadableTemplates,
  RETIRED_SETTING_KEYS,
  SETTING_KEYS,
  savedLeadSources,
  setSetting,
  SettingsError,
} from "./registry";

// Saving a paper setting asks Corsac about the templates it names; nothing else here reaches Corsac.
vi.mock("@/modules/integrations/corsac/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/integrations/corsac/client")>()),
  getTemplate: vi.fn(async () => ({ ok: false, reason: "not_configured" })),
  whoAmI: vi.fn(async () => ({ ok: false, reason: "not_configured" })),
}));

/**
 * The registry's whole job is to be un-crashable on the read side and loud on
 * the write side. These cover the read side and the pure validation; the write
 * path (upsert + audit + the cross-field refusals against a real row) is proven
 * against a real table in `tests/integration/runtime-settings.test.ts`.
 */

/**
 * `getSettings` issues exactly one query — `db.select({...}).from(appSettings)`
 * — and awaits it, so a fake needs nothing more than a thenable `.from()`.
 * Cheaper and more honest than a mocked drizzle: if the read ever grows a
 * `.where()` this stops compiling, which is the reminder we want.
 */
const dbWith = (rows: Array<{ key: string; value: string }>): DbOrTx =>
  ({ select: () => ({ from: () => Promise.resolve(rows) }) }) as unknown as DbOrTx;

describe("settings registry — reads", () => {
  it("gives an unconfigured instance the code defaults", async () => {
    const s = await getSettings(dbWith([]));
    expect(s).toEqual({
      companyMatchThreshold: 0.6,
      currencies: ["USD"],
      defaultCurrency: "USD",
      leadSources: ["website", "referral", "linkedin", "event", "outbound", "other"],
      companySizes: ["micro_sme", "sme", "mid_market", "enterprise", "large_enterprise"],
      portalShowDealValue: true,
      hiddenColumns: [],
      hiddenFields: [],
      requiredFields: [],
      leadStageLabels: [],
      leadNoun: ["Lead", "Leads"],
      opportunityNoun: ["Opportunity", "Opportunities"],
      partnerNoun: ["Partner", "Partners"],
      missedCallBlocklist: [],
      partnerLeadForm: "",
      referralAlertEmail: "",
      paperTemplates: [],
      paperFields: [],
      paperSubjectFromCalls: false,
      calendarLeadStatus: false,
      calendarLeadStatusFrom: "",
      calendarLeadStatusCap: 25,
      discoveryMeetingTitle: "",
      corsacViewPush: false,
      corsacViewPushUnowned: "",
      documentOpenEmail: [],
      deliveryOwner: "",
      defaultPipeline: "",
      quoteTaxPct: "0",
      quoteTaxLabel: "VAT",
      fiscalYearStartMonth: 1,
      dateFormat: "DD/MM/YYYY",
      quoteSellerDetails: "",
      quoteNumbering: { scope: "across_all", prefix: "" },
      quoteLayout: { columns: ["quantity", "unitPrice", "discount"], sections: ["lines", "notes", "terms"], terms: "" },
      brandKitAutoScrape: true,
      contactPhotoAutoScrape: false,
      companyWebsiteFromEmail: true,
      gravatarPhotos: false,
      brandfetchClientId: "",
      logoDevKey: "",
      partnerCommissionPoolPct: 0,
      referralPeriodMonths: 12,
      partnerTermsNote: "",
      partnerPoolSplit: "partner",
      prospectReadyWhen: "either",
      defaultDashboard: "",
      pagesOff: [],
      copilot: true,
      outreachChannels: ["calls", "emails"],
      overviewCardsOff: ["outreachAttempts", "connectRate", "talkTime", "avgCall", "linkedin", "pipelineMovement", "commitments"],
      overviewCardsOrder: ["callTargets", "pipelineNow", "closeDates", "leadsToDate", "outreach", "meetings", "leadProgress", "pipelineMovement", "commitments"],
      overviewCardsConfig: "{}",
      reportTabsOff: [],
      recordLayout: [],
      newLeadAlerts: true,
      replyTaskSources: ["website", "referral"],
      firstResponseBusinessDays: 1,
      newLeadAlertSources: ["website", "referral"],
      partnerLeadAlerts: "admins",
      expectedCommissionPct: null,
      coverageBands: "50-100",
      connectedCallSeconds: 30,
      meetingNotRecordedHours: 4,
      rebookOverdueDays: 14,
      taskReminderMinutes: [60, 15],
      dealWarmthBands: { cold: 30, warm: 60 },
      dealStuckDays: 30,
      dealMovedDays: 7,
      dealWarmthScore: { recency: 70, fadeDays: 7, frequency: 30, touches: 6 },
      dealStageAgeShownDays: 5,
      winbackDueDays: 14,
      winbackTrendMonths: 12,
      closedOnBoardDays: 30,
      engagementBands: { warm: 30, hot: 60 },
      engagementQuietDays: 30,
      engagementScore: { recency: 60, halfLifeDays: 14, volume: 30, twoWay: 10 },
      predictionModel: "fast",
      predictionTemperature: 0.2,
      portalClosingSoonDays: 60,
      portalStalledDays: 30,
      portalStepWords: [],
      outreachCreditDays: 30,
      meetingLengthMinutes: { short: 15, long: 45 },
      winRateGoodPct: 50,
      documentViewWindows: { callMinutes: 30, signHours: 24, days: 30 },
      paperStaleDays: 14,
      outboundAgentPostFormats: { nightly: "", readout: "", presit: "" },
      confidentialDocumentsVisibleTo: "admins",
      clientDocumentsIn: "fennec",
      clientSpacesFor: "first_opportunity",
      fileDocumentsInLibrary: false,
    });
  });

  it("reads what was configured", async () => {
    const s = await getSettings(
      dbWith([
        { key: "company_match_threshold", value: "0.85" },
        { key: "currencies", value: "ZAR,GBP" },
        { key: "default_currency", value: "ZAR" },
        { key: "lead_sources", value: "referral,trade_show" },
        { key: "company_sizes", value: "small,large" },
        { key: "hidden_columns", value: "leads.jobTitle,contacts.source" },
        { key: "lead_stage_labels", value: "discovery_booked=Site survey booked" },
        { key: "lead_noun", value: "Enquiry,Enquiries" },
      ]),
    );
    expect(s).toEqual({
      companyMatchThreshold: 0.85,
      currencies: ["ZAR", "GBP"],
      defaultCurrency: "ZAR",
      leadSources: ["referral", "trade_show"],
      companySizes: ["small", "large"],
      portalShowDealValue: true,
      hiddenColumns: ["leads.jobTitle", "contacts.source"],
      hiddenFields: [],
      requiredFields: [],
      leadStageLabels: ["discovery_booked=Site survey booked"],
      leadNoun: ["Enquiry", "Enquiries"],
      opportunityNoun: ["Opportunity", "Opportunities"],
      partnerNoun: ["Partner", "Partners"],
      missedCallBlocklist: [],
      partnerLeadForm: "",
      referralAlertEmail: "",
      paperTemplates: [],
      paperFields: [],
      paperSubjectFromCalls: false,
      calendarLeadStatus: false,
      calendarLeadStatusFrom: "",
      calendarLeadStatusCap: 25,
      discoveryMeetingTitle: "",
      corsacViewPush: false,
      corsacViewPushUnowned: "",
      documentOpenEmail: [],
      deliveryOwner: "",
      defaultPipeline: "",
      quoteTaxPct: "0",
      quoteTaxLabel: "VAT",
      fiscalYearStartMonth: 1,
      dateFormat: "DD/MM/YYYY",
      quoteSellerDetails: "",
      quoteNumbering: { scope: "across_all", prefix: "" },
      quoteLayout: { columns: ["quantity", "unitPrice", "discount"], sections: ["lines", "notes", "terms"], terms: "" },
      brandKitAutoScrape: true,
      contactPhotoAutoScrape: false,
      companyWebsiteFromEmail: true,
      gravatarPhotos: false,
      brandfetchClientId: "",
      logoDevKey: "",
      partnerCommissionPoolPct: 0,
      referralPeriodMonths: 12,
      partnerTermsNote: "",
      partnerPoolSplit: "partner",
      prospectReadyWhen: "either",
      defaultDashboard: "",
      pagesOff: [],
      copilot: true,
      outreachChannels: ["calls", "emails"],
      overviewCardsOff: ["outreachAttempts", "connectRate", "talkTime", "avgCall", "linkedin", "pipelineMovement", "commitments"],
      overviewCardsOrder: ["callTargets", "pipelineNow", "closeDates", "leadsToDate", "outreach", "meetings", "leadProgress", "pipelineMovement", "commitments"],
      overviewCardsConfig: "{}",
      reportTabsOff: [],
      recordLayout: [],
      newLeadAlerts: true,
      replyTaskSources: ["website", "referral"],
      firstResponseBusinessDays: 1,
      newLeadAlertSources: ["website", "referral"],
      partnerLeadAlerts: "admins",
      expectedCommissionPct: null,
      coverageBands: "50-100",
      connectedCallSeconds: 30,
      meetingNotRecordedHours: 4,
      rebookOverdueDays: 14,
      taskReminderMinutes: [60, 15],
      dealWarmthBands: { cold: 30, warm: 60 },
      dealStuckDays: 30,
      dealMovedDays: 7,
      dealWarmthScore: { recency: 70, fadeDays: 7, frequency: 30, touches: 6 },
      dealStageAgeShownDays: 5,
      winbackDueDays: 14,
      winbackTrendMonths: 12,
      closedOnBoardDays: 30,
      engagementBands: { warm: 30, hot: 60 },
      engagementQuietDays: 30,
      engagementScore: { recency: 60, halfLifeDays: 14, volume: 30, twoWay: 10 },
      predictionModel: "fast",
      predictionTemperature: 0.2,
      portalClosingSoonDays: 60,
      portalStalledDays: 30,
      portalStepWords: [],
      outreachCreditDays: 30,
      meetingLengthMinutes: { short: 15, long: 45 },
      winRateGoodPct: 50,
      documentViewWindows: { callMinutes: 30, signHours: 24, days: 30 },
      paperStaleDays: 14,
      outboundAgentPostFormats: { nightly: "", readout: "", presit: "" },
      confidentialDocumentsVisibleTo: "admins",
      clientDocumentsIn: "fennec",
      clientSpacesFor: "first_opportunity",
      fileDocumentsInLibrary: false,
    });
  });

  it("falls back per key on a stored value that no longer parses", async () => {
    // A hand-edited row must not be able to take a page down — the same
    // guarantee `getCompanyMatchThreshold` gave before the registry existed.
    const s = await getSettings(
      dbWith([
        { key: "company_match_threshold", value: "not a number" },
        { key: "currencies", value: "" },
      ]),
    );
    expect(s.companyMatchThreshold).toBe(0.6);
    expect(s.currencies).toEqual(["USD"]);
    // One bad row does not poison the others.
    const mixed = await getSettings(
      dbWith([
        { key: "company_match_threshold", value: "7" },
        { key: "currencies", value: "ZAR" },
        { key: "default_currency", value: "ZAR" },
      ]),
    );
    expect(mixed.companyMatchThreshold).toBe(0.6);
    expect(mixed.currencies).toEqual(["ZAR"]);
  });

  it("repairs a default that is not on the configured list", async () => {
    // Only reachable by editing the table by hand — `setSetting` refuses to
    // create this state. Falling back to the code default would name USD, which
    // this instance does not bill in; the first configured code is the honest
    // answer.
    const s = await getSettings(
      dbWith([
        { key: "currencies", value: "ZAR,GBP" },
        { key: "default_currency", value: "USD" },
      ]),
    );
    expect(s.defaultCurrency).toBe("ZAR");
  });

  /**
   * `list_settings` exists so an agent can discover what to send. It answers
   * with a `type`, a current `value` and a `default` — and all three have to
   * agree, or the tool is telling the caller two different things at once.
   *
   * They did not. `lead_stage_labels` shipped as a `Record<slug, label>`, which
   * `serialize` turned into a string for `value` while `default` came straight
   * off the entry's fallback as `{}` — under `type: "string"`. Found by reading
   * the tool's own output against production after the deploy, not by any test,
   * because `writable()` casts the fallback and the cast hid it.
   */
  it("reports a value and a default in the shape its own type advertises", async () => {
    const rows = await listSettings(dbWith([]));
    const shapeOf = (v: unknown) =>
      Array.isArray(v) ? "string[]" : typeof v === "number" ? "number" : typeof v === "boolean" ? "boolean" : typeof v === "string" ? "string" : `OBJECT(${JSON.stringify(v)})`;
    // The one number that may be unset (Corwin): no rate until somebody sets one.
    const unset = new Set(["expected_commission_pct"]);
    for (const row of rows.map((r) => (unset.has(r.key) ? { ...r, value: r.value ?? 0, default: r.default ?? 0 } : r))) {
      expect(shapeOf(row.value), `${row.key}.value`).toBe(row.type);
      expect(shapeOf(row.default), `${row.key}.default`).toBe(row.type);
    }
  });

  it("lists every key with its label and value", async () => {
    const rows = await listSettings(dbWith([]));
    expect(rows.filter((r) => !r.variable).map((r) => r.key)).toEqual([
      "company_match_threshold",
      "currencies",
      "default_currency",
      "lead_sources",
      "company_sizes",
      "portal_show_deal_value",
      "hidden_columns",
      "hidden_fields",
      "required_fields",
      "lead_stage_labels",
      "lead_noun",
      "opportunity_noun",
      "partner_noun",
      "missed_call_blocklist",
      "partner_lead_form",
      "referral_alert_email",
      "paper_templates",
      "paper_fields",
      "paper_subject_from_calls",
      "calendar_lead_status",
      "calendar_lead_status_from",
      "calendar_lead_status_cap",
      "discovery_meeting_title",
      "corsac_view_push",
      "corsac_view_push_unowned",
      "document_open_email",
      "delivery_owner",
      "default_pipeline",
      "quote_tax_pct",
      "quote_tax_label",
      "fiscal_year_start_month",
      "date_format",
      "quote_seller_details",
      "quote_numbering",
      "quote_layout",
      "contact_photo_auto_scrape",
      "brand_kit_auto_scrape",
      "company_website_from_email",
      "gravatar_photos",
      "brandfetch_client_id",
      "logo_dev_key",
      "partner_commission_pool_pct",
      "referral_period_months",
      "partner_terms_note",
      "partner_pool_split",
      "prospect_ready_when",
      "default_dashboard",
      "pages_off",
      "copilot",
      "outreach_channels",
      "overview_cards_off",
      "overview_cards_order",
      "overview_cards_config",
      "report_tabs_off",
      "record_layout",
      "new_lead_alerts",
      "reply_task_sources",
      "first_response_business_days",
      "new_lead_alert_sources",
      "partner_lead_alerts",
      "expected_commission_pct",
      "coverage_bands",
      "connected_call_seconds",
      "meeting_not_recorded_hours",
      "rebook_overdue_days",
      "task_reminder_minutes",
      "deal_warmth_bands",
      "deal_stuck_days",
      "deal_moved_days",
      "deal_warmth_score",
      "deal_stage_age_shown_days",
      "winback_due_days",
      "winback_trend_months",
      "closed_on_board_days",
      "engagement_bands",
      "engagement_quiet_days",
      "engagement_score",
      "prediction_model",
      "prediction_temperature",
      "portal_closing_soon_days",
      "portal_stalled_days",
      "portal_step_words",
      "outreach_credit_days",
      "meeting_length_minutes",
      "win_rate_good_pct",
      "document_view_windows",
      "paper_stale_days",
      "outbound_agent_post_formats",
      "confidential_documents_visible_to",
      "client_documents_in",
      "client_spaces_for",
      "file_documents_in_library",
    ]);
    expect(rows.every((r) => r.label.length > 0)).toBe(true);
  });

  /**
   * The point of the extra fields: an agent told to configure an instance has
   * to be able to discover the rules, not guess them. A row without `accepts`
   * is a knob somebody has to read the source to set.
   */
  it("describes every setting well enough to set it without reading the code", async () => {
    const rows = await listSettings(dbWith([]));
    for (const row of rows) {
      expect(row.accepts.length, `${row.key} has no accepts sentence`).toBeGreaterThan(20);
      expect(["number", "boolean", "string", "string[]"]).toContain(row.type);
      expect(row.default, `${row.key} has no default`).toBeDefined();
    }
  });

  // `default` is the code fallback, and for these five a fresh install stores
  // its own row (scripts/bootstrap.mjs) — a pool of 0, a blank condition. A
  // rule naming Codefox's own pool or its condition as "the default" was untrue on
  // every instance but one.
  it("names no default in the rules of a key a fresh install stores", async () => {
    const rows = await listSettings(dbWith([]));
    for (const key of ["lead_sources", "currencies", "default_currency", "partner_commission_pool_pct", "partner_terms_note"]) {
      expect(rows.find((r) => r.key === key)?.accepts, key).not.toMatch(/the default is|Default \d/);
    }
  });

  // Nothing that converts a lead reads it: the convert form preselects the
  // first pipeline and qualify_lead names one. The rules said otherwise.
  it("says what the default pipeline decides, and that conversion is not one of them", async () => {
    const row = (await listSettings(dbWith([]))).find((r) => r.key === "default_pipeline");
    expect(row?.accepts).not.toMatch(/the pipeline a converted lead lands in/);
    expect(row?.accepts).toMatch(/It does not decide where a converted lead lands/);
    expect(row?.accepts).toMatch(/every new lead, partnership lead and partner is filed under/);
  });

  it("reports the settings that live on the box, with the variable to set", async () => {
    // The working week, hours and holidays are the workspace's unless the box sets them (Corwin).
    expect((await listSettings(dbWith([]))).filter((r) => r.key.startsWith("business_") && r.source === "workspace").map((r) => r.key))
      .toEqual(["business_week", "business_hours", "business_holidays", "business_week_start"]);
    vi.stubEnv("BUSINESS_WEEK", "mon-fri");
    vi.stubEnv("BUSINESS_HOURS", "09:00-18:00");
    vi.stubEnv("BUSINESS_HOLIDAYS", "2026-12-25");
    const rows = await listSettings(dbWith([]));
    vi.unstubAllEnvs();
    const env = rows.filter((r) => r.source === "environment");
    expect(env.map((r) => r.key)).toEqual([
      "business_timezone",
      "business_week",
      "business_hours",
      "business_holidays",
      "phone_region",
      "allowed_email_domains",
      "disabled_modules",
    ]);
    // Naming the variable is the whole reason these are listed at all.
    expect(env.map((r) => r.variable)).toEqual([
      "BUSINESS_TIMEZONE",
      "BUSINESS_WEEK",
      "BUSINESS_HOURS",
      "BUSINESS_HOLIDAYS",
      "PHONE_REGION",
      "ALLOWED_EMAIL_DOMAINS",
      "DISABLED_MODULES",
    ]);
    // And the sign-in domains default to nobody, not to the vendor's own
    // domain (FNC-95) — and the rules say what blank means, because blank is
    // what a new instance has until somebody names theirs: nobody joins by
    // domain, while the people the instance knows still sign in.
    const domains = env.find((r) => r.key === "allowed_email_domains");
    expect(domains?.default).toEqual([]);
    expect(domains?.accepts).toMatch(/Blank admits nobody by domain; invited people, existing members and the first owner/);
    expect(domains?.accepts).toMatch(/Public mail domains/);
    expect(domains?.accepts).not.toMatch(/codefox\.ai/);
    // Off the listed domains Google admits a known person only from an account
    // Google answers for (`googleOwnsAddress`), not "at any address"; and under
    // Codefox Admin nobody joins by domain at all, while the list still sorts mail.
    expect(domains?.accepts).toMatch(/only from a Google Workspace account or a Gmail address/);
    expect(domains?.accepts).not.toMatch(/any address/);
    expect(domains?.accepts).toMatch(/While CODEFOX_AUTH_ISSUER is set nobody joins by domain/);
    // The hours also time the morning task digest (`morningDigestClock`), so an
    // agent planning an hours change from this row learns the digest moves too.
    expect(env.find((r) => r.key === "business_hours")?.accepts).toMatch(
      /morning task digest goes out \(an hour before the start/,
    );
  });

  // `foxden init` writes the admin's own domain, gmail.com for a Gmail owner.
  // Dropped from the value, so `list_settings` says why it is missing.
  it("names a listed public mail domain it ignores", async () => {
    vi.stubEnv("ALLOWED_EMAIL_DOMAINS", "gmail.com, acme.com");
    try {
      const domains = (await listSettings(dbWith([]))).find((r) => r.key === "allowed_email_domains");
      expect(domains?.value).toEqual(["acme.com"]);
      expect(domains?.accepts).toMatch(/Listed but ignored on this instance: gmail\.com\.$/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // `set_setting`'s key enum is built from the constant. A key the rows have
  // and the enum lacks is refused by the schema with a list of other keys,
  // never reaching the sentence that names the variable to set.
  it("offers set_setting exactly the environment keys it lists", async () => {
    const rows = await listSettings(dbWith([]));
    expect(rows.filter((r) => r.variable).map((r) => r.key)).toEqual([...ENVIRONMENT_SETTING_KEYS]);
  });
});

describe("settings registry — unknown keys", () => {
  const db = dbWith([]);

  // C5: the report thresholds, each set on its card.
  it("refuses a report threshold out of range, in a sentence", async () => {
    const tx = db as never;
    await expect(setSetting(tx, "meeting_length_minutes", "45-15", "usr_1")).rejects.toThrow(/two lengths in minutes like 15-45/);
    await expect(setSetting(tx, "win_rate_good_pct", "120", "usr_1")).rejects.toThrow(/whole number of percent from 1 to 100/);
    await expect(setSetting(tx, "outreach_credit_days", "0", "usr_1")).rejects.toThrow(/whole number of days from 1 to 365/);
  });

  it("refuses a key that is not a setting, including one off Object.prototype", async () => {
    const tx = db as never;
    for (const key of ["nonsense", "constructor", "toString", "__proto__"]) {
      await expect(setSetting(tx, key, "x", "usr_1")).rejects.toThrow(SettingsError);
      await expect(setSetting(tx, key, "x", "usr_1")).rejects.toThrow(/is not a workspace setting/);
    }
  });

  // A real setting this path cannot write is a different answer from an
  // unknown one: it names the variable instead of the three keys it can.
  it("tells a caller how to change a setting that lives on the box", async () => {
    const tx = db as never;
    await expect(setSetting(tx, "business_timezone", "Africa/Johannesburg", "usr_1")).rejects.toThrow(
      /BUSINESS_TIMEZONE/,
    );
    await expect(setSetting(tx, "disabled_modules", "partners", "usr_1")).rejects.toThrow(
      /set on the box, not in the workspace/,
    );
    // The working week, hours and holidays are the workspace's, unless the box sets them (Corwin).
    vi.stubEnv("BUSINESS_HOLIDAYS", "2026-12-25");
    try {
      await expect(setSetting(tx, "business_holidays", "2026-12-02", "usr_1")).rejects.toThrow(/set on the box \(BUSINESS_HOLIDAYS\)/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // A connected MCP client may still send a key set_setting took before 0142.
  it("says where a retired setting went, and writes nothing", async () => {
    const tx = db as never;
    await expect(setSetting(tx, "document_kinds", "profile, other", "usr_1")).rejects.toThrow(
      /no longer a setting.*set_picklist_option.*list document_kind\./,
    );
    await expect(setSetting(tx, "decision_topics", "price", "usr_1")).rejects.toThrow(
      /no longer a setting.*set_picklist_option.*list decision_topic\./,
    );
    expect(RETIRED_SETTING_KEYS.filter((key) => (SETTING_KEYS as readonly string[]).includes(key))).toEqual([]);
  });
});

describe("settings registry — the currency guard", () => {
  const db = dbWith([
    { key: "currencies", value: "ZAR,GBP" },
    { key: "default_currency", value: "ZAR" },
  ]);

  it("takes the instance default when nothing is asked for", async () => {
    expect(await resolveCurrency(db, undefined)).toBe("ZAR");
    expect(await resolveCurrency(db, null)).toBe("ZAR");
    expect(await resolveCurrency(db, "  ")).toBe("ZAR");
  });

  it("accepts a configured code, however it was typed", async () => {
    expect(await resolveCurrency(db, "gbp")).toBe("GBP");
    expect(await resolveCurrency(db, " ZAR ")).toBe("ZAR");
  });

  it("refuses an unconfigured code by name, in a sentence", async () => {
    await expect(resolveCurrency(db, "USD")).rejects.toThrow(SettingsError);
    await expect(resolveCurrency(db, "USD")).rejects.toThrow(
      /USD is not one of this workspace's currencies \(ZAR, GBP\)/,
    );
  });

  /**
   * Removing a currency from Settings must not strand the records already in
   * it. The deal edit form posts the deal's own currency back on every save, so
   * refusing it here would make an old USD deal permanently uneditable — and a
   * blank input on an update means "leave it alone", not "reset to the default".
   */
  it("always accepts the code a record already carries", async () => {
    expect(await resolveCurrency(db, "USD", "USD")).toBe("USD");
    expect(await resolveCurrency(db, "usd", "USD")).toBe("USD");
    // A different unconfigured code is still refused.
    await expect(resolveCurrency(db, "EUR", "USD")).rejects.toThrow(SettingsError);
  });

  it("treats a blank input as unchanged when the record has a code", async () => {
    expect(await resolveCurrency(db, "", "USD")).toBe("USD");
    expect(await resolveCurrency(db, "   ", "GBP")).toBe("GBP");
    // …and only falls back to the workspace default when there is nothing to keep.
    expect(await resolveCurrency(db, "")).toBe("ZAR");
  });
});

/**
 * `setSetting` writes through the caller's transaction: one upsert into
 * `app_settings` and one audit row. The fake records both, which is enough to
 * assert the normalization that reaches the column — the round trip through the
 * real table is the integration test's job.
 */
const txWith = (rows: Array<{ key: string; value: string }>) => {
  const written: Array<Record<string, unknown>> = [];
  const tx = {
    select: () => ({ from: () => Promise.resolve(rows) }),
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        written.push(v);
        return Object.assign(Promise.resolve(), {
          onConflictDoUpdate: () => Promise.resolve(),
        });
      },
    }),
    // Saving lead sources clears migration 0149's mark.
    delete: () => ({ where: () => Promise.resolve() }),
    // Saving outreach_channels writes the channel list's roles (PROC-13); tests/integration/option-lists.test.ts reads them.
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  } as unknown as DbOrTx;
  return { tx, written };
};

describe("settings registry — writes", () => {
  const configured = [
    { key: "currencies", value: "USD,AED" },
    { key: "default_currency", value: "USD" },
  ];

  // Corwin, (Decision 7): blank until set, and blank again when an admin clears it.
  it("keeps the expected commission blank until a rate is set, and clears it on a blank", async () => {
    expect((await getSettings(dbWith([{ key: "expected_commission_pct", value: "12" }]))).expectedCommissionPct).toBe(12);
    expect((await getSettings(dbWith([{ key: "expected_commission_pct", value: "" }]))).expectedCommissionPct).toBeNull();
    const a = txWith([]);
    await setSetting(a.tx, "expected_commission_pct", " ", "usr_1");
    expect(a.written[0]).toMatchObject({ key: "expected_commission_pct", value: "" });
    await expect(setSetting(a.tx, "expected_commission_pct", "101", "usr_1")).rejects.toThrow(/from 0 to 100/);
  });

  it("uppercases, de-duplicates and keeps the order given", async () => {
    const { tx, written } = txWith(configured);
    await setSetting(tx, "currencies", " usd , aed,USD, zar ", "usr_1");
    expect(written[0]).toMatchObject({ key: "currencies", value: "USD,AED,ZAR" });
    // The audit row rides in the same transaction, naming what was stored.
    expect(written[1]).toMatchObject({
      action: "settings.currencies",
      entityType: "app_settings",
      entityId: "currencies",
    });
  });

  // The row alone has to say what changed: a configuration write that records
  // only where it landed cannot be read back as a change, or put back.
  it("audits what the setting read before the write, in the form it is stored", async () => {
    const { tx, written } = txWith(configured);
    await setSetting(tx, "currencies", "usd, aed, zar", "usr_1");
    expect(written[1]).toMatchObject({ before: { value: "USD,AED" }, after: { value: "USD,AED,ZAR" } });

    // A key with no row was reading its code default, so that is its before.
    const fresh = txWith(configured);
    await setSetting(fresh.tx, "fiscal_year_start_month", 3, "usr_1");
    expect(fresh.written[1]).toMatchObject({ before: { value: "1" }, after: { value: "3" } });
  });

  it("refuses a code that is not three letters, quoting what was typed", async () => {
    const { tx } = txWith(configured);
    await expect(setSetting(tx, "currencies", "USD, Dollars", "usr_1")).rejects.toThrow(
      /“Dollars” is not a currency code/,
    );
  });

  it("refuses an empty list and an over-long one", async () => {
    const { tx } = txWith(configured);
    await expect(setSetting(tx, "currencies", "  ", "usr_1")).rejects.toThrow(
      /at least one currency/i,
    );
    const eleven = "AAA,BBB,CCC,DDD,EEE,FFF,GGG,HHH,III,JJJ,KKK";
    await expect(setSetting(tx, "currencies", eleven, "usr_1")).rejects.toThrow(/Ten currencies/i);
  });

  /**
   * The refusal that matters most: a list that no longer contains the currency
   * every form preselects. Silently repointing the default is the tempting fix
   * and would change what the next deal is denominated in without anybody
   * asking, so the operator is told to change the default first.
   */
  it("refuses a currency list that drops the current default", async () => {
    const { tx, written } = txWith(configured);
    await expect(setSetting(tx, "currencies", "ZAR", "usr_1")).rejects.toThrow(
      /USD is the default currency, so it has to stay on the list/,
    );
    expect(written).toEqual([]);
    // Adding alongside it is fine — the ordering the message asks for.
    await setSetting(tx, "currencies", "USD,ZAR", "usr_1");
    expect(written[0]).toMatchObject({ value: "USD,ZAR" });
  });

  it("refuses a default that is not on the list", async () => {
    const { tx } = txWith(configured);
    await expect(setSetting(tx, "default_currency", "ZAR", "usr_1")).rejects.toThrow(
      /ZAR is not one of this workspace's currencies \(USD, AED\)/,
    );
  });

  it("refuses a key that is not a setting, and names the ones that are", async () => {
    const { tx } = txWith(configured);
    await expect(setSetting(tx, "favourite_colour", "blue", "usr_1")).rejects.toThrow(
      /favourite_colour is not a workspace setting.*company_match_threshold/s,
    );
  });

  it("still refuses the threshold in the words the old writer used", async () => {
    const { tx, written } = txWith(configured);
    await expect(setSetting(tx, "company_match_threshold", "1.5", "usr_1")).rejects.toThrow(
      "Threshold must be between 0 and 1.",
    );
    await setSetting(tx, "company_match_threshold", 0.85, "usr_1");
    expect(written[0]).toMatchObject({ key: "company_match_threshold", value: "0.85" });
  });

  // It names a person over MCP too, so it refuses what the delivery owner refuses.
  it("reads the person for unowned deals as a sign-in email, as the delivery owner is read", async () => {
    const { tx, written } = txWith(configured);
    await setSetting(tx, "corsac_view_push_unowned", " Hugo@Codefox.ai ", "usr_1");
    expect(written[0]).toMatchObject({ key: "corsac_view_push_unowned", value: "hugo@codefox.ai" });
    await expect(setSetting(tx, "corsac_view_push_unowned", "Hugo", "usr_1")).rejects.toThrow(/not an email address/);
  });

  it("asks Corsac about a paper template it names before the save, refusing one Corsac does not give the key and passing an outage", async () => {
    const { tx } = txWith([]);
    vi.mocked(getTemplate).mockResolvedValueOnce({ ok: false, reason: "not_found" });
    await expect(refuseUnreadableTemplates(tx, "paper_templates", "nda=doc_gone")).rejects.toThrow(
      /^Corsac has no template doc_gone for this instance's key: it was deleted in Corsac/,
    );
    vi.mocked(getTemplate).mockResolvedValueOnce({ ok: false, reason: "retry" });
    await refuseUnreadableTemplates(tx, "paper_templates", "nda=doc_gone");
    vi.mocked(getTemplate).mockResolvedValueOnce({ ok: false, reason: "not_found" });
    await expect(refuseUnreadableTemplates(tx, "paper_fields", "doc_gone.role.us=Codefox")).rejects.toThrow(/^Corsac has no template doc_gone /);
    // Any other key is not a question for Corsac.
    vi.mocked(getTemplate).mockClear();
    await refuseUnreadableTemplates(tx, "currencies", "USD");
    expect(getTemplate).not.toHaveBeenCalled();
  });

  // Review: the question used to be asked in here, with the caller's transaction open.
  it("never asks Corsac itself: setSetting runs inside a transaction", async () => {
    const { tx, written } = txWith([]);
    vi.mocked(getTemplate).mockClear();
    vi.mocked(getTemplate).mockResolvedValue({ ok: false, reason: "not_found" });
    await setSetting(tx, "paper_templates", "nda=doc_gone", "usr_1");
    expect(written[0]).toMatchObject({ key: "paper_templates", value: "nda=doc_gone" });
    expect(getTemplate).not.toHaveBeenCalled();
    vi.mocked(getTemplate).mockResolvedValue({ ok: false, reason: "not_configured" });
  });

  // Pampas makes its keys with underscores — a form called "Partner referral"
  // is partner_referral — and the one hyphenated key is the one production
  // uses, inserted by the provisioning script. Both have to fit.
  it("takes a Pampas form key with underscores, and still the provisioned one", async () => {
    for (const key of ["partner_referral", "partner-lead"]) {
      const w = txWith([]);
      await setSetting(w.tx, "partner_lead_form", key, "usr_1");
      expect(w.written[0]).toMatchObject({ key: "partner_lead_form", value: key });
    }
    await expect(setSetting(txWith([]).tx, "partner_lead_form", "bad key!", "usr_1")).rejects.toThrow(
      /not a form key; lowercase letters, digits, hyphens and underscores/,
    );
  });
});

describe("the missed-call blocklist", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /**
   * Stored as typed, "050 123 4567" meant whatever PHONE_REGION said the day it
   * was READ: a parse failure that emptied the whole list under NONE or US, and
   * somebody in Johannesburg under ZA. Its "+" form reads the same everywhere.
   */
  it("stores each number in its international form, so a region change cannot move it", async () => {
    vi.stubEnv("PHONE_REGION", "AE");
    const w = txWith([]);
    await setSetting(w.tx, "missed_call_blocklist", "050 123 4567, +971 50 123 4567, 0800123456", "usr_1");
    // The second entry is the first one spelled differently, so it is stored once.
    expect(w.written[0]).toMatchObject({ key: "missed_call_blocklist", value: "+971501234567,+971800123456" });

    const stored = [{ key: "missed_call_blocklist", value: String(w.written[0]!.value) }];
    for (const region of ["NONE", "US", "ZA"]) {
      vi.stubEnv("PHONE_REGION", region);
      expect((await getSettings(dbWith(stored))).missedCallBlocklist, region).toEqual([
        "+971501234567",
        "+971800123456",
      ]);
    }
  });
});

describe("configurable dropdown options", () => {
  const tx = dbWith([]) as never;

  // The values land in a column that reports group by, so the same option typed
  // two ways would be two values in every report.
  it("slugs what a manager types", async () => {
    const a = txWith([]);
    await setSetting(a.tx, "lead_sources", "Trade Show, Partner Intro", "usr_1");
    expect(a.written[0]).toMatchObject({ key: "lead_sources", value: "trade_show,partner_intro" });

    const b = txWith([]);
    await setSetting(b.tx, "company_sizes", "Small , small, SMALL", "usr_1");
    expect(b.written[0]).toMatchObject({ key: "company_sizes", value: "small" });
  });

  it("refuses an empty list rather than leaving a dropdown with nothing in it", async () => {
    await expect(setSetting(tx, "lead_sources", "", "usr_1")).rejects.toThrow(/at least one lead source/);
    await expect(setSetting(tx, "company_sizes", " , ", "usr_1")).rejects.toThrow(/at least one company size/);
  });

  it("caps the list and the length of one option", async () => {
    const many = Array.from({ length: 31 }, (_, i) => `opt_${i}`).join(",");
    await expect(setSetting(tx, "lead_sources", many, "usr_1")).rejects.toThrow(/Thirty is the most/);
    await expect(setSetting(tx, "lead_sources", "x".repeat(41), "usr_1")).rejects.toThrow(/under 40 characters/);
  });

  // Codefox's vendors left the fallback; migration 0149 wrote them as its data.
  it("falls back to a neutral lead-source list and the headcount bands", async () => {
    const s = await getSettings(dbWith([]));
    expect(s.leadSources).toEqual(["website", "referral", "linkedin", "event", "outbound", "other"]);
    expect(s.companySizes).toContain("mid_market");
  });
});

describe("offeredOption", () => {
  it("accepts what the instance configured and refuses what it did not", () => {
    const configured = ["referral", "trade_show"];
    expect(offeredOption(configured, "trade_show")).toBe(true);
    // The compiled-in fallback list still has "lusha" on it. A path closing the
    // set on the fallback instead of on this list is the bug this pins: the
    // lead detail page's inline editor did exactly that, offering the
    // configured options and refusing them on save.
    expect(offeredOption(configured, "lusha")).toBe(false);
  });

  it("treats blank as offered, because picking the blank option clears the column", () => {
    expect(offeredOption(["referral"], "")).toBe(true);
    expect(offeredOption(["referral"], undefined)).toBe(true);
    expect(offeredOption(["referral"], null)).toBe(true);
  });
});

/**
 * Bastian's PRD, section 6: once the workspace has a list, every way of
 * writing a lead source refuses a value not on it. `resolveLeadSource` is the
 * one guard the services run (the form, the import and MCP pass through them);
 * the write paths themselves are proven in tests/integration/lead-source-list.
 */
describe("the lead-source guard", () => {
  const saved = dbWith([{ key: "lead_sources", value: "linkedin,referral,inbound_website" }]);
  const refusal = (typed: string, noun = "lead", Noun = "Lead") =>
    `“${typed}” is not one of this workspace's ${noun} sources: linkedin, referral, inbound_website (Settings → Picklists → ${Noun} sources; list_settings → lead_sources for an agent). Use one of those or leave it blank.`;

  it("lets anything through until a manager saves a list, as it always did", async () => {
    // The code fallback still shapes the dropdowns; it never refused an import or an agent.
    expect(await resolveLeadSource(dbWith([]), "ZoomInfo")).toBe("ZoomInfo");
    expect(await resolveLeadSource(dbWith([]), " Sales Navigator ")).toBe(" Sales Navigator ");
  });

  it("stores the option however it was written, and refuses one not on the list by name", async () => {
    expect(await resolveLeadSource(saved, "Inbound / Website")).toBe("inbound_website");
    expect(await resolveLeadSource(saved, "LinkedIn")).toBe("linkedin");
    await expect(resolveLeadSource(saved, "ZoomInfo")).rejects.toThrow(SettingsError);
    await expect(resolveLeadSource(saved, " ZoomInfo ")).rejects.toThrow(refusal("ZoomInfo"));
  });

  it("passes blank and absent through: one clears, the other is not being written", async () => {
    expect(await resolveLeadSource(saved, "")).toBe("");
    expect(await resolveLeadSource(saved, null)).toBeNull();
    expect(await resolveLeadSource(saved, undefined)).toBeUndefined();
  });

  // Whitespace was stored as it came, past a saved list, while "-" was refused.
  it("reads whitespace as blank, saved list or not", async () => {
    expect(await resolveLeadSource(saved, "   ")).toBe("");
    expect(await resolveLeadSource(dbWith([]), " \t ")).toBe("");
  });

  // Saving the list is what switches the check on, and an unsaved list reads
  // exactly like a saved copy of the default.
  it("tells an agent reading list_settings whether the list is saved yet", async () => {
    const accepts = async (db: DbOrTx) => (await listSettings(db)).find((r) => r.key === "lead_sources")?.accepts;
    expect(await accepts(dbWith([]))).toMatch(/ Not saved yet: imports and agents are not held to this list until you save it\.$/);
    expect(await accepts(saved)).not.toMatch(/Not saved yet/);
  });

  // Migration 0149 wrote Codefox's list, which used to be the fallback, and left it unenforced as it was.
  it("holds nobody to a list a migration wrote until a manager saves it", async () => {
    const written = dbWith([
      { key: "lead_sources", value: "lusha,referral" },
      { key: "lead_sources_unsaved", value: "true" },
    ]);
    expect((await getSettings(written)).leadSources).toEqual(["lusha", "referral"]);
    expect(await savedLeadSources(written)).toBeNull();
    expect(await resolveLeadSource(written, "ZoomInfo")).toBe("ZoomInfo");
    expect((await listSettings(written)).find((r) => r.key === "lead_sources")?.accepts).toMatch(/Not saved yet/);
  });

  // `createInboundLead` asks once per imported row, inside the import's transaction.
  it("reads the settings once per check", async () => {
    let reads = 0;
    const counted = {
      select: () => ({
        from: () => {
          reads++;
          return Promise.resolve([{ key: "lead_sources", value: "linkedin,referral,inbound_website" }]);
        },
      }),
    } as unknown as DbOrTx;
    expect(await resolveLeadSource(counted, "LinkedIn")).toBe("linkedin");
    expect(reads).toBe(1);
  });

  // The edit modals post every field: refusing the source a lead already has
  // would make it uneditable over a field nobody touched.
  it("keeps the source a record already has, and only that one", async () => {
    expect(await resolveLeadSource(saved, "Sales Navigator", "Sales Navigator")).toBe("Sales Navigator");
    await expect(resolveLeadSource(saved, "ZoomInfo", "Sales Navigator")).rejects.toThrow(refusal("ZoomInfo"));
  });

  it("names the list in the workspace's word for a lead, never renaming what was typed", async () => {
    const enquiries = dbWith([
      { key: "lead_sources", value: "linkedin,referral,inbound_website" },
      { key: "lead_noun", value: "Enquiry,Enquiries" },
    ]);
    await expect(resolveLeadSource(enquiries, "Lead gen")).rejects.toThrow(refusal("Lead gen", "enquiry", "Enquiry"));
  });

  // An import names everything off the list in one go, so a file is fixed in one pass.
  it("names every value an import has off the list with its rows, and counts what will not fit", () => {
    const tail =
      "not one of this workspace's lead sources: linkedin (Settings → Picklists → Lead sources; list_settings → lead_sources for an agent). Use one of those or leave it blank.";
    const two = new Map([["ZoomInfo", [2, 7]], ["Trade fair", [12]]]);
    expect(leadSourceRowsRefusal(two, ["linkedin"], ["Lead", "Leads"])).toBe(
      `Rows 2, 7: “ZoomInfo”; Row 12: “Trade fair”. Each is ${tail}`,
    );

    // Five rows a value and ten values: a file off the list on every row still fits the form.
    const many = new Map<string, number[]>([["Source 0", [1, 2, 3, 4, 5, 6, 7]]]);
    for (let i = 1; i < 12; i++) many.set(`Source ${i}`, [i + 7]);
    const capped = leadSourceRowsRefusal(many, ["linkedin"], ["Lead", "Leads"]);
    expect(capped).toMatch(/^Rows 1, 2, 3, 4, 5 and 2 more: “Source 0”; Row 8: “Source 1”; /);
    expect(capped).toContain(`Row 16: “Source 9”; and 2 more. Each is ${tail}`);
    expect(capped).not.toContain("Source 10");
  });
});

/**
 * LinkedIn capture, Lusha prospecting and the website webhook write a source
 * nobody typed. Refusing it would lose the lead, so off the list the lead comes
 * in with none, except in development, where the refusal is what tells whoever
 * edited the list that "linkedin" is gone.
 */
describe("a lead source that arrives with a lead", () => {
  const saved = dbWith([{ key: "lead_sources", value: "referral,inbound_website" }]);
  afterEach(() => vi.unstubAllEnvs());

  it("keeps it when it is an option, and arrives with none when it is not", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await intakeLeadSource(saved, "Referral")).toBe("referral");
    expect(await intakeLeadSource(saved, "linkedin")).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("“linkedin” is not one of this workspace's lead sources"));
    // Nothing saved: whatever was sent, as before.
    expect(await intakeLeadSource(dbWith([]), "linkedin")).toBe("linkedin");
    warn.mockRestore();
  });

  it("refuses loudly in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await expect(intakeLeadSource(saved, "lusha")).rejects.toThrow(SettingsError);
  });
});

