"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { getSettings, refuseUnreadableTemplates, setSetting, type SettingKey } from "@/modules/settings/registry";
import { hiddenAfterSave } from "@/modules/settings/columns";
import { PAPER_FACTS, PAPER_ROLES, withTemplateMap, withTemplatePicks, type TemplateMap } from "@/modules/paper/config";
import { describePaperTemplate } from "@/modules/paper/templates";
import { queueLogoAndPhotoBackfill } from "@/modules/brand-kit/backfill";
import { moveDocumentsToLibrary } from "@/modules/library/move-documents";

/**
 * Every rule stays in `setSetting`, so this page and the `set_setting` tool cannot disagree. The refusal
 * comes back to the form.
 */
async function save(key: SettingKey, raw: unknown): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    // Corsac is asked before the transaction opens, never inside it.
    await refuseUnreadableTemplates(db, key, raw);
    await db.transaction((tx) => setSetting(tx, key, raw, admin.id));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/settings", "layout");
  revalidatePath("/partners");
  // Every list page renders its dropdowns from these.
  revalidatePath("/leads");
  revalidatePath("/contacts");
  return {};
}

export async function setReferralAlertEmailAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("referral_alert_email", String(formData.get("inbox") ?? ""));
}

export async function setPartnerLeadFormAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const state = await save("partner_lead_form", String(formData.get("formKey") ?? ""));
  // The nav item and the page both key off it, so the portal has to re-render.
  revalidatePath("/portal");
  return state;
}

export async function setMissedCallBlocklistAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("missed_call_blocklist", String(formData.get("blocklist") ?? ""));
}

export async function setPaperTemplatesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return save("paper_templates", String(formData.get("templates") ?? ""));
}

/**
 * Written as `paper_templates`. A template with one signer that nobody has mapped yet is that signer's:
 * the other company's.
 */
export async function setPaperTemplatePicksAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireAdmin();
  const picks: Record<string, string> = {};
  for (const [name, value] of formData) if (name.startsWith("kind:")) picks[name.slice(5)] = String(value);
  const settings = await getSettings(db);
  const templates = withTemplatePicks(settings.paperTemplates, picks);
  let fields = settings.paperFields;
  for (const id of new Set(Object.values(picks).filter(Boolean))) {
    if (fields.some((entry) => entry.startsWith(`${id}.role.`))) continue;
    const described = await describePaperTemplate(id);
    const signers = described.ok ? described.template.roles.filter((r) => r.role === "signer") : [];
    if (signers.length === 1) fields = withTemplateMap(fields, id, { roles: { counterparty: signers[0]!.roleName }, facts: {} });
  }
  const saved = await save("paper_templates", templates.join(","));
  if (saved.error || fields === settings.paperFields) return saved;
  return save("paper_fields", fields.join(","));
}

export async function setPaperTemplateMapAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireAdmin();
  const templateId = String(formData.get("template") ?? "");
  const map: TemplateMap = { roles: {}, facts: {} };
  for (const [name, value] of formData) {
    const picked = String(value);
    if (name.startsWith("role:") && (PAPER_ROLES as readonly string[]).includes(picked)) map.roles[picked as (typeof PAPER_ROLES)[number]] = name.slice(5);
    if (name.startsWith("fact:") && (PAPER_FACTS as readonly string[]).includes(name.slice(5))) map.facts[name.slice(5) as (typeof PAPER_FACTS)[number]] = picked;
  }
  return save("paper_fields", withTemplateMap((await getSettings(db)).paperFields, templateId, map).join(","));
}

export async function setPaperFieldsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return save("paper_fields", String(formData.get("fields") ?? ""));
}

export async function setPaperSubjectFromCallsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  // An unchecked checkbox posts nothing at all, which is the "no" case.
  return save("paper_subject_from_calls", formData.get("fromCalls") != null);
}

/**
 * Turning it on stamps `calendar_lead_status_from` in the same transaction (see `setSetting`), so no past
 * meeting can move anything: turning the flag off would not undo that.
 */
export async function setCalendarLeadStatusAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("calendar_lead_status", formData.get("calendarLeadStatus") != null);
}

/** Which meetings are discovery calls. Blank keeps every matched meeting counting. */
export async function setDiscoveryMeetingTitleAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("discovery_meeting_title", String(formData.get("discoveryMeetingTitle") ?? ""));
}

export async function setCalendarLeadStatusGuardsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const from = await save("calendar_lead_status_from", String(formData.get("from") ?? ""));
  if (from.error) return from;
  return save("calendar_lead_status_cap", String(formData.get("cap") ?? ""));
}

export async function setCorsacViewPushAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("corsac_view_push", formData.get("corsacViewPush") != null);
}

/** Who hears about an open on a deal nobody owns. */
export async function setCorsacViewPushUnownedAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("corsac_view_push_unowned", String(formData.get("corsacViewPushUnowned") ?? ""));
}

export async function setDocumentOpenEmailAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // One box per kind. None ticked posts nothing at all, which is the "nobody" case.
  return save("document_open_email", formData.getAll("documentOpenEmail").map(String));
}

export async function setDeliveryOwnerAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("delivery_owner", String(formData.get("deliveryOwner") ?? ""));
}

/**
 * `defaultPipeline` says what reads it. Not where a converted lead lands: the convert form offers them
 * all. Blank takes the seeded pipeline, else the first one.
 */
export async function setDefaultPipelineAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("default_pipeline", String(formData.get("defaultPipeline") ?? ""));
}

/**
 * Where Year targets start and quarters are counted from. The targets page and the dashboard both snap
 * their periods to it.
 */
export async function setFiscalYearStartAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const state = await save("fiscal_year_start_month", String(formData.get("fiscalYearStartMonth") ?? ""));
  revalidatePath("/settings/targets");
  return state;
}

export async function setDateFormatAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await save("date_format", String(formData.get("dateFormat") ?? ""));
  revalidatePath("/", "layout");
  return state;
}

/**
 * Two keys, one form: a rate without its name is half a job. The rate only touches quotes made from now
 * on; a sent quote keeps the rate it was written with.
 */
export async function setQuoteTaxAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const rate = await save("quote_tax_pct", String(formData.get("quoteTaxPct") ?? ""));
  if (rate.error) return rate;
  return save("quote_tax_label", String(formData.get("quoteTaxLabel") ?? ""));
}

/** Its own form: saving an address should not re-save a tax rate. */
export async function setQuoteSellerDetailsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("quote_seller_details", String(formData.get("quoteSellerDetails") ?? ""));
}

export async function setPortalShowDealValueAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // An unchecked checkbox posts nothing at all, which is the "no" case.
  const state = await save("portal_show_deal_value", formData.get("showDealValue") != null);
  revalidatePath("/portal");
  return state;
}

/** "step=Name" pairs; blank lets every step read its stage's word or the portal's. */
export async function setPortalStepWordsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await save("portal_step_words", String(formData.get("portalStepWords") ?? ""));
  revalidatePath("/portal");
  return state;
}

/**
 * One form each: what a confirmed share is capped at, how long a referral earns, and the condition
 * partners are told. The deal pages and the portal print them.
 */
export async function setPartnerCommissionPoolAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await save("partner_commission_pool_pct", String(formData.get("poolPct") ?? ""));
  revalidatePath("/portal");
  revalidatePath("/deals");
  return state;
}

export async function setReferralPeriodAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await save("referral_period_months", String(formData.get("periodMonths") ?? ""));
  revalidatePath("/portal");
  revalidatePath("/deals");
  return state;
}

export async function setPartnerTermsNoteAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await save("partner_terms_note", String(formData.get("termsNote") ?? ""));
  revalidatePath("/portal");
  revalidatePath("/deals");
  return state;
}

/**
 * `show` is every box left ticked, `list` is which lists the form drew (`hiddenAfterSave`). A list it did
 * not draw keeps what was stored.
 */
export async function setHiddenColumnsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const settings = await getSettings(db);
  const hidden = hiddenAfterSave(
    settings.hiddenColumns,
    new Set(formData.getAll("list").map(String)),
    new Set(formData.getAll("show").map(String)),
  );
  const state = await save("hidden_columns", hidden);
  for (const path of ["/leads", "/contacts", "/companies", "/partners", "/partner-leads"]) {
    revalidatePath(path);
  }
  return state;
}

/**
 * One input per stage, named `stage:<slug>`. A blank input means "keep the default", so an empty value is
 * dropped rather than stored.
 */
export async function setLeadStageLabelsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const pairs: string[] = [];
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("stage:")) continue;
    const label = String(value).trim();
    if (!label) continue;
    pairs.push(`${key.slice("stage:".length)}=${label}`);
  }
  const state = await save("lead_stage_labels", pairs.join(","));
  for (const path of ["/leads", "/contacts", "/reports"]) revalidatePath(path);
  return state;
}

/**
 * A blank article is "work it out"; a blank plural is refused by the registry, rather than reading the
 * article as the plural. The first refusal stops it. The partner's row is absent while Partners is off,
 * and its word is left as saved.
 */
export async function setRecordNounsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const words = (name: string) =>
    ["Singular", "Plural", "Article"].map((part) => String(formData.get(`${name}${part}`) ?? "").trim()).join(",");
  let state = await save("lead_noun", words("lead"));
  if (!state.error) state = await save("opportunity_noun", words("opportunity"));
  if (!state.error && formData.has("partnerSingular")) state = await save("partner_noun", words("partner"));
  revalidatePath("/", "layout");
  return state;
}

/**
 * Auto-nurture (Bastian, 2026-12-23): the switch and the two numbers in one
 * form. The first refusal stops it, so nothing is half saved. The daily sweep
 * and the leads list both read these.
 */
export async function setNurtureAutoAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const enabled = await save("nurture_auto_enabled", String(formData.get("enabled") ?? "no"));
  if (enabled.error) return enabled;
  const after = await save("nurture_after_touches", String(formData.get("afterTouches") ?? ""));
  if (after.error) return after;
  return save("nurture_period_months", String(formData.get("periodMonths") ?? ""));
}

const LOOKUP_KEYS = {
  brandKitAutoScrape: "brand_kit_auto_scrape",
  companyWebsiteFromEmail: "company_website_from_email",
  contactPhotoAutoScrape: "contact_photo_auto_scrape",
  gravatarPhotos: "gravatar_photos",
} as const satisfies Record<string, SettingKey>;

export async function setLookupsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  for (const [field, key] of Object.entries(LOOKUP_KEYS)) {
    const state = await save(key, formData.get(field) != null);
    if (state.error) return state;
  }
  return {};
}

/** Every member, or admins only. */
export async function setConfidentialDocumentsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await save("confidential_documents_visible_to", String(formData.get("visibleTo") ?? ""));
  // The Documents cards on every company and opportunity read it.
  revalidatePath("/companies/[id]", "page");
  revalidatePath("/deals/[id]", "page");
  return state;
}

/** While Library is connected and client documents live there. */
export async function setClientDocumentsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return save("client_spaces_for", String(formData.get("spacesFor") ?? ""));
}

/** The same as move_documents_to_library over MCP. */
export async function moveDocumentsToLibraryAction(_prev: ActionState, _formData: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    const report = await moveDocumentsToLibrary(db, { userId: admin.id, role: admin.role });
    const kept = report.keptInFennec.retired + report.keptInFennec.credentialFound;
    revalidatePath("/settings/integrations");
    return {
      notice:
        `${report.queued} queued to move, ${report.waiting} still moving, ${report.moved} moved, ${report.refused} refused by Vulpes. ` +
        `${kept} stay here: ${report.keptInFennec.retired} retired, ${report.keptInFennec.credentialFound} holding what looks like a credential.` +
        (report.queued || report.waiting ? " Each moves in the background; press again to see how far it has got." : ""),
    };
  } catch (err) {
    return actionError(err, "Could not start the move.");
  }
}

/** Both keys in one form; the first refusal stops it. */
export async function setLogoServicesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const brandfetch = await save("brandfetch_client_id", String(formData.get("brandfetchClientId") ?? ""));
  if (brandfetch.error) return brandfetch;
  return save("logo_dev_key", String(formData.get("logoDevKey") ?? ""));
}

export async function findLogosAndPhotosAction(_prev: ActionState, _formData: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const queued = await db.transaction((tx) => queueLogoAndPhotoBackfill(tx, admin.id));
  const total = queued.companies + queued.photoCompanies + queued.people;
  return {
    notice: total
      ? `Queued ${queued.companies} companies to read for a logo, ${queued.photoCompanies} more for their people's photos${queued.people ? ` and ${queued.people} people for Gravatar` : ""}. They fill in over the next minutes; reload to see the counts move.`
      : "Nothing new to look for today: every record was already queued or has its logo and photo.",
  };
}

/**
 * Two saves on purpose: the registry refuses a list that drops the default and a default that is off the
 * list.
 */
export async function setCurrenciesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return save("currencies", String(formData.get("currencies") ?? ""));
}

export async function setDefaultCurrencyAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return save("default_currency", String(formData.get("defaultCurrency") ?? ""));
}
