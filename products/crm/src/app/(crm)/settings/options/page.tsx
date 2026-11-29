import { Children, Fragment, Suspense } from "react";
import { LADDER_RUNGS } from "@/modules/portal/ladder";
import { NounPreview } from "./noun-preview";
import { PaperTemplateCheck } from "./paper-template-check";
import { PaperTemplatePicker } from "./paper-template-picker";
import Link from "next/link";
import { SlidersHorizontal } from "lucide-react";
import { db } from "@/db/client";
import { businessTimeZone, features, type OptionalModule } from "@/config/env";
import { AI_OFF_WORDS } from "@codefox/shared/ai/mode.ts";
import { DATE_FORMATS, formatDateAs } from "@/common/date-format";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { requireAdmin } from "@/lib/session";
import { LEAD_STAGES, configuredStageLabel, stageLabel } from "@/modules/leads/stage-labels";
import { DEFAULT_LEAD_NOUN, DEFAULT_OPPORTUNITY_NOUN, DEFAULT_PARTNER_NOUN, renameLead, renameRecords } from "@/modules/leads/noun";

import { getSettings } from "@/modules/settings/registry";
import { libraryPairIssue } from "@/modules/library/pair";
import { logoAndPhotoCoverage } from "@/modules/brand-kit/backfill";
import { allPaperKinds, closingPaperWord } from "@/modules/paper/kinds";
import { intakeBlocker } from "@/modules/portal/intake";
import { defaultPipeline, listPipelinesWithStages } from "@/modules/pipelines/service";
import { and, asc, eq, isNull } from "drizzle-orm";
import { users } from "@/db/schema";
import { LIST_NAMES, columnLabel, columnsOf, columnsShown, hideable } from "@/modules/settings/columns";
import { ActionForm } from "@/components/action-form";
import { Field } from "@/components/ui";
import { SaveRow, SettingsForms, SettingsPageHeader, SettingsSection } from "../components";
import {
  setBrandKitAutoScrapeAction,
  setContactPhotoAutoScrapeAction,
  setCompanyWebsiteFromEmailAction,
  setGravatarPhotosAction,
  setLogoServicesAction,
  setConfidentialDocumentsAction,
  setClientDocumentsAction,
  moveDocumentsToLibraryAction,
  findLogosAndPhotosAction,
  setHiddenColumnsAction,
  setRecordNounsAction,
  setLeadStageLabelsAction,
  setMissedCallBlocklistAction,
  setPaperFieldsAction,
  setCalendarLeadStatusAction,
  setCorsacViewPushAction,
  setCorsacViewPushUnownedAction,
  setDocumentOpenEmailAction,
  setDefaultPipelineAction,
  setDeliveryOwnerAction,
  setFiscalYearStartAction,
  setDateFormatAction,
  setQuoteTaxAction,
  setQuoteSellerDetailsAction,
  setCalendarLeadStatusGuardsAction,
  setDiscoveryMeetingTitleAction,
  setPaperSubjectFromCallsAction,
  setPaperTemplatesAction,
  setPartnerLeadFormAction,
  setReferralAlertEmailAction,
  setPortalShowDealValueAction,
  setPortalStepWordsAction,
  setPartnerCommissionPoolAction,
  setReferralPeriodAction,
  setPartnerTermsNoteAction,
} from "./actions";
import { Select, buttonClass } from "@brand/react/controls";
import { SETTINGS_HEADS } from "../heads";

export const dynamic = "force-dynamic";

const inputCls = "fx-input";
/** A switch's box: the house accent, not the browser's blue. */
const checkCls = "mt-0.5 size-4 shrink-0 accent-[var(--fx-accent-fill)]";

/** What each list is called in the sidebar, which is where an admin knows it from. */
const LIST_TITLES: Record<string, string> = {
  leads: "Leads",
  contacts: "Contacts",
  companies: "Companies",
  deals: "Opportunities",
  partners: "Partners",
  partnerLeads: "Partnership Leads",
};

/** January to December, as the financial-year picker offers them. */
const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, i, 1))),
);

/** The optional module a list belongs to, if any. */
const LIST_MODULE: Partial<Record<string, OptionalModule>> = {
  partners: "partners",
  partnerLeads: "partners",
};

/**
 * A run of cards about one subject under its micro-label, drawn only when one
 * of its cards is: each card keeps its own gate, so a group whose cards are
 * all switched off on this instance leaves no heading over nothing.
 */
function OptionsGroup({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  if (Children.toArray(children).length === 0) return null;
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-6 space-y-4">
      <h3 id={`${id}-title`} className="flex items-center gap-3 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase after:h-px after:flex-1 after:bg-border">
        {title}
      </h3>
      <div className="space-y-6">{children}</div>
    </section>
  );
}

/** Where a list that used to be edited here is edited now: one editor per list, never two that disagree. */
function PicklistsLink({ title, description }: { title: string; description: string }) {
  return (
    <SettingsSection
      title={title}
      description={description}
      actions={
        <Link href="/settings/picklists" className={buttonClass({ variant: "secondary", size: "sm" })}>
          Open Picklists
        </Link>
      }
    >
      <p className="text-xs text-muted-foreground">Rename, colour, reorder, archive or merge an option there; a record keeps the option it has.</p>
    </SettingsSection>
  );
}

/**
 * The knobs that decide what this workspace OFFERS and what it SHOWS.
 *
 * They shipped MCP-first, which is where the emphasis belongs, "configurable
 * via MCP" is the claim, and `list_settings` / `set_setting` have carried all
 * six workspace settings since the registry landed. But three of them had no
 * screen at all, and an operator with no agent in front of them could not see
 * that their Lead source dropdown was configurable, let alone change it. A
 * setting nobody can find is not configuration, it is a hidden literal with
 * extra steps.
 *
 * This is the page next to Currencies, which is the same argument applied to
 * the same registry: the rules stay in `setSetting`, the screen is one more
 * caller of it.
 *
 * The lead sources and company sizes moved to Settings → Picklists (Corwin),
 * where each option has its own label, colour, order and default;
 * their cards here only point there, so there is one editor for each list.
 *
 * In the redesign (FNC-239) the cards sit in six groups (leads, opportunities
 * and quotes, counting and dates, companies, lists, partners), each card says
 * what it does in one line, the rules under it, and ends in its Save. Every
 * form posts what it posted before to the action it posted to.
 */
export default async function OptionsPage() {
  await requireAdmin();
  const adminOrigin = originFor("management", process.env);
  // The closing paper in the team's word ("SOW" on Codefox's), in the paper copy below.
  const [settings, coverage, paperKinds, closingPaper] = await Promise.all([getSettings(db), logoAndPhotoCoverage(db), allPaperKinds(db), closingPaperWord(db)]);
  // Why the Library choice is greyed out here, or null when it is offered.
  const libraryIssue = libraryPairIssue();
  const people = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    // People only: these settings name who is told, and the agent has no phone.
    .where(and(isNull(users.disabledAt), eq(users.kind, "person")))
    .orderBy(asc(users.name));
  // The configured address, even when it is nobody active now, so the select
  // shows what is stored rather than silently reading as Unassigned.
  const deliveryOwnerKnown = people.some((p) => p.email.toLowerCase() === settings.deliveryOwner);
  const viewPushUnownedKnown = people.some((p) => p.email.toLowerCase() === settings.corsacViewPushUnowned);
  // Both, because the section has to say which pipeline is being USED as well
  // as which one is configured, they differ on every instance that has not
  // configured one, which is most of them.
  const [pipelines, workingPipeline] = await Promise.all([
    listPipelinesWithStages(db),
    defaultPipeline(db),
  ]);
  // Where the configured financial year ends and its quarters start, said in months.
  const fyStart = settings.fiscalYearStartMonth - 1;
  const fyQuarters = [0, 3, 6, 9].map((k) => MONTHS[(fyStart + k) % 12]);
  // The two loops that move a lead on a meeting: the calendar sync needs
  // Google with calendar access (off under GOOGLE_SIGNIN_ONLY) or Microsoft
  // 365, the recording needs Arctic. Copy names only what this instance runs, and reads as it
  // always has where it runs both.
  const cal = features.mailSync();
  const arc = features.arcticWebhook();
  // Copy in this workspace's word for a lead, then each {stage} in its own
  // name: a stage's name is the operator's and is never renamed, as on the
  // lead page. The section named the default stages on an instance that had
  // renamed them.
  const withStages = (text: string) =>
    renameLead(text, settings.leadNoun).replace(/\{(\w+)\}/g, (_token, slug: string) =>
      stageLabel(settings.leadStageLabels, slug),
    );
  // The words this workspace renames; the partner's only while Partners is on.
  const nounRows = [
    { name: "lead", record: "Lead", noun: settings.leadNoun, fallback: DEFAULT_LEAD_NOUN },
    { name: "opportunity", record: "Opportunity", noun: settings.opportunityNoun, fallback: DEFAULT_OPPORTUNITY_NOUN },
    ...(features.module("partners")
      ? [{ name: "partner", record: "Partner", noun: settings.partnerNoun, fallback: DEFAULT_PARTNER_NOUN }]
      : []),
  ];
  // A signed SOW reaches Fennec only through Corsac's signing rail or its paper
  // sync; without either, a deal is won by hand and the kickoff says when.
  const sow = features.corsac() || features.corsacPaper();
  // What stops a saved partner form key from reaching partners, the portal's
  // own gate, asked here so this page cannot promise a page it does not draw.
  const uploadBlocker = intakeBlocker();

  // Twenty unrelated forms in one scroll, with nothing saying what is down
  // there: an admin sent here to change the quote tax rate passed nine other
  // subjects to find it. The index is generated from the same predicates that
  // decide whether each section renders at all, so it never offers a link to
  // an anchor this instance does not have, and it follows the page's groups.
  const groups: Array<{ id: string; title: string; sections: Array<{ id: string; label: string; show: boolean }> }> = [
    {
      id: "leads",
      title: renameLead("Leads", settings.leadNoun),
      sections: [
        { id: "lead-sources", label: renameLead("Lead sources", settings.leadNoun), show: true },
        { id: "lead-noun", label: "What records are called", show: true },
        { id: "lead-stages", label: renameLead("Lead stages", settings.leadNoun), show: true },
        { id: "calendar-stages", label: "Calendar stage moves", show: cal || arc },
        { id: "missed-calls", label: "Missed-call blocklist", show: features.cloudtalkWebhook() },
      ],
    },
    {
      id: "deals",
      title: renameRecords("Opportunities and quotes", settings),
      sections: [
        { id: "pipeline", label: "Sales pipeline", show: true },
        { id: "kickoff", label: "Delivery kickoff", show: true },
        { id: "quote-tax", label: "Quotes", show: true },
        { id: "paper-templates", label: "Agreement templates", show: features.corsacPaper() },
        { id: "view-alerts", label: "Document view alerts", show: features.corsacActivity() },
      ],
    },
    {
      id: "counting",
      title: "Counting and dates",
      sections: [
        { id: "outreach-channels", label: "Outreach channels", show: true },
        { id: "financial-year", label: "Financial year", show: true },
        { id: "date-format", label: "Date format", show: true },
      ],
    },
    {
      id: "companies",
      title: "Companies",
      sections: [
        { id: "company-sizes", label: "Company sizes", show: true },
        { id: "brand-kit", label: "Brand kits", show: true },
        { id: "confidential-documents", label: "Confidential documents", show: features.module("documents") },
        { id: "client-documents", label: "Client documents", show: features.module("documents") },
      ],
    },
    {
      id: "lists",
      title: "Lists",
      sections: [{ id: "columns", label: "Columns", show: true }],
    },
    {
      id: "partners",
      title: renameRecords("Partners", settings),
      sections: [
        { id: "partner-form", label: "Partner referral form", show: features.module("partners") },
        { id: "referral-alerts", label: "Referral alerts", show: features.module("partners") },
        { id: "partner-commission", label: "Partner commission", show: features.module("partners") },
        { id: "portal", label: "Partner portal", show: features.module("partners") },
      ],
    },
  ];
  const index = groups
    .map((group) => ({ ...group, sections: group.sections.filter((section) => section.show) }))
    .filter((group) => group.sections.length > 0);

  return (
    <div>
      <SettingsPageHeader
        icon={SlidersHorizontal}
        title={SETTINGS_HEADS.options.title}
        description={SETTINGS_HEADS.options.description(features.module("partners"))}
      />

      {/* Below a wide screen the index is one bar over the cards, scrolled
          sideways on a phone rather than covering the screen. */}
      <nav
        aria-label="Options sections"
        className="sticky top-2 z-10 mb-6 flex gap-1 overflow-x-auto rounded-xl border border-border bg-card/95 p-1.5 whitespace-nowrap backdrop-blur-sm xl:hidden"
      >
        {index.flatMap((group) => group.sections).map((section) => (
          <a
            key={section.id}
            href={`#${section.id}`}
            className="fx-press rounded-lg px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            {section.label}
          </a>
        ))}
      </nav>

      <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_196px]">
        <div className="min-w-0 space-y-10">
          <OptionsGroup id="leads" title={renameLead("Leads", settings.leadNoun)}>
            <div id="lead-sources" className="scroll-mt-24">
              <PicklistsLink
                title={renameLead("Lead sources", settings.leadNoun)}
                description={renameLead("What the Lead source dropdown offers, with each option's label, colour, order and the default, is edited on Settings → Picklists.", settings.leadNoun)}
              />
            </div>

            <div id="lead-noun" className="scroll-mt-24">
              <SettingsSection
                title="What records are called"
                description="The words this workspace uses for a lead, an opportunity and a partner, on every screen."
                help={`The words this workspace uses for its records (an Enquiry, a Project, a Reseller) across every screen, ${features.module("partners") ? "the partner portal, new timeline entries, the pop-ups and the referral mail" : "new timeline entries and the pop-ups"}. Entries already on a timeline keep the word they were written with, and MCP tool names keep “lead”, “deal” and “partner”. A renamed opportunity takes “deal” too.${features.module("partners") ? " Partnership leads keep their own name." : ""}`}
              >
                <ActionForm action={setRecordNounsAction} className="space-y-4">
                  {/* One row per record (Corwin): contacts and companies keep their words. */}
                  <div className="grid items-center gap-x-4 gap-y-3 sm:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)_9rem]">
                    <span className="hidden sm:block" />
                    <span className="hidden text-xs font-medium text-muted-foreground sm:block">Singular</span>
                    <span className="hidden text-xs font-medium text-muted-foreground sm:block">Plural</span>
                    <span className="hidden text-xs font-medium text-muted-foreground sm:block">Article</span>
                    {nounRows.map(({ name, record, noun, fallback }) => (
                      <Fragment key={name}>
                        <span className="text-sm font-medium">{record}</span>
                        <input
                          key={`${name}s${noun.join()}`}
                          name={`${name}Singular`}
                          required
                          aria-label={`${record}, singular`}
                          defaultValue={noun[0]}
                          placeholder={fallback[0]}
                          className={inputCls}
                        />
                        <input
                          key={`${name}p${noun.join()}`}
                          name={`${name}Plural`}
                          required
                          aria-label={`${record}, plural`}
                          defaultValue={noun[1]}
                          placeholder={fallback[1]}
                          className={inputCls}
                        />
                        <Select key={`${name}a${noun.join()}`} name={`${name}Article`} aria-label={`${record}, article`} defaultValue={noun[2] ?? ""}>
                          <option value="">Automatic</option>
                          <option value="a">a</option>
                          <option value="an">an</option>
                        </Select>
                      </Fragment>
                    ))}
                  </div>
                  <SaveRow
                    note={
                      <p>
                        Shown as:{" "}
                        <NounPreview
                          sample={`New lead · 3 opportunities${features.module("partners") ? " · Upload a lead · Partners" : ""}`}
                          saved={{ leadNoun: settings.leadNoun, opportunityNoun: settings.opportunityNoun, partnerNoun: settings.partnerNoun }}
                        />
                        . Automatic
                        puts “an” before a vowel; choose one when the word is an acronym, as in “an RFQ”.
                      </p>
                    }
                  />
                </ActionForm>
              </SettingsSection>
            </div>

            <div id="lead-stages" className="scroll-mt-24">
              <SettingsSection
                title={renameLead("Lead stages", settings.leadNoun)}
                description={renameLead("Your own words for each step of the lead funnel.", settings.leadNoun)}
                help={renameLead(
                  "What this workspace calls the first eight steps of its lead funnel. The steps themselves are added, moved and archived from the Leads page (Edit list… beside the stage strip), where they are renamed too. Leave one blank to keep its default.",
                  settings.leadNoun,
                )}
              >
                <ActionForm action={setLeadStageLabelsAction} className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                    {LEAD_STAGES.map((slug) => (
                      <Field key={slug} label={stageLabel([], slug)}>
                        <input
                          name={`stage:${slug}`}
                          defaultValue={configuredStageLabel(settings.leadStageLabels, slug)}
                          placeholder={stageLabel([], slug)}
                          className={inputCls}
                        />
                      </Field>
                    ))}
                  </div>
                  <SaveRow
                    note={
                      <p>
                        The stored value is the stage itself, never the name, so a report, an audit entry
                        and a CSV downloaded last year all keep meaning what they meant. Renaming is a
                        display decision and can be undone.
                      </p>
                    }
                  />
                </ActionForm>
              </SettingsSection>
            </div>

            {/* Play 19. Only with a calendar (Google or Microsoft 365) or Arctic: the calendar sync and the Arctic
                webhook are the two loops that move a lead, and without either this
                switch moves nothing. */}
            {cal || arc ? (
              <div id="calendar-stages" className="scroll-mt-24">
                <SettingsSection
                  title={renameLead("Let the calendar move a lead's stage", settings.leadNoun)}
                  description={renameLead(
                    `${cal ? "A meeting on a rep's calendar" : "A recorded meeting"} moves its lead forward by itself.`,
                    settings.leadNoun,
                  )}
                  help={withStages(
                    `${cal ? `A meeting on a connected rep's calendar, matched to a contact by email address, moves that contact's open lead to {discovery_booked}${arc ? "; Arctic recording it moves the lead to {discovery_completed}" : ""}` : "Arctic recording a meeting with a contact, matched by email address, moves that contact's open lead to {discovery_completed}"}. Every meeting with a matched contact counts until a phrase is set below; then only the meetings whose title contains it do. Forward only, never out of {converted} or {disqualified}, and never on a name: only on an address the ${cal ? "calendar" : "meeting"} and the contact book agree on.${cal ? " A meeting moved to another day, declined or cancelled is suggested Rescheduled or Cancelled in the lead's Meetings box, and one nobody recorded four hours after its start shows Not recorded, with No-show suggested while the lead is at {discovery_booked}; the next step a person chooses raises any task." : ""} Every automatic move names itself on the lead's timeline and in the audit log, and a rep moving a lead back by hand wins: the same meeting never moves it forward twice.`,
                  )}
                >
                  <SettingsForms>
                    <ActionForm action={setCalendarLeadStatusAction} className="space-y-4">
                      <label className="flex items-start gap-3 text-sm">
                        <input
                          type="checkbox"
                          name="calendarLeadStatus"
                          defaultChecked={settings.calendarLeadStatus}
                          className={checkCls}
                        />
                        <span>
                          <span className="font-semibold">
                            {renameLead(cal ? "Move leads from the calendar" : "Move leads from meetings", settings.leadNoun)}
                          </span>
                          <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                            Off, {cal && arc ? "both loops behave exactly as they do" : "the meeting loop behaves exactly as it does"} today, timelines and nothing else. Conversion from
                            meetings will fall the week this goes on, because the denominator stops missing meetings nobody
                            clicked; that is the feature working. Switching it on stamps the date below for you, and switching
                            it off clears it.
                          </span>
                        </span>
                      </label>
                      <SaveRow />
                    </ActionForm>
                    <ActionForm action={setDiscoveryMeetingTitleAction} className="space-y-4">
                      <Field label="Meeting title contains">
                        <input
                          name="discoveryMeetingTitle"
                          defaultValue={settings.discoveryMeetingTitle}
                          maxLength={80}
                          placeholder="Initial Call"
                          className={inputCls}
                        />
                      </Field>
                      <SaveRow
                        note={
                          <p>
                            Blank counts every {cal ? "meeting" : "recorded meeting"} with a matched contact. A
                            phrase counts only the meetings whose title contains it, capitals and the spaces around it do not
                            matter, so “Initial Call” counts “Initial Call - AI Conversation”, and a scoping or commercials meeting
                            with the same person {cal ? "moves nothing and raises no rebook task" : "moves nothing"}.
                            {cal ? " Rename an invite to include the phrase, and the next sync picks the meeting up and gives its timeline entry the new title. Clearing or changing the phrase later lets the next sync book the invites it skipped since Apply from, each with its meeting in the Meetings box; past ones nobody recorded then show No-show suggested." : ""}
                            {/* With the switch off nothing counts yet, so the line says when it will. */}
                            {`${settings.calendarLeadStatus ? " Now" : " Once the switch above is on,"} ${settings.discoveryMeetingTitle ? `only meetings whose title contains “${settings.discoveryMeetingTitle}” count` : "every matched meeting counts"}.`}
                          </p>
                        }
                      />
                    </ActionForm>
                    <ActionForm action={setCalendarLeadStatusGuardsAction} className="space-y-4">
                      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
                        <Field label="Apply from">
                          <input
                            name="from"
                            defaultValue={settings.calendarLeadStatusFrom}
                            placeholder="2026-09-18"
                            className={inputCls}
                          />
                        </Field>
                        <Field label="Cap per run">
                          <input name="cap" defaultValue={String(settings.calendarLeadStatusCap)} className={inputCls} />
                        </Field>
                      </div>
                      <SaveRow
                        note={
                          <p>
                            {cal
                              ? renameLead("The calendar sync reads fourteen days into the past, so without a floor the first run after switching this on would rewrite two weeks of lead history in one pass, the one thing here that turning it off again does not undo. ", settings.leadNoun)
                              : null}
                            Nothing starting before <span className="font-medium">Apply from</span>
                            {renameLead(" ever moves a lead, and a run that wants to move more than ", settings.leadNoun)}
                            <span className="font-medium">Cap per run</span>
                            {renameLead(" leads stops and says so in the log instead of continuing.", settings.leadNoun)}
                            {settings.calendarLeadStatus && !settings.calendarLeadStatusFrom
                              ? " No date is set, so nothing is being moved at all."
                              : ""}
                          </p>
                        }
                      />
                    </ActionForm>
                  </SettingsForms>
                </SettingsSection>
              </div>
            ) : null}

            {/* Only with CloudTalk's webhook: it is what logs the unanswered inbound
                calls this filters, so without it the list stops nothing. */}
            {features.cloudtalkWebhook() ? (
              <div id="missed-calls" className="scroll-mt-24">
                <SettingsSection
                  title="Missed-call blocklist"
                  description="Numbers that never raise a call-back task when nobody answers."
                  help="Numbers that never raise a call-back task when they ring and nobody answers. An inbound line receives calls nobody wants, the recruiter who rings every Tuesday, the survey company, and without this somebody switches the whole thing off to stop one caller. Comma-separated, in any spelling this instance can read; each is saved in its international form (+27…), so changing the dialling region later cannot drop a number or point it at somebody else. The call is still logged either way, and a blocked caller is marked as blocked rather than hidden."
                >
                  <ActionForm action={setMissedCallBlocklistAction} className="space-y-4">
                    <Field label="Numbers">
                      <input
                        name="blocklist"
                        defaultValue={settings.missedCallBlocklist.join(", ")}
                        placeholder="+27 11 555 0000, 0800123456"
                        className={inputCls}
                      />
                    </Field>
                    <SaveRow
                      note={
                        <p>
                          {settings.missedCallBlocklist.length === 0
                            ? "Nothing blocked: every missed inbound call raises a task."
                            : `${settings.missedCallBlocklist.length} number${settings.missedCallBlocklist.length === 1 ? "" : "s"} blocked.`}
                        </p>
                      }
                    />
                  </ActionForm>
                </SettingsSection>
              </div>
            ) : null}
          </OptionsGroup>

          <OptionsGroup id="deals" title={renameRecords("Opportunities and quotes", settings)}>
            {/* Which pipeline this workspace works out of. Always shown: every
                instance has one, and earlier this was a constant in the code. */}
            <div id="pipeline" className="scroll-mt-24">
              <SettingsSection
                title="Sales pipeline"
                description="The pipeline this workspace works out of."
                help={renameLead(
                  `The pipeline this workspace works out of. Every new lead is filed under its brand, however it arrives. The dashboard's stage panels read it, and so does a pipeline report an agent runs over MCP without naming one. A screen that names the won or lost stage uses this pipeline's name for it.${features.module("partners") ? " Partners see its stage names on the portal." : ""} Converting a lead does not follow it: the convert form offers every pipeline, with the first one selected. The Reports page always covers every pipeline, whatever this says.`,
                  settings.leadNoun,
                )}
              >
                <ActionForm action={setDefaultPipelineAction} className="space-y-4">
                  <Field label="Default pipeline">
                    <Select key={settings.defaultPipeline} name="defaultPipeline" defaultValue={settings.defaultPipeline}>
                      <option value="">Choose automatically</option>
                      {pipelines.map((p) => (
                        <option key={p.slug} value={p.slug}>
                          {p.brandName} · {p.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <SaveRow
                    note={
                      <p>
                        {workingPipeline
                          ? settings.defaultPipeline
                            ? `Fennec works out of ${workingPipeline.name}.`
                            : `Nothing is set, so Fennec is using ${workingPipeline.name}, the first pipeline it finds.`
                          : "This workspace has no pipeline yet. Run npm run db:bootstrap on its server to set one up."}
                      </p>
                    }
                  />
                </ActionForm>
              </SettingsSection>
            </div>

            {/* Play 18. Always shown: a won deal raises its kickoff with or without
                Corsac, and the task has to land on somebody or on everybody. */}
            <div id="kickoff" className="scroll-mt-24">
              <SettingsSection
                title="Delivery kickoff"
                description={renameRecords("Who gets the kickoff task when an opportunity is won.", settings)}
                help={renameRecords(`When an opportunity is won${sow ? ", confirmed from its signed closing agreement or moved by hand," : ","} Fennec raises one kickoff task for delivery, due the next working day, with ${sow ? "the signature date" : "the date it was won"} and the agreed start date in its title. This is who gets it.`, settings)}
              >
                <ActionForm action={setDeliveryOwnerAction} className="space-y-4">
                  <Field label="Delivery owner">
                    <Select
                      // Remounted when the stored value changes: React resets a form
                      // after its action, and a select would snap back to the value
                      // it was first drawn with while the line below names the new one.
                      key={settings.deliveryOwner}
                      name="deliveryOwner"
                      defaultValue={settings.deliveryOwner}
                    >
                      <option value="">Unassigned: the shared queue</option>
                      {settings.deliveryOwner && !deliveryOwnerKnown ? (
                        <option value={settings.deliveryOwner}>{settings.deliveryOwner} (not an active user)</option>
                      ) : null}
                      {people.map((p) => (
                        <option key={p.email} value={p.email.toLowerCase()}>
                          {p.name} ({p.email})
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <SaveRow
                    note={
                      <p>
                        {settings.deliveryOwner && deliveryOwnerKnown
                          ? `Kickoff tasks go to ${settings.deliveryOwner}.`
                          : "Kickoff tasks are unassigned: they sit in the shared queue, on everybody's home page, until somebody takes one."}
                      </p>
                    }
                  />
                </ActionForm>
              </SettingsSection>
            </div>

            {/* Quotes are core, so this is always shown, an instance that charges no
                tax leaves the rate at 0 and never sees the line. */}
            <div id="quote-tax" className="scroll-mt-24">
              <SettingsSection
                title="Tax and seller details on quotes"
                description="The tax on a new quote, and who the printed quote says it is from."
                help="What a new quote is taxed at, what that tax is called on the printed page, and who the page says the quote is from. The rate is stamped on each quote when it is made, so changing it here prices the quotes you make from now on and leaves every quote already sent exactly as the customer received it."
              >
                <SettingsForms>
                  <ActionForm action={setQuoteTaxAction} className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-[9rem_minmax(0,1fr)]">
                      <Field label="Rate %">
                        <input
                          key={settings.quoteTaxPct}
                          name="quoteTaxPct"
                          defaultValue={settings.quoteTaxPct}
                          inputMode="decimal"
                          placeholder="15"
                          className={inputCls}
                        />
                      </Field>
                      <Field label="Called">
                        <input
                          key={settings.quoteTaxLabel}
                          name="quoteTaxLabel"
                          defaultValue={settings.quoteTaxLabel}
                          placeholder="VAT"
                          className={inputCls}
                        />
                      </Field>
                    </div>
                    <SaveRow
                      note={
                        <p>
                          {Number(settings.quoteTaxPct) > 0
                            ? `A quote made now shows ${settings.quoteTaxLabel} ${settings.quoteTaxPct}% between its net and its total.`
                            : "No tax line is shown on a quote. Set a rate above to add one."}
                        </p>
                      }
                    />
                  </ActionForm>
                  <ActionForm action={setQuoteSellerDetailsAction} className="space-y-4">
                    <Field label="Seller details">
                      <textarea
                        key={settings.quoteSellerDetails}
                        name="quoteSellerDetails"
                        rows={4}
                        maxLength={500}
                        defaultValue={settings.quoteSellerDetails}
                        placeholder={"Acme Instruments Ltd\n1 Example Street, Springfield\nCompany no. 01234567 · VAT 123456789"}
                        className="fx-textarea"
                      />
                    </Field>
                    <SaveRow
                      note={
                        <p>
                          {settings.quoteSellerDetails
                            ? "Printed under the brand name on every quote, line for line, a quote already sent shows the new lines the next time it is opened. Every brand's quotes carry the same ones."
                            : "Nothing is printed under the brand name. Add the legal name, address, and registration and tax numbers a customer's accounts team asks for."}
                        </p>
                      }
                    />
                  </ActionForm>
                </SettingsForms>
              </SettingsSection>
            </div>

            {/* Play 17. Only with a Corsac key: without one nothing reads these. */}
            {features.corsacPaper() ? (
              <div id="paper-templates" className="scroll-mt-24">
                <SettingsSection
                  title="Agreements drawn at the stage"
                  description="The Corsac templates an opportunity's agreements are drawn from."
                  help="The Corsac templates each agreement kind of a deal's pipeline is drawn from, at the stage that prepares it, and which box on each takes which Fennec fact. A kind with no template is never drawn. Each template must be shared with the organisation in Corsac, and this instance's key must be the organisation service identity's. Registered name, number and address are left for the counterparty to fill: Fennec does not hold them."
                >
                  <SettingsForms>
                    <Suspense fallback={<p className="text-xs text-muted-foreground">Asking Corsac about each template…</p>}>
                      <PaperTemplateCheck configured={settings.paperTemplates} />
                    </Suspense>
                    <Suspense fallback={<p className="text-xs text-muted-foreground">Asking Corsac for its templates…</p>}>
                      <PaperTemplatePicker templates={settings.paperTemplates} fields={settings.paperFields} />
                    </Suspense>
                    <details className="space-y-4">
                      <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Edit as text</summary>
                    <ActionForm action={setPaperTemplatesAction} className="space-y-4">
                      <Field label="Templates">
                        <input
                          name="templates"
                          defaultValue={settings.paperTemplates.join(", ")}
                          placeholder="nda=doc_1a2b, sow=doc_3c4d"
                          className={inputCls}
                        />
                      </Field>
                      <SaveRow />
                    </ActionForm>
                    <ActionForm action={setPaperFieldsAction} className="space-y-4">
                      <Field label="Field map">
                        <textarea
                          name="fields"
                          rows={5}
                          defaultValue={settings.paperFields.join(",\n")}
                          placeholder={"doc_1a2b.role.counterparty=Receiving Party,\ndoc_1a2b.role.us=Our company,\ndoc_1a2b.counterparty_name=fld_33"}
                          className="fx-textarea font-mono text-xs"
                        />
                      </Field>
                      <SaveRow
                        note={
                          <p>
                            {settings.paperTemplates.length === 0
                              ? "No templates, so no agreement is drawn."
                              : `${settings.paperTemplates.length} template${settings.paperTemplates.length === 1 ? "" : "s"}, ${settings.paperFields.length} mapping${settings.paperFields.length === 1 ? "" : "s"}.`}
                          </p>
                        }
                      />
                    </ActionForm>
                    </details>
                    <ActionForm action={setPaperSubjectFromCallsAction} className="space-y-4">
                      <label className="flex items-start gap-3 text-sm">
                        <input
                          type="checkbox"
                          name="fromCalls"
                          defaultChecked={settings.paperSubjectFromCalls}
                          // Without a model there is nothing to switch on; an option already on can still be turned off.
                          disabled={!features.llm() && !settings.paperSubjectFromCalls}
                          className={checkCls}
                        />
                        <span>
                          <span className="font-semibold">Write the purpose line from the calls</span>
                          <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                            On, one model pass reads the deal&apos;s call and meeting transcripts and writes the NDA&apos;s purpose
                            (and the {closingPaper}&apos;s scope) in one sentence, shown on the deal with the lines it was drawn from and
                            left editable. Off, the template&apos;s own general wording stays. The purpose line defines what the
                            NDA covers, so read what it writes on real deals before switching this on.
                            {!features.llm() && !settings.paperSubjectFromCalls ? ` Not available yet: this server has no model to ask. ${AI_OFF_WORDS}.` : ""}
                          </span>
                        </span>
                      </label>
                      <SaveRow
                        note={settings.paperSubjectFromCalls && !features.llm() ? (
                            <p className="text-xs font-medium text-danger-600" role="alert">
                              Nothing is written from the calls yet: this server has no model to ask, so the template&apos;s own
                              wording stays. {AI_OFF_WORDS}; that is set in the server&apos;s environment and takes a restart.
                            </p>
                          ) : null
                        }
                      />
                    </ActionForm>
                  </SettingsForms>
                </SettingsSection>
              </div>
            ) : null}

            {/* Play 15. Only once Corsac's webhook is registered: without it no view
                ever arrives, and a switch for nothing is a switch somebody flips. */}
            {features.corsacActivity() ? (
              <div id="view-alerts" className="scroll-mt-24">
                <SettingsSection
                  title="Tell the owner when a signer opens a document"
                  description="A pop-up or an email for the owner the moment a signer opens a document."
                  help="Corsac tells Fennec the moment a signer first opens a document. Every such view already lands on the deal's timeline; these decide whether it also pops up on the deal owner's phone while the document is still on the buyer's screen, and whether it emails them. On a deal nobody owns, both go to whoever is chosen below. The pop-up names the person, the document and when; the email also names the deal and links to it. Neither carries the signer's address or anything about what they read."
                >
                  <SettingsForms>
                    <ActionForm action={setCorsacViewPushAction} className="space-y-4">
                      <label className="flex items-start gap-3 text-sm">
                        <input
                          type="checkbox"
                          name="corsacViewPush"
                          defaultChecked={settings.corsacViewPush}
                          className={checkCls}
                        />
                        <span>
                          <span className="font-semibold">Pop up on the owner's phone</span>
                          <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                            Only while the document is still unsigned, it is checked again the moment before anything is sent.
                            Working hours only: a view at 02:00 waits for one summary the next working morning. Leave it off for
                            the first few days and read the timeline lines instead; a pop-up that fires on the wrong deal once is
                            ignored for ever after.
                          </span>
                        </span>
                      </label>
                      <SaveRow
                        note={settings.corsacViewPush && !features.push() ? (
                            <p className="text-xs font-medium text-danger-600" role="alert">
                              No phone rings yet: this server has no web push. Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY in its
                              environment and restart it.
                            </p>
                          ) : null
                        }
                      />
                    </ActionForm>
                    <ActionForm action={setCorsacViewPushUnownedAction} className="space-y-4">
                      <Field label="Who hears about opens on a deal nobody owns">
                        <Select
                          // Remounted on save, for the reason the Delivery owner select gives.
                          key={settings.corsacViewPushUnowned}
                          name="corsacViewPushUnowned"
                          defaultValue={settings.corsacViewPushUnowned}
                        >
                          <option value="">Every manager</option>
                          {settings.corsacViewPushUnowned && !viewPushUnownedKnown ? (
                            <option value={settings.corsacViewPushUnowned}>
                              {settings.corsacViewPushUnowned} (not an active user)
                            </option>
                          ) : null}
                          {people.map((p) => (
                            <option key={p.email} value={p.email.toLowerCase()}>
                              {p.name} ({p.email})
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <SaveRow
                        note={
                          <p>
                            {settings.corsacViewPushUnowned && viewPushUnownedKnown
                              ? `An open on a deal nobody owns goes to ${settings.corsacViewPushUnowned}, and nobody else.`
                              : "An open on a deal nobody owns goes to every manager."}{" "}
                            A deal whose owner has left counts as nobody&apos;s. A signed {closingPaper} on an unowned deal still goes to the
                            managers.
                          </p>
                        }
                      />
                    </ActionForm>
                    <ActionForm action={setDocumentOpenEmailAction} className="space-y-4">
                      <fieldset className="space-y-2 text-sm">
                        <legend className="font-semibold">Email the owner when a signer opens a document</legend>
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          Only for agreements Fennec drew in Corsac, on an open deal, once per signer per document, at any hour
                          and whether or not the pop-up is on. Needs Corsac agreements and outbound email.
                        </p>
                        <div className="flex flex-wrap gap-4 pt-1">
                          {paperKinds.map(({ key: kind, label }) => (
                            <label key={kind} className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                name="documentOpenEmail"
                                value={kind}
                                defaultChecked={settings.documentOpenEmail.includes(kind)}
                                className={checkCls}
                              />
                              {label}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      {/* The email needs a document Fennec drew: a view of one made by
                          hand carries no kind, and queues nothing. */}
                      <SaveRow
                        note={settings.documentOpenEmail.length > 0 && !features.corsacPaper() ? (
                            <p className="text-xs font-medium text-danger-600" role="alert">
                              Nobody is emailed yet: this server draws no agreements in Corsac, and only an agreement Fennec drew sends
                              one. Ask whoever runs this server to{" "}
                              {adminOrigin ? <a className="underline" href={`${adminOrigin}/products`}>connect Corsac</a> : "connect Corsac"}.
                            </p>
                          ) : settings.documentOpenEmail.length > 0 && !features.email() ? (
                            <p className="text-xs font-medium text-danger-600" role="alert">
                              Nobody is emailed yet: this server has no mail provider. Set RESEND_API_KEY in its environment and
                              restart it.
                            </p>
                          ) : (
                            <p>
                              {settings.documentOpenEmail.length > 0
                                ? `The owner is emailed the moment a signer first opens the ${settings.documentOpenEmail.map((kind) => kind.toUpperCase()).join(" or ")}.`
                                : "Nobody is emailed when a signer opens a document."}
                            </p>
                          )
                        }
                      />
                    </ActionForm>
                  </SettingsForms>
                </SettingsSection>
              </div>
            ) : null}
          </OptionsGroup>

          <OptionsGroup id="counting" title="Counting and dates">
            {/* Which channels count as outreach is set where they are picked (PROC-13): a pointer, not a second control. */}
            <div id="outreach-channels" className="scroll-mt-24">
              <SettingsSection
                title="Outreach channels"
                description={renameLead("Which channels count towards people approached and outreach per day is set beside the channels in a lead's Log activity: Edit channels…, then Counts as outreach.", settings.leadNoun)}
                actions={
                  <Link href="/leads" className={buttonClass({ variant: "secondary", size: "sm" })}>
                    {renameLead("Open Leads", settings.leadNoun)}
                  </Link>
                }
              >
                <p className="text-xs text-muted-foreground">
                  Counted now: {settings.outreachChannels.map((c) => ({ calls: "calls", emails: "emails", linkedin: "LinkedIn messages" })[c]).join(", ")}.
                </p>
              </SettingsSection>
            </div>

            {/* Always shown: targets are core, and every instance counted in calendar
                years and quarters until this was a setting. */}
            <div id="financial-year" className="scroll-mt-24">
              <SettingsSection
                title="Financial year"
                description="The month Year targets start in."
                help="The month Year targets start in; quarters are the three-month blocks counted from it. Month targets are calendar months whatever this says. A target keeps the window it was saved under, so after changing this, set this year's and this quarter's targets again."
              >
                <ActionForm action={setFiscalYearStartAction} className="space-y-4">
                  <Field label="Starts in">
                    <Select
                      key={settings.fiscalYearStartMonth}
                      name="fiscalYearStartMonth"
                      defaultValue={String(settings.fiscalYearStartMonth)}
                    >
                      {MONTHS.map((name, i) => (
                        <option key={name} value={String(i + 1)}>
                          {name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <SaveRow
                    note={
                      <p>
                        Years run {MONTHS[fyStart]} to {MONTHS[(fyStart + 11) % 12]}; quarters start in{" "}
                        {fyQuarters.slice(0, 3).join(", ")} and {fyQuarters[3]}.
                      </p>
                    }
                  />
                </ActionForm>
              </SettingsSection>
            </div>

            <div id="date-format" className="scroll-mt-24">
              <SettingsSection
                title="Date format"
                description="How a date reads across Fennec."
                help="How a date reads across Fennec: lists, cards, record pages, tooltips, quotes and the partner portal. Times stay on the 24-hour clock and “3d ago” stays as it is. A date field you type into shows the browser's own format."
              >
                <ActionForm action={setDateFormatAction} className="space-y-4">
                  <Field label="Dates read as">
                    <Select key={settings.dateFormat} name="dateFormat" defaultValue={settings.dateFormat}>
                      {DATE_FORMATS.map((format) => (
                        <option key={format} value={format}>
                          {`${format}, as ${formatDateAs(new Date(), format, businessTimeZone())}`}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <SaveRow />
                </ActionForm>
              </SettingsSection>
            </div>
          </OptionsGroup>

          <OptionsGroup id="companies" title="Companies">
            <div id="company-sizes" className="scroll-mt-24">
              <PicklistsLink
                title="Company sizes"
                description="What the Company size dropdown offers, with each band's label, colour, order and the default, is edited on Settings → Picklists."
              />
            </div>

            {/* Always shown: brand kits are core, and every instance reads company
                websites until somebody here says otherwise. */}
            <div id="brand-kit" className="scroll-mt-24 space-y-6">
              <SettingsSection
                title="Read a new company's brand kit from its website"
                description="Fetch a company's logo, colours and fonts once it has a website."
                help={`When a company gains a website, created with one, imported, captured, or given one later, Fennec reads its homepage in the background for the logo, colours and fonts on its Brand kit card${arc ? ", which is also what Arctic co-brands meetings with" : ""}. That is up to twelve requests to the company's own site, each naming this instance's address.`}
              >
                <ActionForm action={setBrandKitAutoScrapeAction} className="space-y-4">
                  <label className="flex items-start gap-3 text-sm">
                    <input
                      type="checkbox"
                      name="brandKitAutoScrape"
                      defaultChecked={settings.brandKitAutoScrape}
                      className={checkCls}
                    />
                    <span>
                      <span className="font-semibold">Read the website when a company gets one</span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                        Off, nothing is fetched unless somebody asks: the Scrape now / Refresh button on a company&apos;s
                        Brand kit card and the refresh_company_brand_kit tool still read its site. A kit already read stays as it is, and a company
                        nobody has read has no kit{arc ? ", so Arctic gets none for its meetings" : ""}.
                      </span>
                    </span>
                  </label>
                  <SaveRow />
                </ActionForm>
              </SettingsSection>
              <SettingsSection
                title="Company websites from email addresses"
                description="Fill in a missing website from the company's work email addresses."
                help="Most companies arrive with no website, and without one there is nowhere to read a logo from. Their people's work email addresses usually name it."
              >
                <ActionForm action={setCompanyWebsiteFromEmailAction} className="space-y-4">
                  <label className="flex items-start gap-3 text-sm">
                    <input type="checkbox" name="companyWebsiteFromEmail" defaultChecked={settings.companyWebsiteFromEmail} className={checkCls} />
                    <span>
                      <span className="font-semibold">Fill in a missing website from its people&apos;s email domain</span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                        Only when every work address at the company uses one domain, the domain answers, and nobody at another company uses it. Public and internet-provider mailboxes never count. The company page marks the website as from email, and editing it replaces it.
                      </span>
                    </span>
                  </label>
                  <SaveRow />
                </ActionForm>
              </SettingsSection>
              <SettingsSection
                title="Logo services"
                description="Your own key for a logo service, for websites that give no logo."
                help="Optional, and off until you add your own key. When a company's website gives no usable logo (it blocks readers, or declares no icon), a logo service can fill the gap. Both services allow their logos only as links loaded by each viewer's browser, so Fennec never downloads or stores them, and the viewer's browser tells the service which company domain it is showing."
              >
                <ActionForm action={setLogoServicesAction} className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Brandfetch client ID">
                      <input name="brandfetchClientId" defaultValue={settings.brandfetchClientId} autoComplete="off" className={inputCls} />
                    </Field>
                    <Field label="Logo.dev publishable key">
                      <input name="logoDevKey" defaultValue={settings.logoDevKey} placeholder="pk_…" autoComplete="off" className={inputCls} />
                    </Field>
                  </div>
                  <SaveRow
                    note={
                      <p>
                        Brandfetch is used first when both are set: its Logo API is free and asks for no credit, but sees this instance&apos;s address with each logo. Logo.dev&apos;s free plan asks a commercial product for a link back to Logo.dev. Logos found before a key changes keep their link until the backfill below runs again.
                      </p>
                    }
                  />
                </ActionForm>
              </SettingsSection>
              <SettingsSection
                title="Contact photos"
                description="Find missing profile photos."
                help="Existing photos are kept, whatever their source, and each match records where it came from in the contact timeline."
              >
                <SettingsForms>
                  <ActionForm action={setContactPhotoAutoScrapeAction} className="space-y-4">
                    <label className="flex items-start gap-3 text-sm">
                      <input type="checkbox" name="contactPhotoAutoScrape" defaultChecked={settings.contactPhotoAutoScrape} className={checkCls} />
                      <span>
                        <span className="font-semibold">Find photos on company team pages automatically</span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">Runs when a named contact is added or a company gains a website. People without a confident match keep their initials. No enrichment credits are used.</span>
                      </span>
                    </label>
                    <SaveRow />
                  </ActionForm>
                  <ActionForm action={setGravatarPhotosAction} className="space-y-4">
                    <label className="flex items-start gap-3 text-sm">
                      <input type="checkbox" name="gravatarPhotos" defaultChecked={settings.gravatarPhotos} className={checkCls} />
                      <span>
                        <span className="font-semibold">Look up photos on Gravatar</span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                          Sends Gravatar a SHA-256 hash of each contact&apos;s email address, never the address, and keeps the photo its owner chose there. Also shows team members&apos; Gravatar photos. Off, nothing is sent to Gravatar.
                        </span>
                      </span>
                    </label>
                    <SaveRow />
                  </ActionForm>
                </SettingsForms>
              </SettingsSection>
              <SettingsSection
                title="Find logos and photos now"
                description="Look again for every missing logo and photo, with the switches above."
              >
                <ActionForm action={findLogosAndPhotosAction} className="space-y-4">
                  <SaveRow
                    label="Find logos and photos"
                    note={
                      <p>
                        {`${coverage.companiesWithLogo} of ${coverage.companies} companies show a logo (${coverage.companiesWithoutWebsite} have no website), and ${coverage.peopleWithPhoto} of ${coverage.people} people show a photo. This reads every company without a logo again, filling in websites from email addresses where allowed, and looks for every missing photo.`}
                      </p>
                    }
                  />
                </ActionForm>
              </SettingsSection>
            </div>

            {/* The client record's one setting, with the documents module. */}
            {features.module("documents") ? (
              <div id="confidential-documents" className="scroll-mt-24">
                <SettingsSection
                  title="Confidential documents"
                  description={renameRecords("Who can open a document marked confidential on a company or an opportunity.", settings)}
                  help="A document is confidential when somebody marks it so, or on arrival when its text holds something shaped like a password, a key or a token. Only managers see it to start with: it leaves everybody else's Documents cards, and their reads, downloads and agents' reads of it are refused. A team that works from one record can let everyone see it. The kinds a document can be and the topics a decision can be about are edited beside their pickers, on the Documents and Decisions cards (Edit list…)."
                >
                  <ActionForm action={setConfidentialDocumentsAction} className="space-y-4">
                    <Field label="Confidential documents are visible to">
                      <Select key={settings.confidentialDocumentsVisibleTo} name="visibleTo" defaultValue={settings.confidentialDocumentsVisibleTo}>
                        <option value="admins">Managers only (the default)</option>
                        <option value="everyone">Everyone</option>
                      </Select>
                    </Field>
                    <SaveRow />
                  </ActionForm>
                </SettingsSection>
              </div>
            ) : null}

            {/* Phase 2 (Library): where client documents live, with the documents module. */}
            {features.module("documents") ? (
              <div id="client-documents" className="scroll-mt-24">
                <SettingsSection
                  title="Client documents"
                  description="Where a client's documents live: here, or in each client's space in Vulpes Library."
                  help={renameRecords(
                    "Here, every document sits on its company and opportunity, as it always has. In Vulpes, each client has a client space there, made for it automatically by the rule below, and the company page links to it in place of its Documents card: everyone who can open a client's space in Vulpes reads that client's documents there. A new instance that starts connected to Vulpes keeps its documents there from the first day; one that is not connected, or was set up before, keeps them here until somebody chooses. New documents are saved in Vulpes; a confidential one is still added here. Moving the documents here takes each with all its versions, a confidential one marked so (shown to managers only here, it goes only into a client space nobody but managers reads); retired ones, and ones holding what looks like a credential, stay.",
                    settings,
                  )}
                >
                  <SettingsForms>
                    <ActionForm action={setClientDocumentsAction} className="space-y-4">
                      <Field label="Client documents live">
                        <Select key={settings.clientDocumentsIn} name="documentsIn" defaultValue={settings.clientDocumentsIn}>
                          <option value="fennec">Here</option>
                          <option value="library" disabled={libraryIssue !== null && settings.clientDocumentsIn !== "library"}>
                            In Vulpes
                          </option>
                        </Select>
                      </Field>
                      {libraryIssue ? <p className="text-xs leading-relaxed text-muted-foreground">{libraryIssue}</p> : null}
                      {settings.clientDocumentsIn === "fennec" ? (
                        <label className="flex items-start gap-3 text-sm">
                          <input type="hidden" name="fileInLibraryShown" value="1" />
                          <input
                            type="checkbox"
                            name="fileInLibrary"
                            defaultChecked={settings.fileDocumentsInLibrary}
                            disabled={libraryIssue !== null && !settings.fileDocumentsInLibrary}
                            className={checkCls}
                          />
                          <span>
                            <span className="font-semibold">File a copy of each document in Vulpes</span>
                            <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                              Every new version saved here is also filed in the client&apos;s space in Vulpes, with a link back, and
                              everyone who can open that space reads it there. The document still lives here. Confidential documents, and versions holding what looks like a credential, are
                              never filed.
                            </span>
                          </span>
                        </label>
                      ) : null}
                      <Field label="A company gets its client space in Vulpes">
                        <Select key={settings.clientSpacesFor} name="spacesFor" defaultValue={settings.clientSpacesFor}>
                          <option value="first_opportunity">{renameRecords("Once it has an opportunity (the default)", settings)}</option>
                          <option value="every_company">As soon as it is added</option>
                          <option value="none">Never by itself</option>
                        </Select>
                      </Field>
                      <SaveRow />
                    </ActionForm>
                    {settings.clientDocumentsIn === "library" ? (
                      <ActionForm action={moveDocumentsToLibraryAction} className="space-y-4">
                        <SaveRow
                          label="Move documents to Vulpes"
                          note={<p>Moves every document that may leave here into its client&apos;s space, with all its versions, each in the background. Press again to see how far it has got; nothing moves twice.</p>}
                        />
                      </ActionForm>
                    ) : null}
                  </SettingsForms>
                </SettingsSection>
              </div>
            ) : null}
          </OptionsGroup>

          <OptionsGroup id="lists" title="Lists">
            <div id="columns" className="scroll-mt-24">
              <SettingsSection
                title="Columns"
                description="Which columns each list shows, for everybody on this instance."
                help="Which columns each list page shows. Untick one and it is gone from the table and the cards for everybody on this instance, the data is untouched, and the record still carries it. Exports keep every column on purpose, so a file somebody opens next year is not missing a field because of a display choice made today. The first column links to the record and is always shown."
              >
                <ActionForm action={setHiddenColumnsAction} className="space-y-4">
                  <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {LIST_NAMES.filter((list) => {
                      const module = LIST_MODULE[list];
                      return !module || features.module(module);
                    }).map((list) => {
                      const shows = columnsShown(settings.hiddenColumns, list);
                      return (
                        <fieldset key={list} className="rounded-xl border border-border p-3">
                          <legend className="px-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                            {renameRecords(LIST_TITLES[list] ?? list, settings)}
                          </legend>
                          {/* Which lists this form drew. A fieldset is absent when its
                              module is off, and the action must not read that absence
                              as every box unticked. */}
                          <input type="hidden" name="list" value={list} />
                          <div className="space-y-1.5">
                            {columnsOf(list).map((column) => (
                              <label
                                key={column}
                                className="flex items-center gap-2 text-sm text-muted-foreground has-checked:text-foreground"
                              >
                                <input
                                  type="checkbox"
                                  name="show"
                                  value={`${list}.${column}`}
                                  defaultChecked={!hideable(column) || shows(column)}
                                  disabled={!hideable(column)}
                                  className="size-4 accent-[var(--fx-accent-fill)]"
                                />
                                {renameRecords(columnLabel(list, column), settings)}
                                {hideable(column) ? null : (
                                  <span className="text-xs text-muted-foreground/60">(always)</span>
                                )}
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      );
                    })}
                  </div>
                  <SaveRow />
                </ActionForm>
              </SettingsSection>
            </div>
          </OptionsGroup>

          <OptionsGroup id="partners" title={renameRecords("Partners", settings)}>
            {features.module("partners") ? (
              <div id="partner-form" className="scroll-mt-24">
                <SettingsSection
                  title="Partner referral form"
                  description={renameLead("The form a partner fills in to upload a lead from the portal.", settings.leadNoun)}
                  help={renameLead(
                    "The Pampas form key a referral partner fills in to upload a lead from the portal. Blank, the default, means the portal offers no Upload a lead page at all, which is right until the form exists. The form must name this instance's own address in its Allowed origins list, or a browser will refuse to draw it inside the portal.",
                    settings.leadNoun,
                  )}
                >
                  <ActionForm action={setPartnerLeadFormAction} className="space-y-4">
                    <Field label="Form key">
                      <input name="formKey" defaultValue={settings.partnerLeadForm} placeholder="partner-lead" className={inputCls} />
                    </Field>
                    <SaveRow
                      note={settings.partnerLeadForm && uploadBlocker ? (
                          <p className="text-xs font-medium text-danger-600" role="alert">
                            {renameLead(
                              uploadBlocker === "forms_origin"
                                ? "Partners cannot see Upload a lead yet: this server does not know where the form lives. Set PAMPAS_ORIGIN (or CODEFOX_APEX) in its environment and restart it."
                                : "Partners cannot see Upload a lead yet: every upload arrives through the website webhook, and this server has no secret for it. Set WEBSITE_WEBHOOK_SECRET (the secret Pampas' Fennec pairing signs each upload with) in its environment and restart it.",
                              settings.leadNoun,
                            )}
                          </p>
                        ) : (
                          <p>
                            {renameLead(
                              settings.partnerLeadForm
                                ? "Partners see Upload a lead in their portal navigation."
                                : "Partners see no Upload a lead page.",
                              settings.leadNoun,
                            )}
                          </p>
                        )
                      }
                    />
                  </ActionForm>
                </SettingsSection>
              </div>
            ) : null}

            {features.module("partners") ? (
              <div id="referral-alerts" className="scroll-mt-24">
                <SettingsSection
                  title="Referral alert inbox"
                  description={renameLead("Who is emailed the moment a partner uploads a lead.", settings.leadNoun)}
                  help={renameLead(
                    // The pop-up needs web push; without it there is none to promise.
                    `Told the moment a partner uploads a lead, with the mobile number as a link you can tap to dial. An inbox rather than a person, so it survives somebody being on a plane. Blank sends no mail; ${features.push() ? "the browser pop-up still fires and " : ""}the lead is created either way, because notification is never on the write path.`,
                    settings.leadNoun,
                  )}
                >
                  <ActionForm action={setReferralAlertEmailAction} className="space-y-4">
                    <Field label="Email address">
                      <input
                        name="inbox"
                        type="email"
                        defaultValue={settings.referralAlertEmail}
                        placeholder="sales@yourcompany.com"
                        className={inputCls}
                      />
                    </Field>
                    <SaveRow
                      note={settings.referralAlertEmail && !features.email() ? (
                          <p className="text-xs font-medium text-danger-600" role="alert">
                            Nothing is mailed to {settings.referralAlertEmail}: this server has no mail provider. Set RESEND_API_KEY
                            in its environment and restart it.
                          </p>
                        ) : (
                          <p>
                            {settings.referralAlertEmail
                              ? `Referrals are mailed to ${settings.referralAlertEmail}.`
                              : "No mail is sent for a partner referral."}
                          </p>
                        )
                      }
                    />
                  </ActionForm>
                </SettingsSection>
              </div>
            ) : null}

            {/* What a referral partner is capped at and told. These were MCP-only, so
                an admin without an agent could neither see nor change the terms the
                portal prints to third parties. Gated like the portal section below. */}
            {features.module("partners") ? (
              <div id="partner-commission" className="scroll-mt-24">
                <SettingsSection
                  title="Partner commission"
                  description="What a referral partner earns, and what they are told about it."
                  help="What a referral partner earns on a deal they introduced, and what they are told about it. A partner's share is carved out of the pool: a confirmed share can be at most the pool, the deal page shows what is left as the sales share (Pool 10% = 4% partner + 6% sales), and the share it suggests on a new deal is the pool split equally, in two when the partner's owner is a manager, in three otherwise. All three are read live, so a change reaches every deal page and every partner at once."
                >
                  <SettingsForms>
                    <ActionForm action={setPartnerCommissionPoolAction} className="space-y-4">
                      <Field label="Pool %" className="max-w-40">
                        <input
                          name="poolPct"
                          type="number"
                          // Loose enough for every pool the registry takes, which MCP
                          // can store to two decimals: a stored 12.5 must still save.
                          step="any"
                          min="0"
                          max="100"
                          required
                          defaultValue={String(settings.partnerCommissionPoolPct)}
                          className={inputCls}
                        />
                      </Field>
                      <SaveRow
                        note={
                          <p>
                            0 to 100, up to two decimals. 0 means no pool: a share can be anything up to 100 and no sales share is
                            shown. A share already confirmed keeps its number while the sales share beside it follows the pool, so a
                            pool lowered below it shows that deal a negative sales share.
                          </p>
                        }
                      />
                    </ActionForm>
                    <ActionForm action={setReferralPeriodAction} className="space-y-4">
                      <Field label="Months" className="max-w-40">
                        <input
                          name="periodMonths"
                          type="number"
                          step="1"
                          min="1"
                          max="120"
                          required
                          defaultValue={String(settings.referralPeriodMonths)}
                          className={inputCls}
                        />
                      </Field>
                      <SaveRow
                        note={
                          <p>
                            How many months a referral earns commission, counted from the date revenue is first collected from the
                            client. A deal&apos;s end date, its payouts&apos; past-period flags and the windows on the partner portal
                            all follow it.
                          </p>
                        }
                      />
                    </ActionForm>
                    <ActionForm action={setPartnerTermsNoteAction} className="space-y-4">
                      <Field label="Condition">
                        <input
                          name="termsNote"
                          maxLength={200}
                          defaultValue={settings.partnerTermsNote}
                          placeholder="as long as the partner agreement is in force"
                          className={inputCls}
                        />
                      </Field>
                      <SaveRow
                        note={
                          <p>
                            The end of the sentence partners read on the portal: “Commission runs for{" "}
                            {settings.referralPeriodMonths} month{settings.referralPeriodMonths === 1 ? "" : "s"} from the date we
                            first collect revenue, …”. Leave off the full stop; the sentence supplies one. Blank states the period
                            alone.
                          </p>
                        }
                      />
                    </ActionForm>
                  </SettingsForms>
                </SettingsSection>
              </div>
            ) : null}

            {/* The one knob here that is not about a dropdown, and it belongs to an
                optional module, so on an instance with partners switched off the
                section is absent rather than offering a choice about a portal that
                does not answer. `set_setting` can still write the key; this is the
                screen, and a screen for a module you do not have is noise. */}
            {features.module("partners") ? (
              <div id="portal" className="scroll-mt-24">
                <SettingsSection
                  title="Partner portal"
                  description="What a referral partner sees about a deal they introduced, from the Qualified stage onward."
                >
                  <ActionForm action={setPortalShowDealValueAction} className="space-y-4">
                    <label className="flex items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        name="showDealValue"
                        defaultChecked={settings.portalShowDealValue}
                        className={checkCls}
                      />
                      <span>
                        <span className="font-semibold">Partners see deal value</span>
                        <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                          On, a partner sees what each deal they referred is worth, which is what their
                          commission is a percentage of. Off, they see a count of deals and their own
                          payouts, and no deal values at all.
                        </span>
                      </span>
                    </label>
                    <SaveRow />
                  </ActionForm>
                  {/* A step's own word for partners: Codefox's "Discovery held" lives here as data. */}
                  <ActionForm action={setPortalStepWordsAction} className="mt-6 space-y-3">
                    <label className="block text-sm">
                      <span className="font-semibold">Step names partners read</span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                        Comma-separated “step=Name” pairs, e.g. discovery_held=Site survey done. Steps: {LADDER_RUNGS.join(", ")}.
                        A step left out reads your own stage name where you renamed it, else the portal&apos;s.
                      </span>
                      <input name="portalStepWords" defaultValue={settings.portalStepWords.join(", ")} className={`${inputCls} mt-2 w-full`} />
                    </label>
                    <SaveRow />
                  </ActionForm>
                </SettingsSection>
              </div>
            ) : null}
          </OptionsGroup>
        </div>

        {/* On a wide screen the index stands beside the cards, grouped as they are. */}
        <nav aria-label="Options sections" className="sticky top-6 hidden self-start xl:block">
          <p className="mb-2 px-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">On this page</p>
          {index.map((group) => (
            <div key={group.id} className="mb-3">
              <a href={`#${group.id}`} className="block rounded-md px-2 py-1 text-xs font-semibold text-foreground hover:bg-secondary">
                {group.title}
              </a>
              {group.sections.map((section) => (
                <a
                  key={section.id}
                  href={`#${section.id}`}
                  className="block truncate rounded-md px-2 py-1 pl-4 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  {section.label}
                </a>
              ))}
            </div>
          ))}
        </nav>
      </div>
    </div>
  );
}
