import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import {
  ArrowLeft,
  Building2,
  Handshake,
  Inbox,
  ListChecks,
  MapPin,
  MessagesSquare,
  NotebookPen,
  Pencil,
  Phone,
  PhoneCall,
  Smartphone,
  Timer,
} from "lucide-react";
import { db } from "@/db/client";
import { env, features } from "@/config/env";
import { callButtonMode, withCape } from "@/modules/calls/cape-dial";
import { recordTitle, requireUser } from "@/lib/session";
import { externalHref } from "@/lib/utils";
import { pageParam } from "@/lib/pager";
import { toTaskItems } from "@/lib/task-items";
import { enumParam, hrefWith } from "@codefox/shared/list/params.ts";
import { getPartnerLeadDetail } from "@/modules/partner-leads/repository";
import { partnerLeadJourney, partnerLeadStageTone as stageTone } from "@/modules/partner-leads/journey";
import { isPartnerLeadWorkingStage } from "@/modules/partner-leads/service";
import { partnerFigures } from "@/modules/partners/repository";
import { getContactWithCompany } from "@/modules/contacts/repository";
import { personAvatar } from "@/modules/contacts/avatar";
import { listUsers } from "@/modules/auth/service";
import { timelineFor } from "@/modules/activities/service";
import { tasksForSubject } from "@/modules/tasks/service";
import { dialState } from "@/modules/calls/blocked-numbers";
import { cloudtalkApiReady } from "@/modules/calls/click-to-call";
import { ACTIVITY_GROUPS, dwellLabel, touchGroup } from "@/modules/leads/detail-summary";
import { Badge, cx, formatDate, timeAgo } from "@/components/ui";
import { Popup } from "@/components/popup";
import { Composer } from "@/components/composer";
import { CompanyMark } from "@/components/company-mark";
import { TestBadge } from "@/components/test-record";
import { RecordActivity } from "@/components/record/activity";
import { RecordCommitments } from "@/components/record/commitments";
import { OwnerPicker } from "@/components/record/owner-picker";
import { RecordMenu } from "@/components/record/record-menu";
import { ContactChips, Fact, Facts, MetricStrip, RecordCard, RecordColumns, RecordHeader, Unset, type Metric } from "@/components/record/parts";
import { FieldsCard } from "@/components/record/custom-fields";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { ConvertPartnerForm } from "../convert-partner-form";
import { assignPartnerLeadOwnerAction } from "../actions";
import { EditPartnerLeadForm } from "./edit-partner-lead-form";
import { PartnerLeadJourney } from "./partner-lead-journey";
import { offeredOptions, optionLabel, optionList } from "@/modules/settings/option-lists";
import { getSettings } from "@/modules/settings/registry";
import { workingStatuses } from "@/modules/partner-leads/statuses";
import { EditOptionList } from "@/components/edit-option-list";
import { ModalRecord } from "@/components/modal";
import { hueFor } from "@/common/tones";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";

const ACTIVITY_PAGE_SIZE = 200;
const ACTIVITY_HEAD = 20;

// Cached per request so the tab title and the page body share one query.
const partnerLeadDetail = cache((id: string) => getPartnerLeadDetail(db, id));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return {
    title: await recordTitle(async () => {
      const detail = await partnerLeadDetail(id);
      return detail?.contactName || detail?.email;
    }, "Partnership lead"),
  };
}

/**
 * A partnership lead, in the record layout the lead, opportunity and partner
 * pages share (components/record): who they are and how to reach them on the
 * header card, with the stage journey at its foot (New, Contacted, then the
 * Partner it becomes); the lead in four or five numbers; then what is next and
 * the activity with their person, with the partnership's facts in the side
 * column, read-only with one Edit. Converting is the header's one primary
 * action once the lead is contacted, which is when it is ready; before that
 * the primary is the move to Contacted.
 */
export default async function PartnerLeadDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const activityPages = pageParam(sp.act);
  const activityLimit = ACTIVITY_PAGE_SIZE * activityPages;
  const activityFilter = enumParam(sp.activity, ACTIVITY_GROUPS) ?? null;
  const [detail, t, tc, tl, td, tr, tp, tcommon, locale] = await Promise.all([
    partnerLeadDetail(id),
    getTranslations("partnerLeads"),
    getTranslations("contacts"),
    getTranslations("leads"),
    getTranslations("deals"),
    getTranslations("record"),
    getTranslations("partners"),
    getTranslations("common"),
    getLocale(),
  ]);
  if (!detail) notFound();

  const { partnerLead, contactName, jobTitle, email, phone, hqPhone, directPhone, linkedinUrl, companyName, ownerName, convertedPartner } = detail;
  const [timeline, contactRow, userRows, tasks, canApiCall, figures, statusItems, kindItems] = await Promise.all([
    timelineFor(db, { contactId: partnerLead.contactId }, activityLimit),
    getContactWithCompany(db, partnerLead.contactId),
    listUsers(db),
    tasksForSubject(db, { contactId: partnerLead.contactId }),
    cloudtalkApiReady(db, user.id),
    // What the partner it became has brought in, test records left out.
    convertedPartner ? partnerFigures(db, [convertedPartner.id]).then((m) => m.get(convertedPartner.id) ?? null) : Promise.resolve(null),
    // The statuses and kinds are the instance's lists (PART-08 and PART-11).
    optionList(db, "partner_lead_status"),
    optionList(db, "partner_kind"),
  ]);
  const working = workingStatuses(statusItems);
  const kinds = offeredOptions(kindItems, partnerLead.kind);
  const editKinds = user.role === "admin" ? <EditOptionList list="partner_kind" title={tp("form.kind")} items={kindItems} /> : undefined;
  const now = new Date();
  const actorNames = new Map(userRows.map((u) => [u.id, u.name]));
  const company = contactRow?.company ?? null;
  const owner = userRows.find((u) => u.id === partnerLead.ownerId);
  const owners = userRows.filter((u) => u.kind === "person" || u.id === partnerLead.ownerId).map((u) => ({ id: u.id, name: u.name }));
  const workingLead = isPartnerLeadWorkingStage(partnerLead.status);
  // Ready to convert at the last working status (Contacted out of the box).
  const ready = working.at(-1)?.key === partnerLead.status;
  const name = contactName || email || "Partnership lead";
  const linkedin = externalHref(linkedinUrl);
  const website = externalHref(company?.website);
  const callMode = callButtonMode({ capeDial: features.capeDial(), cloudtalk: features.cloudtalk(), cloudtalkApi: canApiCall });
  const capeOrigin = withCape(callMode) ? env().CAPE_ORIGIN ?? null : null;
  const dial = await dialState(db, { id: partnerLead.contactId, phone, directPhone, hqPhone, doNotCall: detail.doNotCall });
  const notSet = <Unset>{tl("detail.notSet")}</Unset>;
  const stageName = (s: string) => optionLabel(statusItems, s);
  const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

  const base = `/partner-leads/${id}`;
  const activityHref = (group: string) =>
    hrefWith(base, { act: activityPages > 1 ? String(activityPages) : undefined, activity: group === "all" ? undefined : group });
  const moreHref = hrefWith(base, { act: String(activityPages + 1), activity: activityFilter ?? undefined });

  // One form: the header's Edit, the side card's pencil and the empty channels open it.
  const editForm = (
    <EditPartnerLeadForm
      partnerLeadId={partnerLead.id}
      contactId={partnerLead.contactId}
      nature={partnerLead.partnershipNature ?? ""}
      kind={partnerLead.kind}
      kinds={kinds}
      editKinds={editKinds}
      location={partnerLead.location ?? ""}
      contact={{
        jobTitle: jobTitle ?? "",
        email: email ?? "",
        phone: phone ?? "",
        directPhone: directPhone ?? "",
        hqPhone: hqPhone ?? "",
        linkedinUrl: linkedinUrl ?? "",
      }}
    />
  );
  const editTitle = t("detail.editTitle");
  const logActivity = (size: "default" | "sm") => (
    <Popup size={size} icon={<NotebookPen className={size === "sm" ? "size-3.5" : "size-4"} aria-hidden />} label={td("page.logActivity")} title={td("page.logActivity")} description={tc("detail.logActivityHint")}>
      <Composer contactId={partnerLead.contactId} dialog />
    </Popup>
  );
  const convertForm = workingLead ? (
    <ConvertPartnerForm
      partnerLeadId={partnerLead.id}
      defaultName={`${companyName || contactName || "New"} partnership`}
      defaultNature={partnerLead.partnershipNature ?? ""}
      defaultKind={partnerLead.kind}
      kinds={kinds}
      editKinds={editKinds}
      currencies={(await getSettings(db)).currencies}
    />
  ) : null;

  // The journey: New, Contacted, then the Partner it becomes.
  const journey = partnerLeadJourney(partnerLead.status, detail.moves, now, working.map((s) => s.key));
  const stepMeta = (s: (typeof journey.steps)[number]) =>
    s.key === "partner"
      ? convertedPartner ? (
          <Link href={`/partners/${convertedPartner.id}`} className="block font-medium text-accent-700 hover:underline">
            {convertedPartner.name} ↗
          </Link>
        ) : ready ? (
          t("detail.ready")
        ) : null
      : s.at
        ? s.state === "current"
          ? tr("journey.since", { date: formatDate(s.at, locale), dwell: dwellLabel(s.dwellMs ?? 0) })
          : `${formatDate(s.at, locale)} · ${dwellLabel(s.dwellMs ?? 0)}`
        : s.state === "skipped"
          ? tr("journey.skipped")
          : null;
  const steps = journey.steps.map((s) => ({
    key: s.key,
    label: s.key === "partner" ? t("detail.journeyPartner") : stageName(s.key),
    state: s.state,
    meta: stepMeta(s),
    alert: s.state === "lost" && partnerLead.disqualifiedAt ? t("detail.disqualifiedOn", { date: formatDate(partnerLead.disqualifiedAt, locale) }) : null,
  }));
  const lastMove = detail.moves.at(-1);

  // The lead in numbers: how long in this stage, the last touch, the
  // conversations, the open tasks, and once converted the partner and what it
  // has introduced since.
  const conversations = { calls: 0, emails: 0, meetings: 0, linkedin: 0 };
  for (const item of timeline) {
    const group = touchGroup(item, now);
    if (group) conversations[group] += 1;
  }
  const openTasks = tasks.filter((task) => !task.completedAt);
  const overdueTasks = openTasks.filter((task) => task.dueAt && task.dueAt < now);
  const since = journey.since ?? partnerLead.createdAt;
  const metrics: Metric[] = [
    {
      key: "inStage",
      icon: Timer,
      label: tr("inStage"),
      value: dwellLabel(now.getTime() - since.getTime()),
      hint: tr("inStageHint", { date: formatDate(since, locale) }),
    },
    {
      key: "lastTouch",
      icon: PhoneCall,
      label: t("detail.tiles.lastTouch"),
      value: detail.lastTouchAt ? timeAgo(new Date(detail.lastTouchAt), locale) : t("detail.tiles.never"),
      hint: detail.lastTouchAt ? formatDate(detail.lastTouchAt, locale) : t("detail.tiles.neverHint"),
      href: "#activity",
    },
    {
      key: "touchpoints",
      icon: MessagesSquare,
      label: tl("detail.tiles.touchpoints"),
      value: conversations.calls + conversations.emails + conversations.meetings + conversations.linkedin,
      hint: tl("detail.tiles.touchpointsHint", conversations),
      href: "#activity",
    },
    ...(convertedPartner
      ? [
          {
            key: "partner",
            icon: Handshake,
            label: t("detail.tiles.partner"),
            value: convertedPartner.name,
            hint: [capitalize(tp(`statuses.${convertedPartner.status}`)), partnerLead.convertedAt ? formatDate(partnerLead.convertedAt, locale) : null]
              .filter(Boolean)
              .join(" · "),
            href: `/partners/${convertedPartner.id}`,
          },
          {
            key: "introduced",
            icon: Inbox,
            label: t("detail.tiles.introduced"),
            value: figures ? figures.leads + figures.deals : 0,
            hint: figures && figures.leads + figures.deals ? tp("table.introducedHint", { leadCount: figures.leads, dealCount: figures.deals }) : null,
            href: `/partners/${convertedPartner.id}#referrals`,
          },
        ]
      : [
          {
            key: "openTasks",
            icon: ListChecks,
            label: tl("detail.tiles.openTasks"),
            value: openTasks.length,
            // An open lead with nothing scheduled says so, as its row on the list does.
            hint: overdueTasks.length
              ? tl("detail.tiles.overdue", { count: overdueTasks.length })
              : working && openTasks.length === 0
                ? t("table.noNextStep")
                : null,
            warn: overdueTasks.length > 0,
            href: "#next-steps",
          },
        ]),
  ];

  const face = <Avatar name={name} image={personAvatar(detail.avatarUrl, email)} hue={personHue(partnerLead.contactId)} person={partnerLead.contactId} size="xl" />;
  return (
    <ModalRecord face={face} name={name}>
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      <HeadBand composition="record">
        <Link href="/partner-leads" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {t("detail.breadcrumb")}
        </Link>

        <RecordHeader
          kind="partnerLead"
          face={face}
          title={name}
          badges={
            <>
              <Badge tone={stageTone(partnerLead.status)}>{stageName(partnerLead.status)}</Badge>
              <Badge tone={hueFor(partnerLead.kind)}>{optionLabel(kindItems, partnerLead.kind)}</Badge>
              {detail.testRecord ? <TestBadge /> : null}
            </>
          }
          subtitle={
            <>
              {jobTitle ? <span>{jobTitle}</span> : null}
              {jobTitle && companyName ? <span>{tl("detail.at")}</span> : null}
              {companyName && partnerLead.companyId ? (
                <Link href={`/companies/${partnerLead.companyId}`} className="inline-flex items-center gap-1.5 font-medium text-foreground hover:text-accent-700">
                  <CompanyMark name={companyName} image={detail.companyLogoUrl} size="xs" />
                  {companyName}
                </Link>
              ) : companyName ? (
                <span className="font-medium text-foreground">{companyName}</span>
              ) : null}
              {partnerLead.location ? (
                <span className="inline-flex items-center gap-1">
                  <MapPin size={13} aria-hidden />
                  {partnerLead.location}
                </span>
              ) : null}
            </>
          }
          actions={
            <>
              {logActivity("default")}
              <Popup size="default" label={tcommon("edit")} title={editTitle} dialogSize="lg">
                {editForm}
              </Popup>
              {convertForm ? (
                // The one primary action once the lead is ready; at New the move to Contacted is.
                <Popup variant={ready ? "primary" : undefined} size="default" icon={<Handshake className="size-4" aria-hidden />} label={t("detail.convertTitle")} title={t("detail.convertTitle")} description={t("detail.convertHint")} dialogSize="lg">
                  {convertForm}
                </Popup>
              ) : null}
              <RecordMenu
                kind="partner_lead"
                id={partnerLead.id}
                admin={user.role === "admin"}
                isTest={partnerLead.isTest}
                flaggedCompany={detail.testRecord && !partnerLead.isTest && company ? { id: company.id, name: company.name } : null}
                doNotCall={{ contactId: partnerLead.contactId, on: dial.doNotCall }}
                switchboardRefused={dial.switchboardRefused || dial.refusedFor.switchboard.length > 0}
                refusedForClient={dial.refusedFor.person.length > 0}
              />
            </>
          }
          facts={
            <>
              <OwnerPicker
                assign={assignPartnerLeadOwnerAction.bind(null, partnerLead.id)}
                owner={partnerLead.ownerId && ownerName ? { id: partnerLead.ownerId, name: ownerName, image: personAvatar(null, owner?.email) } : null}
                people={owners}
                label={t("detail.ownerTitle")}
                unassigned={t("unassigned")}
              />
              <span className="capitalize">{partnerLead.source}</span>
              <span>{t("detail.addedAgo", { ago: timeAgo(partnerLead.createdAt, locale) })}</span>
              {dial.doNotCall ? <Badge tone="serious">{dial.flaggedBy ? tl("detail.flaggedDoNotCall", { provider: dial.flaggedBy }) : tl("detail.doNotCall")}</Badge> : null}
              {dial.switchboardRefused ? <Badge tone="serious">{tl("detail.switchboardDoNotCall")}</Badge> : null}
              {dial.notFor.length ? <Badge tone="serious">{tl("detail.clientDoNotCall", { clients: dial.notFor.join(", ") })}</Badge> : null}
            </>
          }
          chips={
            email || phone || directPhone || hqPhone || linkedin ? (
              <ContactChips
                contactId={partnerLead.contactId}
                email={email}
                numbers={[
                  { field: "phone", icon: Smartphone, label: tc("new.mobile"), value: phone, e164: dial.phone },
                  { field: "directPhone", icon: Phone, label: tc("new.phoneDirect"), value: directPhone, e164: dial.directPhone },
                  { field: "hqPhone", icon: Building2, label: tc("new.phoneHq"), value: hqPhone, e164: dial.hqPhone },
                ]}
                linkedin={linkedin ? { href: linkedin, label: tc("detail.linkedin") } : null}
                callMode={callMode}
                capeOrigin={capeOrigin}
              />
            ) : (
              <Popup variant="link" label={tl("detail.addContactDetails")} title={editTitle} dialogSize="lg">
                {editForm}
              </Popup>
            )
          }
          journey={{
            title: tr("journey.title"),
            note: lastMove
              ? lastMove.actorUserId && actorNames.get(lastMove.actorUserId)
                ? tr("journey.setBy", { stage: stageName(partnerLead.status), when: formatDate(lastMove.at, locale), who: actorNames.get(lastMove.actorUserId)! })
                : t("detail.stageSince", { stage: stageName(partnerLead.status), when: formatDate(since, locale) })
              : null,
            body: <PartnerLeadJourney partnerLeadId={partnerLead.id} steps={steps} interactive={workingLead} convert={convertForm} />,
          }}
        />
      </HeadBand>

      {partnerLead.status === "disqualified" ? (
        <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-danger)] bg-[var(--fx-surface)] px-4 py-3">
          <p className="text-sm font-medium">
            {partnerLead.disqualifiedAt ? t("detail.disqualifiedOn", { date: formatDate(partnerLead.disqualifiedAt, locale) }) : t("disqualifiedNote")}
          </p>
          {partnerLead.disqualifiedReason ? <p className="mt-1 text-sm text-muted-foreground">{partnerLead.disqualifiedReason}</p> : null}
        </div>
      ) : null}

      <MetricStrip label={tr("glance")} metrics={metrics} />

      <RecordColumns
        work={
          <RecordCommitments subject={{ contactId: partnerLead.contactId }} tasks={toTaskItems(tasks, locale)} attention={[]} call={null} email={email} />
        }
        facts={
          <>
          <RecordCard
            title={t("detail.partnershipTitle")}
            head={
              <Popup variant="icon" ariaLabel={editTitle} icon={<Pencil className="size-3.5" aria-hidden />} title={editTitle} dialogSize="lg">
                {editForm}
              </Popup>
            }
          >
            <Facts>
              <Fact label={t("detail.kind")}>{optionLabel(kindItems, partnerLead.kind)}</Fact>
              <Fact label={t("table.region")}>{partnerLead.location || notSet}</Fact>
              <Fact label={t("table.company")}>
                {companyName && partnerLead.companyId ? (
                  <Link href={`/companies/${partnerLead.companyId}`} className="hover:text-accent-700">
                    {companyName}
                  </Link>
                ) : (
                  companyName || notSet
                )}
              </Fact>
              <Fact label={t("detail.website")}>
                {website ? (
                  <a href={website} target="_blank" rel="noreferrer" className="hover:text-accent-700">
                    {company?.website}
                  </a>
                ) : (
                  notSet
                )}
              </Fact>
              <Fact label={t("detail.source")}>
                <span className="capitalize">{partnerLead.source}</span>
              </Fact>
            </Facts>
            <div className="border-t border-border/60 px-5 py-4">
              <p className="text-xs text-muted-foreground">{t("detail.natureTitle")}</p>
              <p className={cx("mt-1 text-sm break-words whitespace-pre-wrap", !partnerLead.partnershipNature && "text-muted-foreground")}>
                {partnerLead.partnershipNature || t("detail.noNature")}
              </p>
              {partnerLead.message ? (
                <>
                  <p className="mt-4 text-xs text-muted-foreground">{t("detail.notes")}</p>
                  <p className="mt-1 text-sm break-words whitespace-pre-wrap">{partnerLead.message}</p>
                </>
              ) : null}
            </div>
          </RecordCard>
          {/* The team's own fields (PART-09), added and edited here as on a lead. */}
          <FieldsCard entity="partner_lead" recordId={partnerLead.id} values={partnerLead.customFields} admin={user.role === "admin"} />
          </>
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
            empty={t("detail.activityEmpty")}
          />
        }
      />
    </div>
    </ModalRecord>
  );
}
