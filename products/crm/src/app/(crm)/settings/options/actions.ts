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
 * The three knobs that were MCP-only, saved one form at a time.
 *
 * Every rule stays in `setSetting` — the slugging, the thirty-option cap, the
 * yes/no vocabulary — so this page and the `set_setting` tool cannot disagree
 * about what a lead source is. What is new here is that the refusal comes BACK:
 * the registry writes its sentences for a person reading them in a browser, and
 * `setCurrenciesAction` (the shape this copies, and now the shape that page
 * uses too) returned `void`, so a refusal reached the error boundary instead of
 * the form and the person saw a generic page with nothing on it.
 */
async function save(key: SettingKey, raw: unknown): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    // Corsac is asked about a paper template before the transaction opens, never inside it.
    await refuseUnreadableTemplates(db, key, raw);
    await db.transaction((tx) => setSetting(tx, key, raw, admin.id));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/settings/options");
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
 * The template picked for each agreement kind (Settings → Options), written as
 * `paper_templates` like the text form. A template with one signer that nobody
 * has mapped yet is that signer's: the other company's, so it drafts at once.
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

/** Who signs as each of one template's roles, and which box takes each fact, from its pickers. */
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
 * Play 19's gate. Turning it on stamps `calendar_lead_status_from` inside the
 * same transaction (see `setSetting`), so no meeting already in the past can
 * move anything — the one mistake here that turning the flag off does not undo.
 */
export async function setCalendarLeadStatusAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // An unchecked checkbox posts nothing at all, which is the "no" case.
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

/** Play 15: whether a signer opening a Corsac document rings the deal owner. */
export async function setCorsacViewPushAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // An unchecked checkbox posts nothing at all, which is the "no" case.
  return save("corsac_view_push", formData.get("corsacViewPush") != null);
}

/** Play 15, Bastian's answer: who hears about an open on a deal nobody owns. */
export async function setCorsacViewPushUnownedAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("corsac_view_push_unowned", String(formData.get("corsacViewPushUnowned") ?? ""));
}

/** Bastian's answer to FNC-118 Q10: which of Fennec's own documents email the owner the moment they are opened. */
export async function setDocumentOpenEmailAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // One box per kind. None ticked posts nothing at all, which is the "nobody" case.
  return save("document_open_email", formData.getAll("documentOpenEmail").map(String));
}

/** Play 18: who gets the kickoff task when an opportunity is won. */
export async function setDeliveryOwnerAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("delivery_owner", String(formData.get("deliveryOwner") ?? ""));
}

/**
 * The pipeline this instance works out of — `defaultPipeline` says what reads
 * it. Not where a converted lead lands: the convert form offers them all.
 *
 * Blank is a real answer and the default: Fennec then takes the pipeline it was
 * seeded with, and failing that the first one — which is right for an instance
 * that only has one and should never have to configure anything.
 */
export async function setDefaultPipelineAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("default_pipeline", String(formData.get("defaultPipeline") ?? ""));
}

/**
 * Where Year targets start and quarters are counted from. The targets page and
 * the dashboard both snap their periods to it, so both re-render.
 */
export async function setFiscalYearStartAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const state = await save("fiscal_year_start_month", String(formData.get("fiscalYearStartMonth") ?? ""));
  revalidatePath("/settings/targets");
  revalidatePath("/dashboard");
  return state;
}

/** How a date reads everywhere, so every page re-renders. */
export async function setDateFormatAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await save("date_format", String(formData.get("dateFormat") ?? ""));
  revalidatePath("/", "layout");
  return state;
}

/**
 * The tax a new quote is stamped with, and what it is called on the page.
 *
 * Two keys, one form, because an operator setting a rate of 15 and leaving the
 * name as "Tax" has done half a job and would not know it. The rate only
 * touches quotes made from now on — every quote already sent keeps the rate it
 * was written with.
 */
export async function setQuoteTaxAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const rate = await save("quote_tax_pct", String(formData.get("quoteTaxPct") ?? ""));
  if (rate.error) return rate;
  return save("quote_tax_label", String(formData.get("quoteTaxLabel") ?? ""));
}

/**
 * The seller's legal lines under the brand name on every quote. Its own form,
 * not the tax one: saving an address should not re-save a tax rate.
 */
export async function setQuoteSellerDetailsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return save("quote_seller_details", String(formData.get("quoteSellerDetails") ?? ""));
}

/**
 * Whether a company that gains a website has it read for its brand kit unasked.
 * Off still lets the Scrape now / Refresh button and refresh_company_brand_kit read one.
 */
export async function setBrandKitAutoScrapeAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // An unchecked checkbox posts nothing at all, which is the "no" case.
  return save("brand_kit_auto_scrape", formData.get("brandKitAutoScrape") != null);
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

/** The portal's own word for each step, as "step=Name" pairs; blank lets every step read its stage's word or the portal's. */
export async function setPortalStepWordsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await save("portal_step_words", String(formData.get("portalStepWords") ?? ""));
  revalidatePath("/portal");
  return state;
}

/**
 * The partner commission terms, one form each: what a confirmed share is capped
 * at, how long a referral earns, and the condition partners are told. Saving
 * one should not re-save the others. The deal pages show the pool and the
 * period, and the portal prints the period and the condition.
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
 * Two posted fields, and `hiddenAfterSave` says what they mean: `show` is every
 * box left ticked, `list` is which lists the form actually drew. A list it did
 * not draw keeps whatever was stored for it.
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
 * One input per stage, named `stage:<slug>`, because a single comma-separated
 * box would make a client type the slugs — and the slugs are the part they must
 * never have to think about. A blank input means "keep the default", which is
 * why an empty value is dropped rather than stored as an empty label.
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
 * Three fields per record rather than one comma-separated box, so nobody has to
 * know the format. A blank article is "work it out", and is left off; a blank
 * plural is not, so the registry refuses it instead of reading the article as
 * the plural. The first refusal stops it, as in setLogoServicesAction; the
 * partner's row is absent while Partners is off, and its word is left as saved.
 */
export async function setRecordNounsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const words = (name: string) =>
    ["Singular", "Plural", "Article"].map((part) => String(formData.get(`${name}${part}`) ?? "").trim()).join(",");
  let state = await save("lead_noun", words("lead"));
  if (!state.error) state = await save("opportunity_noun", words("opportunity"));
  if (!state.error && formData.has("partnerSingular")) state = await save("partner_noun", words("partner"));
  // The words are in the sidebar and the portal, not only on the list pages: the
  // whole layout re-renders. Other people's open tabs pick them up on their next
  // full page load — the client components keep the catalogue they were given.
  revalidatePath("/", "layout");
  return state;
}

export async function setContactPhotoAutoScrapeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return save("contact_photo_auto_scrape", formData.get("contactPhotoAutoScrape") != null);
}

export async function setCompanyWebsiteFromEmailAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return save("company_website_from_email", formData.get("companyWebsiteFromEmail") != null);
}

export async function setGravatarPhotosAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return save("gravatar_photos", formData.get("gravatarPhotos") != null);
}

/** Who opens a confidential document: every member, or admins only. */
export async function setConfidentialDocumentsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const state = await save("confidential_documents_visible_to", String(formData.get("visibleTo") ?? ""));
  // The Documents cards on every company and opportunity read it.
  revalidatePath("/companies/[id]", "page");
  revalidatePath("/deals/[id]", "page");
  return state;
}

/**
 * Where client documents live, and which companies get a client space in
 * Library (phase 2), in one form: the space rule first, so switching to
 * library announces the companies it names.
 */
export async function setClientDocumentsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const spaces = await save("client_spaces_for", String(formData.get("spacesFor") ?? ""));
  if (spaces.error) return spaces;
  const state = await save("client_documents_in", String(formData.get("documentsIn") ?? ""));
  if (state.error) return state;
  // Drawn only while documents live here, so its absence leaves the setting alone.
  if (formData.has("fileInLibraryShown")) {
    const filing = await save("file_documents_in_library", formData.get("fileInLibrary") === "on" ? "yes" : "no");
    if (filing.error) return filing;
  }
  // The company page draws the client space card or the Documents card by it.
  revalidatePath("/companies/[id]", "page");
  revalidatePath("/deals/[id]", "page");
  return state;
}

/** Move the documents that may leave Fennec into Library (move_documents_to_library over MCP). */
export async function moveDocumentsToLibraryAction(_prev: ActionState, _formData: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    const report = await moveDocumentsToLibrary(db, { userId: admin.id, role: admin.role });
    const kept = report.keptInFennec.retired + report.keptInFennec.credentialFound;
    revalidatePath("/settings/options");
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

/** Both keys in one form; the first refusal stops it, so nothing is half saved silently. */
export async function setLogoServicesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const brandfetch = await save("brandfetch_client_id", String(formData.get("brandfetchClientId") ?? ""));
  if (brandfetch.error) return brandfetch;
  return save("logo_dev_key", String(formData.get("logoDevKey") ?? ""));
}

/** Queue the logo and photo backfill (backfill_logos_and_photos over MCP). */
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
