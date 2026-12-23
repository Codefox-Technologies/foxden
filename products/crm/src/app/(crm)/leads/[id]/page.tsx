import { OfferMeeting } from "@/components/arctic/offer-meeting";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  CalendarClock,
  ListChecks,
  Mail,
  MapPin,
  MessagesSquare,
  NotebookPen,
  Pencil,
  Phone,
  PhoneCall,
  Plus,
  Smartphone,
  Timer,
} from "lucide-react";
import { db } from "@/db/client";
import { businessTimeZone, env, features } from "@/config/env";
import { callButtonMode, withCape } from "@/modules/calls/cape-dial";
import { recordTitle, requireUser } from "@/lib/session";
import { enumParam, hrefWith } from "@codefox/shared/list/params";
import { getLeadDetail } from "@/modules/leads/repository";
import { getAttributionOptions } from "@/modules/partners/repository";
import { getContactWithCompany } from "@/modules/contacts/repository";
import { convertChoices } from "@/modules/deals/contacts";
import { listCompanyPickerOptions } from "@/modules/companies/repository";
import { listUsers } from "@/modules/auth/service";
import { timelineFor } from "@/modules/activities/service";
import { tasksForSubject } from "@/modules/tasks/service";
import { leadStageHistory } from "@/modules/leads/stage-history";
import { ACTIVITY_GROUPS, TRAIL_MOVES, dwellLabel, touchGroup, journeySteps, stageTrail } from "@/modules/leads/detail-summary";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { Badge, OptionLabel, formatDate, formatDateTime, timeAgo } from "@/components/ui";
import { agentNoteSummary } from "@/lib/agent-notes";
import { externalHref } from "@/lib/utils";
import { pageParam } from "@/lib/pager";
import { AgentFeedbackButton } from "@/components/agent-feedback";
import { Popup } from "@/components/popup";
import { GooglePanel } from "@/components/google-panel";
import { SwiftCard } from "@/components/swift/card";
import { CompanyMark } from "@/components/company-mark";
import { RecordActivity } from "@/components/record/activity";
import { RecordCommitments, type Attention } from "@/components/record/commitments";
import { RecordMenu } from "@/components/record/record-menu";
import { OwnerPicker } from "@/components/record/owner-picker";
import { ReferralPartner } from "@/components/record/referral-partner";
import { StageTrail } from "@/components/record/stage-trail";
import { StageTimesCard } from "@/components/record/stage-times";
import { recordCycleTimes } from "@/modules/reporting/cycle-times";
import { ContactChips, Fact, Facts, MetricStrip, RecordCard, RecordColumns, RecordHeader, Unset } from "@/components/record/parts";
import { FieldsCard } from "@/components/record/custom-fields";
import { AgreedCard } from "@/components/agreed/card";
import { recordColumn } from "@/components/record/layout";
import { LayoutEditing } from "@/components/record/layout-editor";
import { layoutFor } from "@/modules/settings/record-cards";
import { ownRecordLayout } from "@/modules/settings/record-layout";
import { EditLayoutButton } from "@/components/record/edit-layout-button";
import { toTaskItems } from "@/lib/task-items";
import { humanizeOption, lookOf, optionsWithStored } from "@/modules/leads/constants";
import { picklistLooks } from "@/modules/settings/picklists";
import { leadStages, offeredOptions, optionLists } from "@/modules/settings/option-lists";
import { callOutcomeFits, outcomePhase } from "@/modules/leads/call-outcomes";
import { EditOptionList } from "@/components/edit-option-list";
import { isWorkingStage, REOPEN_STAGES, reopenRefusal } from "@/modules/leads/service";
import { StageJourney } from "./stage-journey";
import { ladderOf } from "@/modules/leads/stage-roles";
import { NavAs } from "@/components/nav-as";
import { boardStages } from "@/modules/leads/discovery";
import { DisqualifyLeadForm, ReopenLeadForm } from "./disqualify-form";
import { ResponsiveModal } from "@/components/responsive-modal";
import { businessDateString } from "@/common/business-days";
import { QualifyLeadForm } from "../qualify-form";
import { LeadCommLog } from "../comm-log";
import { EditContactForm } from "../../contacts/[id]/edit-contact-form";
import { EnrichButton } from "@/components/enrich-button";
import { TestBadge } from "@/components/test-record";
import { MeetingsBox } from "@/components/meetings-box";
import { AddMeetingForm, MeetingOutcomeForm } from "@/components/meeting-forms";
import { nextMeetings } from "@/modules/integrations/arctic/booking";
import { listLeadMeetings } from "@/modules/meetings/service";
import { unrecordedMeeting } from "@/modules/meetings/rules";
import { CallButton } from "../../contacts/call-button";
import { dialState } from "@/modules/calls/blocked-numbers";
import { cloudtalkApiReady } from "@/modules/calls/click-to-call";
import { getSettings } from "@/modules/settings/registry";
import { renameOpportunity } from "@/modules/leads/noun";
import { MeetingTimingsSetting } from "../../card-setting";
import { LEAD_LADDER, requiredNow } from "@/modules/data-model/required-fields";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { stageLabel } from "@/modules/leads/stage-labels";
import { addLeadAsPartnerLeadAction, assignLeadAction, patchLeadFieldAction } from "../actions";
import { enrichContactAction, patchContactFieldAction } from "../../contacts/actions";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { buttonClass } from "@brand/react/controls";
import { Textarea } from "@/components/ui";
import { ModalFooter, ModalRecord } from "@/components/modal";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { dateLocale } from "@/common/date-format";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";

// Cached per request so the tab title and the page body share one query.
const leadDetail = cache((id: string) => getLeadDetail(db, id));

// The activity reads a page at a time, as on the opportunity page: a full page
// probably has more behind it, and "Show earlier" reads one page deeper.
const ACTIVITY_PAGE_SIZE = 200;
/** Entries shown before the fold. The rest are one click away. */
const ACTIVITY_HEAD = 20;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const t = await getTranslations("leads.detail");
  return {
    title: await recordTitle(async () => {
      const detail = await leadDetail(id);
      return detail?.contactName || detail?.email;
    }, t("untitled")),
  };
}

export default async function LeadDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const [detail, t, tc, tm, tb, tr, tcm, tk, pipelinesRaw, userRows, companies, locale, query] = await Promise.all([
    // The cached wrapper, so generateMetadata's title and the page body share
    // one read instead of two.
    leadDetail(id),
    getTranslations("leads"),
    getTranslations("contacts"),
    getTranslations("milestones"),
    getTranslations("meetingsBox"),
    getTranslations("record"),
    getTranslations("common"),
    getTranslations("configKit"),
    listPipelinesWithStages(db),
    listUsers(db),
    // By name and 500 deep, like the Opportunity page: the default is the 200
    // NEWEST by creation date, so on an instance past 200 companies the qualify
    // picker simply stopped offering the older accounts — and a near-miss
    // keystroke there creates a duplicate company at the moment of conversion.
    listCompanyPickerOptions(db, { limit: 500, sort: "name", dir: "asc" }),
    getLocale(),
    searchParams,
  ]);
  if (!detail) notFound();

  const { lead, contactName, jobTitle, email, phone, hqPhone, directPhone, contactChannel, linkedinUrl, companyName, dealTitle, testRecord } =
    detail;
  const activityPages = pageParam(query.t);
  const activityLimit = ACTIVITY_PAGE_SIZE * activityPages;
  const [timeline, contactRow, attribution, canApiCall, tasks, settings, moves, meetings, cycle, choices, looks, lists, stages, booked] =
    await Promise.all([
    timelineFor(db, { contactId: lead.contactId }, activityLimit),
    getContactWithCompany(db, lead.contactId),
    getAttributionOptions(db, {
      partnerId: lead.partnerId,
      forContactId: lead.contactId,
      ...(lead.companyId ? { forCompanyId: lead.companyId } : {}),
    }),
    // Rides along: it keys off the viewer, not the lead, so waiting for it on
    // its own bought nothing.
    cloudtalkApiReady(db, user.id),
    // Tasks hang off the lead's contact, which is what the Contacts page reads
    // too — the same row, reached from the screen the rep actually works.
    tasksForSubject(db, { contactId: lead.contactId }),
    getSettings(db),
    // Every stage this lead has been at. The timeline is keyed on the CONTACT, so
    // a person with two leads shows both leads' moves with no way to tell them
    // apart — and the whole risk of a stage nobody set is a rep who opens a
    // lead, cannot see why it moved, and stops trusting the CRM.
    // One more than the trail shows, so a truncated history can start at a move
    // it actually has rather than inventing the stage the lead was created at.
    leadStageHistory(db, lead.id, TRAIL_MOVES + 1),
    listLeadMeetings(db, lead.id),
    // Time in each stage, from Discovery booked; null before the lead reached it.
    recordCycleTimes(db, { leadId: lead.id }),
    // What converting can join instead of minting a second opportunity.
    leadStages(db).then((all) => (all.find((s) => s.key === lead.status)?.converts ? convertChoices(db, lead.id) : undefined)),
    // Settings → Fields and lists' labels and colours for the source and size shown here.
    picklistLooks(db),
    // The call outcomes and disqualify reasons, as the instance orders and names them (Anselm).
    optionLists(db),
    // The stage bar's order is the lead stage list's.
    leadStages(db),
    nextMeetings(db, { contactId: lead.contactId }),
  ]);
  const lastMove = moves[0];
  const reasons = offeredOptions(lists.disqualify_reason);
  const admin = user.role === "admin";
  const editReasons = admin ? <EditOptionList list="disqualify_reason" title={t("disqualifyReasonCode")} items={lists.disqualify_reason} /> : undefined;
  const now = new Date();
  const today = businessDateString();
  // The day "When did the discovery happen?" offers first: the lead's Sat
  // meeting (it has had its discovery, and another day is refused), else the
  // meeting still waiting for its outcome, else today.
  const waiting = unrecordedMeeting(meetings.meetings, now);
  const offered = meetings.meetings.find((m) => m.outcome === "sat") ?? waiting;
  const discoveryDay = offered ? businessDateString(offered.scheduledAt) : today;
  if (!contactRow) notFound();
  const { contact } = contactRow;
  // A lead is a test through its own company, else its person's (the rule in
  // modules/test-records). When its own flag is not what made it one, that
  // company is where an admin clears it, so the menu links there instead.
  const flaggedCompany =
    testRecord && !lead.isTest
      ? lead.companyId
        ? { id: lead.companyId, name: companyName ?? "" }
        : contactRow.company && { id: contactRow.company.id, name: contactRow.company.name }
      : null;
  // Click-to-call: normalise each shown number, and hide the button on a
  // Do-Not-Call contact (the server re-checks DNC regardless).
  const dial = await dialState(db, { id: lead.contactId, phone, directPhone, hqPhone, doNotCall: contact.doNotCall });
  const { phone: callMobile, directPhone: callDirect, hqPhone: callHq } = dial;
  // The header's Call rings the person first: their mobile, then their own
  // line, then the switchboard.
  const firstNumber = callMobile
    ? ({ field: "phone", e164: callMobile } as const)
    : callDirect
      ? ({ field: "directPhone", e164: callDirect } as const)
      : callHq
        ? ({ field: "hqPhone", e164: callHq } as const)
        : null;
  const actorNames = new Map(userRows.map((u) => [u.id, u.name]));
  const pipelines = pipelinesRaw.map((p) => ({
    id: p.id,
    name: `${p.brandName} · ${p.name}`,
    stages: p.stages.filter((s) => !s.isWon && !s.isLost).map((s) => ({ id: s.id, name: s.name })),
  }));
  // The agent is no assignee, but a lead it already owns keeps showing its owner.
  const users = userRows
    .filter((u) => (!u.disabledAt && u.kind === "person") || u.id === lead.ownerId)
    .map((u) => ({ id: u.id, name: u.name }));
  const lushaEnabled = features.lusha();
  // Who it is for, then what it is in the workspace's word ("Sarah Collins job"), no dash in a name people keep.
  const opportunityWord = renameOpportunity("opportunity", settings.opportunityNoun);
  const defaultTitle = `${companyName || contactName || "New"} ${opportunityWord}`;
  // `off` is the instance with no CloudTalk at all: no button rather than one
  // that opens a `ct+tel:` link nothing on the machine answers. With "Call
  // with Cape" switched on (stage 9, review F6 I-3), it hands the number to Cape.
  const callMode = callButtonMode({ capeDial: features.capeDial(), cloudtalk: features.cloudtalk(), cloudtalkApi: canApiCall });
  const capeOrigin = withCape(callMode) ? env().CAPE_ORIGIN ?? null : null;
  const leadSourceName = (s: string | null) =>
    s ? (lookOf(looks, "lead_source", s)?.label ?? (t.has(`new.leadSourceOptions.${s}`) ? t(`new.leadSourceOptions.${s}`) : humanizeOption(s))) : null;
  const companySizeName = (s: string | null) =>
    s ? (lookOf(looks, "company_size", s)?.label ?? (t.has(`new.companySizeOptions.${s}`) ? t(`new.companySizeOptions.${s}`) : humanizeOption(s))) : null;

  const name = contactName || email || t("detail.untitled");
  // Who the stage questions name: the company, else the person.
  const subject = companyName || contactName || t("detail.untitled");
  const stage = (slug: string) => stageLabel(settings.leadStageLabels, slug, (k) => t(`statuses.${k}`));
  // The built-in fields an admin hid on Settings → Customize (Corwin).
  const shown = (object: string, key: string) => fieldShown(settings.hiddenFields, object, key);
  const movedBy = (source: string | null, actorName: string | null) =>
    source
      ? t.has(`detail.source.${source}`)
        ? t(`detail.source.${source}`)
        : t("detail.source.system")
      : (actorName ?? t("detail.source.system"));
  const trailSteps = stageTrail({ moves, createdAt: lead.createdAt, currentStage: lead.status });
  const trail = trailSteps.map((step, i) => ({
    key: `${step.stage}-${i}`,
    label: stage(step.stage),
    dwell: dwellLabel(step.dwellMs),
    dwellMs: step.dwellMs,
    at: step.at,
    by: step.truncated || step.origin ? null : movedBy(step.source, step.actorName),
    auto: Boolean(step.source),
    machine: Boolean(step.source) || !step.actorName,
    note: step.truncated ? tr("journey.earlierHidden") : step.origin ? t("detail.trailCreated") : undefined,
  }));
  const working = isWorkingStage(lead.status);
  const journeyRaw = journeySteps(trailSteps, ladderOf(stages), lead.status);
  const journey = journeyRaw.map((step) => ({
    slug: step.stage,
    label: stage(step.stage),
    state: step.state,
    meta: step.visit
      ? step.state === "current"
        ? tr("journey.since", { date: formatDate(step.visit.at, locale), dwell: dwellLabel(step.visit.dwellMs) })
        : `${formatDate(step.visit.at, locale)} · ${dwellLabel(step.visit.dwellMs)}`
      : step.state === "skipped"
        ? tr("journey.skipped")
        : null,
  }));
  const converted = lead.status === STAGE_KEY.converted && lead.qualifiedDealId;
  // The stages this lead converts from (PROC-02, "Can convert from here").
  const convertsAt = stages.filter((s) => s.converts).map((s) => s.key);
  const converts = convertsAt.includes(lead.status);
  // The way to the opportunity: its link once converted; at Discovery sat the
  // button beside the journey; before that, the stage conversion waits for, by
  // this workspace's name for it (its own words, else Settings → Workspace's).
  const finaleMeta = converted ? (
    <Link href={`/deals/${lead.qualifiedDealId}`} className="block font-medium text-accent-700 hover:underline">
      {dealTitle ?? t("viewDeal")} ↗
    </Link>
  ) : converts ? (
    t("detail.journey.ready")
  ) : null;

  // The person's own details, in one form: the header's Edit and each card's pencil open it.
  const editForm = (
    <EditContactForm
      contactId={lead.contactId}
      leadId={lead.id}
      leadSources={settings.leadSources}
      hidden={settings.hiddenFields}
      // What this lead needs at its stage, and its person always (Corwin).
      required={[...requiredNow(settings.requiredFields, "lead", lead.status, LEAD_LADDER), ...requiredNow(settings.requiredFields, "contact")]}
      companySizes={settings.companySizes}
      looks={looks}
      defaults={{
        firstName: contact.firstName,
        lastName: contact.lastName,
        jobTitle: contact.jobTitle ?? "",
        email: contact.email ?? "",
        phone: contact.phone ?? "",
        hqPhone: contact.hqPhone ?? "",
        directPhone: contact.directPhone ?? "",
        linkedinUrl: contact.linkedinUrl ?? "",
        // Every field below is shown from the LEAD's own columns on this
        // page, so the form pre-fills — and saves — the lead's values.
        // Reading the contact's here was half the "it doesn't save": the
        // modal opened on one record and the page rendered another.
        companyName: companyName ?? "",
        leadSource: lead.leadSource ?? "",
        vertical: lead.vertical ?? "",
        companySize: lead.companySize ?? "",
        location: lead.location ?? "",
        notes: contact.notes ?? "",
      }}
    />
  );
  const pencil = (title: string) => (
    <Popup variant="icon" ariaLabel={title} icon={<Pencil className="size-3.5" aria-hidden />} title={t("detail.editTitle")} description={t("detail.editDescription")} dialogSize="lg">
      {editForm}
    </Popup>
  );
  // A call, an email, a message or a note on any of the instance's channels, in a dialog from the header and from Activity.
  const logActivity = (size: "default" | "sm") => (
    <Popup size={size} icon={<NotebookPen className={size === "sm" ? "size-3.5" : "size-4"} aria-hidden />} label={t("detail.logActivity")} title={t("detail.logActivity")} description={t("detail.logActivityHint")}>
      <LeadCommLog
        leadId={lead.id}
        stage={lead.status}
        channels={offeredOptions(lists.outreach_channel)}
        outcomes={offeredOptions(lists.call_outcome.filter((o) => callOutcomeFits(o.offeredAt, outcomePhase(lead.status, stages))))}
        editChannels={admin ? <EditOptionList list="outreach_channel" title={t("comm.channelList")} items={lists.outreach_channel} trigger={t("comm.editChannels")} /> : undefined}
        editList={admin ? <EditOptionList list="call_outcome" title={t("comm.outcomeLabel")} items={lists.call_outcome} trigger={t("comm.editOutcomes")} /> : undefined}
      />
    </Popup>
  );
  const call = firstNumber ? (
    callMode === "off" ? (
      <a href={`tel:${firstNumber.e164}`} className={buttonClass({ variant: "primary" })}>
        <Phone className="size-4" aria-hidden />
        {t("detail.callNow")}
      </a>
    ) : (
      <CallButton contactId={lead.contactId} field={firstNumber.field} e164={firstNumber.e164} mode={callMode} capeOrigin={capeOrigin} label={t("detail.callNow")} />
    )
  ) : null;
  const linkedin = externalHref(linkedinUrl);

  // The relationship in five numbers.
  const conversations = { calls: 0, emails: 0, meetings: 0, linkedin: 0 };
  for (const item of timeline) {
    const group = touchGroup(item, now);
    if (group) conversations[group] += 1;
  }
  const touchpoints = conversations.calls + conversations.emails + conversations.meetings + conversations.linkedin;
  // The soonest still to come, whoever heard of it first: the Meetings card, or the timeline (a time booked in Arctic).
  const toCome = meetings.meetings.filter((m) => m.outcome === "upcoming" && m.scheduledAt > now);
  // One the card holds is the card's to say, whatever became of it: a cancelled one is not still to come.
  const bookedApart = booked.find((b) => !meetings.meetings.some((m) => Math.abs(m.scheduledAt.getTime() - b.at.getTime()) < 30 * 60_000)) ?? null;
  const upcoming = [
    ...toCome.map((m) => ({ at: m.scheduledAt, href: "#meetings" })),
    ...(bookedApart ? [{ at: bookedApart.at, href: `#activity-${bookedApart.id}` }] : []),
  ].sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  const zone = businessTimeZone();
  const meetingDay = (at: Date) =>
    new Intl.DateTimeFormat(dateLocale(), { weekday: "short", day: "numeric", month: "short", timeZone: zone }).format(at);
  const meetingTime = (at: Date) =>
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone }).format(at);
  const openTasks = tasks.filter((task) => !task.completedAt);
  const overdueTasks = openTasks.filter((task) => task.dueAt && task.dueAt < now);
  const currentVisit = journeyRaw.find((s) => s.state === "current")?.visit ?? trailSteps[trailSteps.length - 1];

  // What is waiting on a person, ahead of the open tasks.
  const meetingForm = (m: (typeof meetings.meetings)[number]) => ({
    meetingId: m.id,
    leadId: lead.id,
    nextStepDefault: m.nextStepDefault,
    nextSteps: meetings.nextSteps,
    secondMiss: m.secondMiss,
    nextStep: m.nextStep,
    needsNewDate: !m.rescheduledToId,
    started: m.scheduledAt.getTime() <= now.getTime(),
    decided: lead.status === STAGE_KEY.converted || lead.status === STAGE_KEY.disqualified,
    movedBy: m.movedBy,
    reasons,
    today,
  });
  const attention: Attention[] = [
    ...(waiting
      ? [{
          key: "outcome",
          title: t("detail.next.needsOutcome", { when: formatDateTime(waiting.scheduledAt, locale) }),
          hint: t("detail.next.needsOutcomeHint"),
          action: (
            <Popup variant="primary" label={t("detail.next.recordOutcome")} title={tb("setOutcome")} description={formatDateTime(waiting.scheduledAt, locale)}>
              <MeetingOutcomeForm {...meetingForm(waiting)} defaultOutcome="" />
            </Popup>
          ),
        }]
      : []),
    ...(meetings.rebookOverdue
      ? [{
          key: "rebook",
          title: t("detail.next.rebookOverdue"),
          hint: t("detail.next.rebookOverdueHint"),
          action: { href: "#meetings", label: t("detail.next.openMeetings") },
        }]
      : []),
  ];

  // The agent's note behind a shortened message, to jump to its card in the feed.
  const agentNote = lead.sourceDetail === "mcp" && lead.message && agentNoteSummary(lead.message) !== lead.message
    ? timeline.slice(0, ACTIVITY_HEAD).find((a) => a.kind === "note" && a.body === lead.message)
    : undefined;
  const activityFilter = enumParam(query.activity, ACTIVITY_GROUPS) ?? null;
  const activityHref = (group: string) =>
    hrefWith(`/leads/${lead.id}`, { t: activityPages > 1 ? String(activityPages) : undefined, activity: group === "all" ? undefined : group });
  const moreHref = hrefWith(`/leads/${lead.id}`, { t: String(activityPages + 1), activity: activityFilter ?? undefined });
  const decided = lead.status === STAGE_KEY.converted || lead.status === STAGE_KEY.disqualified;
  const onBoard = boardStages(stages).includes(lead.status);

  const face = <Avatar name={name} image={detail.contactAvatarUrl} hue={personHue(lead.contactId)} person={lead.contactId} size="xl" />;
  // The person's own layout of the page, else the team's (Corwin).
  const layout = layoutFor(settings.recordLayout, await ownRecordLayout(db, user.id), "lead");
  // "Edit layout" on the page (Corwin): this page in edit mode, for the person or, by an admin, the team.
  const editing = query.customise === "1";
  return (
    <ModalRecord face={face} name={name}>
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      {/* A lead at Discovery booked or sat is worked on the Opportunities
          board (Bastian): the rail lights it and the way back leads there. */}
      {onBoard ? <NavAs href="/deals" /> : null}
      <HeadBand composition="record">
        <Link href={onBoard ? "/deals" : "/leads"} className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {onBoard ? t("detail.breadcrumbBoard") : t("detail.breadcrumb")}
        </Link>

        <RecordHeader
          kind="lead"
          face={face}
          title={name}
          favourite={lead.id}
          badges={
            <>
              {contactChannel === "switchboard" ? (
                <Badge tone="outline" title={t("switchboardHint")}>{t("switchboard")}</Badge>
              ) : null}
              {testRecord ? <TestBadge /> : null}
            </>
          }
          subtitle={
            <>
              {jobTitle && shown("contact", "jobTitle") ? <span>{jobTitle}</span> : null}
              {jobTitle && shown("contact", "jobTitle") && companyName ? <span>{t("detail.at")}</span> : null}
              {companyName ? (
                lead.companyId ? (
                  <Link href={`/companies/${lead.companyId}`} className="inline-flex items-center gap-1.5 font-medium text-foreground hover:text-accent-700">
                    <CompanyMark name={companyName} image={detail.companyLogoUrl} size="xs" />
                    {companyName}
                  </Link>
                ) : (
                  <span className="font-medium text-foreground">{companyName}</span>
                )
              ) : null}
              {lead.location && shown("lead", "location") ? (
                <span className="inline-flex items-center gap-1"><MapPin size={13} aria-hidden />{lead.location}</span>
              ) : null}
            </>
          }
          actions={
            <>
              {call}
              {email ? (
                <a href={`mailto:${email}`} className={buttonClass()}>
                  <Mail className="size-4" aria-hidden />
                  {t("detail.emailNow")}
                </a>
              ) : null}
              <OfferMeeting record={{ kind: "lead", id: lead.id }} />
              {logActivity("default")}
              <Popup size="default" label={tcm("edit")} title={t("detail.editTitle")} description={t("detail.editDescription")} dialogSize="lg">
                {editForm}
              </Popup>
              <EditLayoutButton href={`/leads/${lead.id}`} editing={editing} />
              <RecordMenu
                kind="lead"
                id={lead.id}
                doNotCall={{ contactId: lead.contactId, on: dial.doNotCall }}
                switchboardRefused={dial.switchboardRefused || dial.refusedFor.switchboard.length > 0}
                refusedForClient={dial.refusedFor.person.length > 0}
                admin={user.role === "admin"}
                isTest={lead.isTest}
                flaggedCompany={flaggedCompany}
                canDelete={lead.status !== STAGE_KEY.converted}
                // Creating a partnership lead writes a `partner_leads` row whose
                // only home is `/partner-leads`, a route the proxy refuses when
                // the module is off, so the form's own redirect lands on a 404.
                partnership={
                  features.module("partners") ? (
                    <form action={addLeadAsPartnerLeadAction.bind(null, lead.id)} className="space-y-3">
                      <Textarea name="partnershipNature" rows={3} placeholder={t("detail.partnership.placeholder")} aria-label={t("detail.partnership.placeholder")} data-autofocus />
                      <ModalFooter label={t("detail.partnership.submit")} />
                    </form>
                  ) : null
                }
              />
            </>
          }
          facts={
            <>
              <OwnerPicker
                assign={assignLeadAction.bind(null, lead.id)}
                owner={lead.ownerId && detail.ownerName ? { id: lead.ownerId, name: detail.ownerName, image: settings.gravatarPhotos ? detail.ownerAvatarUrl : null } : null}
                people={users}
                label={t("detail.ownerTitle")}
                unassigned={t("unassigned")}
              />
              {/* The channel cased as the leads table shows it ("Manual"). */}
              <span>{humanizeOption(lead.source)}</span>
              <span>{t("detail.receivedAgo", { ago: timeAgo(lead.createdAt) })}</span>
              {dial.doNotCall ? <Badge tone="serious">{dial.flaggedBy ? t("detail.flaggedDoNotCall", { provider: dial.flaggedBy }) : t("detail.doNotCall")}</Badge> : null}
              {dial.switchboardRefused ? <Badge tone="serious">{t("detail.switchboardDoNotCall")}</Badge> : null}
              {dial.notFor.length ? <Badge tone="serious">{t("detail.clientDoNotCall", { clients: dial.notFor.join(", ") })}</Badge> : null}
            </>
          }
          chips={
            <>
              {email || phone || directPhone || hqPhone || linkedin ? (
                <ContactChips
                  contactId={lead.contactId}
                  email={email}
                  numbers={[
                    { field: "phone", icon: Smartphone, label: tc("new.mobile"), value: phone, e164: callMobile },
                    { field: "directPhone", icon: Phone, label: tc("new.phoneDirect"), value: directPhone, e164: callDirect },
                    { field: "hqPhone", icon: Building2, label: tc("new.phoneHq"), value: hqPhone, e164: callHq },
                  ]}
                  linkedin={linkedin ? { href: linkedin, label: tc("detail.linkedin") } : null}
                  callMode={callMode}
                  capeOrigin={capeOrigin}
                />
              ) : (
                <Popup variant="link" label={t("detail.addContactDetails")} title={t("detail.editTitle")} description={t("detail.editDescription")} dialogSize="lg">
                  {editForm}
                </Popup>
              )}
              {lushaEnabled ? <EnrichButton action={enrichContactAction.bind(null, lead.contactId, `/leads/${lead.id}`)} /> : null}
            </>
          }
          journey={{
            title: tr("journey.title"),
            note:
              lastMove && lastMove.to === lead.status
                ? lastMove.source
                  ? tr("journey.setByAuto", {
                      stage: stage(lastMove.to),
                      when: formatDateTime(lastMove.at, locale),
                      source: movedBy(lastMove.source, null),
                    })
                  : tr("journey.setBy", {
                      stage: stage(lastMove.to),
                      when: formatDateTime(lastMove.at, locale),
                      who: lastMove.actorName ?? t("detail.source.system"),
                    })
                : null,
            body: (
              <StageJourney
                leadId={lead.id}
                name={subject}
                steps={journey}
                interactive={working}
                finale={{ reached: Boolean(converted), meta: finaleMeta }}
                today={today}
                defaultDay={discoveryDay}
                convertsAt={convertsAt}
                convert={
                  converts ? (
                    <QualifyLeadForm
                      leadId={lead.id}
                      defaultOwnerId={lead.ownerId ?? ""}
                      contactId={lead.contactId}
                      defaultTitle={defaultTitle}
                      defaultCompany={companyName ?? ""}
                      companies={companies}
                      pipelines={pipelines}
                      users={users}
                      currencies={settings.currencies}
                      defaultCurrency={settings.defaultCurrency}
                      name={name}
                      choices={choices}
                      rules={settings.requiredFields}
                    />
                  ) : undefined
                }
                /* Dropping out is offered from Nurture too (Bastian's PRD of 5 October, section 4). */
                disqualify={
                  working || lead.status === STAGE_KEY.parked ? (
                    <DisqualifyLeadForm
                      leadId={lead.id}
                      reasons={reasons}
                      editReasons={editReasons}
                      askDiscovery={lead.status === STAGE_KEY.meeting_booked}
                      today={today}
                      defaultDay={discoveryDay}
                    />
                  ) : undefined
                }
                history={trail.length > 1 ? <StageTrail items={trail} autoLabel={t("detail.trailAuto")} family="leads" /> : undefined}
                openConvert={query.convert === "1"}
              />
            ),
          }}
        />
      </HeadBand>

      {converted ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border border-l-2 border-l-[var(--fx-success)] bg-[var(--fx-surface)] px-4 py-3">
          <div>
            <p className="text-sm font-medium">{t("qualifiedInto")}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{dealTitle ?? "—"}</p>
          </div>
          <Link href={`/deals/${lead.qualifiedDealId}`} className="inline-flex items-center gap-1 text-xs font-medium text-accent-700">
            {t("detail.openDeal")}<ArrowUpRight size={14} aria-hidden />
          </Link>
        </div>
      ) : lead.status === STAGE_KEY.disqualified ? (
        <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] bg-[var(--fx-surface)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">{t("disqualifiedNote")}</p>
            {lead.disqualifiedReasonCode ? (
              <Badge tone="neutral">{t(`disqualifyReasons.${lead.disqualifiedReasonCode}`)}</Badge>
            ) : null}
            {lead.droppedAfterStep ? (
              <span className="text-xs text-muted-foreground">{t("droppedAfter", { step: tm(`steps.${lead.droppedAfterStep}`) })}</span>
            ) : null}
          </div>
          {lead.disqualifiedReason ? <p className="mt-1 text-sm text-muted-foreground">{lead.disqualifiedReason}</p> : null}
          {/* Back to work when its reason can reopen (K4): the rule reopen_lead holds to. */}
          {reopenRefusal(lead, contact.doNotCall, lists.disqualify_reason) === null ? (
            <div className="mt-2">
              <ResponsiveModal title={t("reopen")} description={t("reopenHint")} triggerLabel={t("reopen")} variant="secondary" icon="none">
                <ReopenLeadForm leadId={lead.id} stages={REOPEN_STAGES.map((s) => ({ value: s, label: stage(s) }))} />
              </ResponsiveModal>
            </div>
          ) : null}
        </div>
      ) : lead.status === STAGE_KEY.parked ? (
        <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3">
          <p className="text-sm font-medium">{t("detail.nurtureTitle")}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("detail.nurtureHint")}</p>
        </div>
      ) : null}

      <MetricStrip
        label={tr("glance")}
        metrics={[
          {
            key: "nextMeeting",
            icon: CalendarClock,
            label: t("detail.tiles.nextMeeting"),
            value: upcoming ? meetingDay(upcoming.at) : t("detail.tiles.noMeeting"),
            hint: upcoming
              ? t("detail.tiles.nextMeetingHint", { time: meetingTime(upcoming.at), ago: timeAgo(upcoming.at) })
              : null,
            href: upcoming?.href ?? "#meetings",
          },
          {
            key: "touchpoints",
            icon: MessagesSquare,
            label: t("detail.tiles.touchpoints"),
            value: touchpoints,
            hint: t("detail.tiles.touchpointsHint", conversations),
            href: "#activity",
          },
          {
            key: "lastContact",
            icon: PhoneCall,
            label: t("detail.tiles.lastContact"),
            value: detail.lastContacted ? timeAgo(detail.lastContacted) : t("table.never"),
            hint: detail.lastContacted ? formatDate(detail.lastContacted, locale) : null,
            href: "#activity",
          },
          {
            key: "openTasks",
            icon: ListChecks,
            label: t("detail.tiles.openTasks"),
            value: openTasks.length,
            hint: overdueTasks.length ? t("detail.tiles.overdue", { count: overdueTasks.length }) : null,
            href: "#next-steps",
          },
          {
            key: "inStage",
            icon: Timer,
            label: tr("inStage"),
            value: currentVisit ? dwellLabel(currentVisit.dwellMs) : "—",
            hint: currentVisit ? tr("inStageHint", { date: formatDate(currentVisit.at, locale) }) : stage(lead.status),
          },
        ]}
      />

      <LayoutEditing editing={editing} object="lead" layout={layout} admin={user.role === "admin"} own={layout.own}>
      <RecordColumns
        work={
          recordColumn(layout, "work", {
            commitments: <RecordCommitments subject={{ contactId: lead.contactId }} tasks={toTaskItems(tasks, locale)} attention={attention} call={call} email={email} />,

            meetings: <RecordCard
              id="meetings"
              title={tb("title")}
              head={
                <>
                  {meetings.meetings.length > 0 ? (
                    <span className="text-xs tabular-nums text-muted-foreground">{tb("count", { count: meetings.meetings.length })}</span>
                  ) : null}
                  {/* When a meeting reads Not recorded and a Rebook overdue: the team's (PROC-18). */}
                  <MeetingTimingsSetting hours={settings.meetingNotRecordedHours} days={settings.rebookOverdueDays} />
                  {/* The service refuses a meeting on a converted or disqualified lead. */}
                  {decided ? null : (
                    <Popup icon={<Plus className="size-3.5" aria-hidden />} label={tb("add")} title={tb("add")} description={tb("hint")}>
                      <AddMeetingForm leadId={lead.id} today={today} />
                    </Popup>
                  )}
                </>
              }
            >
              <MeetingsBox
                leadId={lead.id}
                meetings={meetings.meetings}
                booked={bookedApart}
                rebookOverdue={meetings.rebookOverdue}
                nextSteps={meetings.nextSteps}
                canConfirm={user.role === "admin" || lead.ownerId === user.id}
                decided={decided}
                reasons={reasons}
              />
            </RecordCard>,
            // What was agreed with them in Arctic, as on an opportunity; once converted, it is read there.
            agreed: decided ? null : <AgreedCard on={{ contactId: lead.contactId }} />,
          }, editing)
        }
        facts={
          recordColumn(layout, "facts", {
            about: <RecordCard title={t("detail.about")} head={pencil(t("detail.editLead"))}>
              {lead.message && shown("lead", "message") ? (
                <div className="border-b border-border/60 px-5 py-4" data-lead-message>
                  <p className="text-xs text-muted-foreground">{t("detail.message")}</p>
                  <p className="mt-1 text-sm break-words whitespace-pre-wrap">
                    {/* A Signal read here shows its kicker; the activity below draws the card.
                        Only on a lead an account made over MCP: a website or partner
                        message stays whole, as its row below stays text. */}
                    {lead.sourceDetail === "mcp" ? agentNoteSummary(lead.message) : lead.message}
                  </p>
                  {agentNote || features.outboundAgents() ? (
                    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                      {/* Where the agent's Signal read shows: feedback on this lead,
                          to the agents' Slack channel, while it is connected. */}
                      {features.outboundAgents() ? <AgentFeedbackButton leadId={lead.id} name={subject} /> : null}
                      {agentNote ? (
                        <a href={`#activity-${agentNote.id}`} className="inline-flex items-center gap-1 text-xs font-medium text-accent-700">
                          {t("detail.readAgentNote")}<ArrowDown size={14} aria-hidden />
                        </a>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
              <Facts>
                {shown("lead", "leadSource") ? <Fact label={t("new.leadSource")}>{lead.leadSource ? <OptionLabel label={leadSourceName(lead.leadSource)!} tone={lookOf(looks, "lead_source", lead.leadSource)?.tone} /> : <Unset>{t("detail.notSet")}</Unset>}</Fact> : null}
                <Fact label={t("table.received")}>{formatDate(lead.createdAt, locale)}</Fact>
              </Facts>
            </RecordCard>,

            // Every field, built-in and the team's own, edited in place (Corwin).
            customFields: (
              <FieldsCard
                entity="lead"
                recordId={lead.id}
                values={lead.customFields}
                admin={user.role === "admin"}
                builtin={[
                  // A field shows once (Corwin): job title, email, phone and LinkedIn are
                  // the header's, where a rep acts from (Edit changes them), the lead source
                  // the About card's, and size, vertical and region the Company card's while
                  // that card is on.
                  ...(layout.off.includes("company")
                    ? [
                        {
                          key: "companySize",
                          value: lead.companySize,
                          display: lead.companySize ? <OptionLabel label={companySizeName(lead.companySize)!} tone={lookOf(looks, "company_size", lead.companySize)?.tone} /> : undefined,
                          action: patchLeadFieldAction.bind(null, lead.id, "companySize"),
                          options: optionsWithStored(settings.companySizes, lead.companySize ?? "", (v) => companySizeName(v) ?? v),
                        },
                        { key: "vertical", value: lead.vertical, action: patchLeadFieldAction.bind(null, lead.id, "vertical") },
                        {
                          key: "location",
                          value: lead.location,
                          action: patchLeadFieldAction.bind(null, lead.id, "location"),
                          // The region picker (K1); with no list, free text.
                          options: lists.region.length ? offeredOptions(lists.region, lead.location) : undefined,
                          editList: admin && lists.region.length ? <EditOptionList list="region" title={tk("regions")} items={lists.region} /> : undefined,
                        },
                      ]
                    : []),
                  // The person's language, from the instance's list (PLAT-15).
                  {
                    key: "preferredLanguage",
                    object: "contact",
                    value: contact.preferredLanguage,
                    action: patchContactFieldAction.bind(null, lead.contactId, "preferredLanguage"),
                    options: offeredOptions(lists.language, contact.preferredLanguage),
                    editList: admin ? <EditOptionList list="language" title={t("detail.languages")} items={lists.language} /> : undefined,
                  },
                ]}
              />
            ),

            stageTimes: cycle ? <StageTimesCard cycle={cycle} locale={locale} family="leads" /> : null,

            company: <RecordCard
              title={t("table.company")}
              head={
                <>
                  {pencil(t("detail.editCompany"))}
                  {lead.companyId ? (
                    <Link href={`/companies/${lead.companyId}`} className="inline-flex items-center gap-1 px-1.5 text-xs font-medium text-accent-700">
                      {t("detail.openCompanyLink")}<ArrowUpRight size={14} aria-hidden />
                    </Link>
                  ) : null}
                </>
              }
            >
              <div className="flex items-center gap-3 px-5 pt-4">
                {companyName ? <CompanyMark name={companyName} image={detail.companyLogoUrl} size="md" /> : null}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{companyName ?? t("detail.noCompany")}</p>
                  {shown("lead", "location") ? <p className="text-xs text-muted-foreground">{lead.location || t("detail.noRegion")}</p> : null}
                </div>
              </div>
              <Facts>
                {shown("lead", "companySize") ? <Fact label={t("new.companySize")}>{lead.companySize ? <OptionLabel label={companySizeName(lead.companySize)!} tone={lookOf(looks, "company_size", lead.companySize)?.tone} /> : <Unset>{t("detail.notSet")}</Unset>}</Fact> : null}
                {shown("lead", "vertical") ? <Fact label={t("new.vertical")}>{lead.vertical || <Unset>{t("detail.notSet")}</Unset>}</Fact> : null}
              </Facts>
            </RecordCard>,

            /* The partners module can be switched off, and leads are core, so
                the gate sits here (see components/record/referral-partner.tsx). */
            referralPartner: features.module("partners") ? (
              <ReferralPartner entity="lead" entityId={lead.id} attribution={attribution} conflict={lead.partnerAttributionConflict} />
            ) : null,

            /* The Edit form writes contacts.notes; it is the person's notes, not
                the lead's, so they sit with the person rather than in the message. */
            notes: contact.notes ? (
              <RecordCard title={tc("new.notes")} head={pencil(t("detail.editNotes"))}>
                <p className="px-5 py-4 text-sm break-words whitespace-pre-wrap text-muted-foreground">{contact.notes}</p>
              </RecordCard>
            ) : null,

            swift: features.growthLink() ? (
              <SwiftCard contactId={lead.contactId} userId={user.id} score={{ score: contact.growthScore, band: contact.growthScoreBand, url: contact.growthScoreUrl }} />
            ) : null,

            google: features.mailSync() ? <GooglePanel leadId={lead.id} /> : null,
          }, editing)
        }
        history={
          <RecordActivity
            items={timeline}
            actorNames={actorNames}
            filter={activityFilter}
            filterHref={activityHref}
            logActivity={logActivity("sm")}
            head={ACTIVITY_HEAD}
            capped={timeline.length === activityLimit}
            moreHref={moreHref}
            pageSize={ACTIVITY_PAGE_SIZE}
          />
        }
      />
      </LayoutEditing>
    </div>
    </ModalRecord>
  );
}
