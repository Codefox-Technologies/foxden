import { NextMeeting } from "@/components/arctic/next-meeting";
import { OfferMeeting } from "@/components/arctic/offer-meeting";
import type { Metadata } from "next";
import Link from "next/link";
import { growthScoreWords } from "@codefox/shared/contracts/growth-fennec.ts";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import {
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Kanban,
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
  Trophy,
} from "lucide-react";
import { db } from "@/db/client";
import { env, features } from "@/config/env";
import { callButtonMode, withCape } from "@/modules/calls/cape-dial";
import { recordTitle, requireUser } from "@/lib/session";
import { formatCentimes, sumByCurrency } from "@/common/money";
import { externalHref } from "@/lib/utils";
import { arcticDisplayText } from "@/lib/arctic-display";
import { pageParam } from "@/lib/pager";
import { toTaskItems } from "@/lib/task-items";
import { enumParam, hrefWith } from "@codefox/shared/list/params";
import { users as usersTable } from "@/db/schema";
import { humanizeOption, lookOf, optionsWithStored } from "@/modules/leads/constants";
import { offeredOptions, optionList } from "@/modules/settings/option-lists";
import { EditOptionList } from "@/components/edit-option-list";
import { picklistLooks } from "@/modules/settings/picklists";
import { timelineFor } from "@/modules/activities/service";
import { dealsForContact, getContactWithCompany } from "@/modules/contacts/repository";
import { emailStopOf } from "@/modules/messaging/unsubscribe";
import { personAvatar } from "@/modules/contacts/avatar";
import { companyLogo } from "@/modules/brand-kit/logo";
import { listContactSites } from "@/modules/companies/sites";
import { openDealForContact } from "@/modules/deals/contacts";
import { getAttributionOptions } from "@/modules/partners/repository";
import { leadsForContact } from "@/modules/leads/repository";
import { openWorkingLead } from "@/modules/leads/service";
import { ACTIVITY_GROUPS, touchGroup } from "@/modules/leads/detail-summary";
import { stageLabel } from "@/modules/leads/stage-labels";
import { tasksForSubject } from "@/modules/tasks/service";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { dialState } from "@/modules/calls/blocked-numbers";
import { cloudtalkApiReady } from "@/modules/calls/click-to-call";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { getSettings } from "@/modules/settings/registry";
import { requiredNow } from "@/modules/data-model/required-fields";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { Composer } from "@/components/composer";
import { GooglePanel } from "@/components/google-panel";
import { SwiftCard } from "@/components/swift/card";
import { SupportCard } from "@/components/culpeo/card";
import { CapeWaitingNotice } from "@/components/cape/waiting";
import { Popup } from "@/components/popup";
import { CompanyMark } from "@/components/company-mark";
import { EnrichButton } from "@/components/enrich-button";
import { Badge, formatDate, leadStatusTone, timeAgo } from "@/components/ui";
import { RecordActivity } from "@/components/record/activity";
import { RecordCommitments } from "@/components/record/commitments";
import { AllowEmailForm } from "@/components/record/allow-email-form";
import { RecordMenu } from "@/components/record/record-menu";
import { ReferralPartner } from "@/components/record/referral-partner";
import { ContactChips, Fact, Facts, MetricStrip, RecordCard, RecordColumns, RecordHeader, Unset } from "@/components/record/parts";
import { FieldsCard } from "@/components/record/custom-fields";
import { recordColumn } from "@/components/record/layout";
import { LayoutEditing } from "@/components/record/layout-editor";
import { layoutFor } from "@/modules/settings/record-cards";
import { ownRecordLayout } from "@/modules/settings/record-layout";
import { EditLayoutButton } from "@/components/record/edit-layout-button";
import { Avatar, Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { buttonClass } from "@brand/react/controls";
import { CallButton } from "../call-button";
import { enrichContactAction, patchContactFieldAction } from "../actions";
import { NewDealForm } from "../../deals/new-deal-form";
import { EditContactForm } from "./edit-contact-form";
import { ModalRecord } from "@/components/modal";
import { HeadBand } from "@brand/react/Frame";
import { FromApp } from "@brand/react/OtherApp";

export const dynamic = "force-dynamic";

const contactRow = cache((id: string) => getContactWithCompany(db, id));

const nameOf = (contact: { firstName: string; lastName: string; email: string | null }) =>
  `${contact.firstName} ${contact.lastName}`.trim() || contact.email || "Contact";

const ACTIVITY_PAGE_SIZE = 200;
const ACTIVITY_HEAD = 20;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return {
    title: await recordTitle(async () => {
      const row = await contactRow(id);
      return row ? nameOf(row.contact) : null;
    }, "Contact"),
  };
}

export default async function ContactDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const [{ id }, query, t, tc, tcon, td, tl, tr, tk, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations("contacts.detail"),
    getTranslations("common"),
    getTranslations("contacts"),
    getTranslations("deals"),
    getTranslations("leads"),
    getTranslations("record"),
    getTranslations("configKit"),
    getLocale(),
  ]);
  const activityPages = pageParam(query.t);
  const activityLimit = ACTIVITY_PAGE_SIZE * activityPages;

  // Taken before anything is read: "Allow email again" keeps a stop asked for after this.
  const readAt = new Date();
  const row = await contactRow(id);
  if (!row) notFound();
  const { contact, company } = row;
  const [
    timeline,
    deals,
    tasks,
    users,
    pipelines,
    contactLeads,
    contactSites,
    attribution,
    canApiCall,
    settings,
    openDeal,
    workingLead,
    looks,
    dealFields,
    languages,
    regions,
    emailStop,
  ] = await Promise.all([
    timelineFor(db, { contactId: contact.id }, activityLimit),
    dealsForContact(db, contact.id),
    tasksForSubject(db, { contactId: contact.id }),
    db.select({ id: usersTable.id, name: usersTable.name, kind: usersTable.kind, email: usersTable.email }).from(usersTable),
    // Archived ones too, to name the stage a closed opportunity sits in.
    listPipelinesWithStages(db, { archived: true }),
    leadsForContact(db, contact.id),
    listContactSites(db, contact.id),
    getAttributionOptions(db, { partnerId: contact.partnerId, forContactId: contact.id }),
    // Keyed on the viewer, not the contact.
    cloudtalkApiReady(db, user.id),
    getSettings(db),
    // A person has no owner column: it is their open opportunity's owner, else their working lead's, the rule
    // a missed call from them is routed by (modules/capture/service).
    openDealForContact(db, contact.id),
    openWorkingLead(db, contact.id),
    picklistLooks(db),
    activeCustomFields(db, "deal"),
    optionList(db, "language"),
    optionList(db, "region"),
    emailStopOf(db, contact),
  ]);

  const now = new Date();
  const name = nameOf(contact);
  const logo = company ? companyLogo(company.brandKit) : null;
  const lushaEnabled = features.lusha();
  // `off` is an instance with no CloudTalk: no button rather than a `ct+tel:` link nothing answers. With
  // "Call with Cape" on, it hands the number to Cape.
  const callMode = callButtonMode({ capeDial: features.capeDial(), cloudtalk: features.cloudtalk(), cloudtalkApi: canApiCall });
  const capeOrigin = withCape(callMode) ? env().CAPE_ORIGIN ?? null : null;
  // The button is hidden on a Do-Not-Call contact; the server re-checks that regardless.
  const dial = await dialState(db, contact);
  const { phone: callMobile, directPhone: callDirect, hqPhone: callHq } = dial;
  const firstNumber = callMobile
    ? ({ field: "phone", e164: callMobile } as const)
    : callDirect
      ? ({ field: "directPhone", e164: callDirect } as const)
      : callHq
        ? ({ field: "hqPhone", e164: callHq } as const)
        : null;
  const call = firstNumber ? (
    callMode === "off" ? (
      <a href={`tel:${firstNumber.e164}`} className={buttonClass({ variant: "primary" })}>
        <Phone className="size-4" aria-hidden />
        {t("callNow")}
      </a>
    ) : (
      <CallButton contactId={contact.id} field={firstNumber.field} e164={firstNumber.e164} mode={callMode} capeOrigin={capeOrigin} label={t("callNow")} />
    )
  ) : null;
  const linkedin = externalHref(contact.linkedinUrl);
  // Who asked for email to stop: the person's own use of the link comes before a product's ask.
  let stopWords = emailStop?.link ? t("emailStop.byLink") : null;
  let stopElsewhere: string | null = null;
  if (emailStop?.setBy?.by === "growth") {
    const ts = await getTranslations("swift");
    const reason = emailStop.setBy.reason;
    const asked = reason && ts.has(`emailStop.${reason}`) ? ts(`emailStop.${reason}`) : ts("emailStop.asked");
    stopWords = stopWords ? ts("emailStop.both", { asked, link: stopWords }) : asked;
    stopElsewhere = ts("emailStop.staysThere");
  }
  const userById = new Map(users.map((u) => [u.id, u]));
  const actorNames = new Map(users.map((u) => [u.id, u.name]));
  const ownerId = openDeal?.ownerId ?? workingLead?.ownerId ?? null;
  const owner = ownerId ? userById.get(ownerId) : undefined;
  const stageName = new Map(pipelines.flatMap((p) => p.stages.map((s) => [s.id, s.name] as const)));
  const option = (kind: "leadSourceOptions" | "companySizeOptions", s: string | null) =>
    s
      ? (lookOf(looks, kind === "leadSourceOptions" ? "lead_source" : "company_size", s)?.label ??
        (tl.has(`new.${kind}.${s}`) ? tl(`new.${kind}.${s}`) : humanizeOption(s)))
      : null;

  const shown = (key: string) => fieldShown(settings.hiddenFields, "contact", key);
  const editForm = (
    <EditContactForm
      contactId={contact.id}
      leadSources={settings.leadSources}
      hidden={settings.hiddenFields}
      required={requiredNow(settings.requiredFields, "contact")}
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
        companyName: company?.name ?? "",
        leadSource: contact.leadSource ?? "",
        vertical: contact.vertical ?? "",
        companySize: contact.companySize ?? "",
        location: contact.location ?? "",
        notes: contact.notes ?? "",
      }}
    />
  );
  const pencil = (label: string) => (
    <Popup variant="icon" ariaLabel={label} icon={<Pencil className="size-3.5" aria-hidden />} title={t("editTitle")} description={t("editDescription")} dialogSize="lg">
      {editForm}
    </Popup>
  );
  const logActivity = (size: "default" | "sm") => (
    <Popup size={size} icon={<NotebookPen className={size === "sm" ? "size-3.5" : "size-4"} aria-hidden />} label={td("page.logActivity")} title={td("page.logActivity")} description={t("logActivityHint")}>
      <Composer contactId={contact.id} dialog />
    </Popup>
  );

  // Money is summed per currency, never across, and only the largest is shown.
  const openDeals = deals.filter((d) => d.status === "open");
  const wonDeals = deals.filter((d) => d.status === "won");
  const money = (totals: ReturnType<typeof sumByCurrency>) =>
    totals[0]
      ? `${formatCentimes(totals[0].total, totals[0].currency)}${totals.length > 1 ? ` ${t("otherCurrencies", { count: totals.length - 1 })}` : ""}`
      : null;
  const conversations = { calls: 0, emails: 0, meetings: 0, linkedin: 0 };
  for (const item of timeline) {
    const group = touchGroup(item, now);
    if (group) conversations[group] += 1;
  }
  const touchpoints = conversations.calls + conversations.emails + conversations.meetings + conversations.linkedin;
  // The leads list's "Last touch" (`lastContactedAtExpr`) over this feed.
  const lastContact = timeline.find((item) => touchGroup(item, now));
  const openTasks = tasks.filter((task) => !task.completedAt);
  const overdueTasks = openTasks.filter((task) => task.dueAt && task.dueAt < now);

  const activityFilter = enumParam(query.activity, ACTIVITY_GROUPS) ?? null;
  const activityHref = (group: string) =>
    hrefWith(`/contacts/${contact.id}`, { t: activityPages > 1 ? String(activityPages) : undefined, activity: group === "all" ? undefined : group });
  const moreHref = hrefWith(`/contacts/${contact.id}`, { t: String(activityPages + 1), activity: activityFilter ?? undefined });
  const rowLink = "flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))]";

  const face = <Avatar name={name} image={personAvatar(contact.avatarUrl, contact.email)} hue={personHue(contact.id)} person={contact.id} size="xl" />;
  const layout = layoutFor(settings.recordLayout, await ownRecordLayout(db, user.id), "contact");
  const editing = query.customise === "1";
  return (
    <ModalRecord face={face} name={name}>
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      <HeadBand composition="record">
        <Link href="/contacts" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {t("breadcrumb")}
        </Link>

        <RecordHeader
          kind="contact"
          face={face}
          title={name}
          favourite={contact.id}
          badges={contact.archivedAt ? <Badge tone="serious">{tcon("archivedBadge")}</Badge> : null}
          subtitle={
            <>
              {contact.jobTitle && shown("jobTitle") ? <span>{contact.jobTitle}</span> : null}
              {contact.jobTitle && shown("jobTitle") && company ? <span>{tl("detail.at")}</span> : null}
              {company ? (
                <Link href={`/companies/${company.id}`} className="inline-flex items-center gap-1.5 font-medium text-foreground hover:text-accent-700">
                  <CompanyMark name={company.name} image={logo} size="xs" />
                  {company.name}
                </Link>
              ) : null}
              {contact.location && shown("location") ? (
                <span className="inline-flex items-center gap-1"><MapPin size={13} aria-hidden />{contact.location}</span>
              ) : null}
            </>
          }
          actions={
            <>
              {call}
              {contact.email ? (
                <a href={`mailto:${contact.email}`} className={buttonClass()}>
                  <Mail className="size-4" aria-hidden />
                  {t("emailNow")}
                </a>
              ) : null}
              {contact.archivedAt ? null : <OfferMeeting record={{ kind: "contact", id: contact.id }} />}
              {logActivity("default")}
              <Popup size="default" label={tc("edit")} title={t("editTitle")} description={t("editDescription")} dialogSize="lg">
                {editForm}
              </Popup>
              <EditLayoutButton href={`/contacts/${contact.id}`} editing={editing} />
              <RecordMenu
                kind="contact"
                id={contact.id}
                admin={user.role === "admin"}
                isTest={false}
                flaggedCompany={null}
                doNotCall={{ contactId: contact.id, on: dial.doNotCall }}
                switchboardRefused={dial.switchboardRefused || dial.refusedFor.switchboard.length > 0}
                refusedForClient={dial.refusedFor.person.length > 0}
                archive={!contact.archivedAt}
                unarchive={Boolean(contact.archivedAt)}
              />
            </>
          }
          facts={
            <>
              {owner ? (
                <span title={tl("detail.ownerTitle")} className="inline-flex px-1.5 py-1">
                  <span className="sr-only">{tl("detail.ownerTitle")}: </span>
                  <Person name={owner.name} image={personAvatar(null, owner.email, settings.gravatarPhotos)} hue={personHue(owner.id)} person={owner.id} size="xs" />
                </span>
              ) : null}
              <span>
                {humanizeOption(contact.source)}
                {contact.sourceDetail ? ` ${t("via", { detail: arcticDisplayText(contact.sourceDetail) })}` : null}
              </span>
              <span>{t("addedAgo", { ago: timeAgo(contact.createdAt, locale) })}</span>
              <NextMeeting contactId={contact.id} />
              {dial.doNotCall ? <Badge tone="serious">{dial.flaggedBy ? tl("detail.flaggedDoNotCall", { provider: dial.flaggedBy }) : tl("detail.doNotCall")}</Badge> : null}
              {dial.switchboardRefused ? <Badge tone="serious">{tl("detail.switchboardDoNotCall")}</Badge> : null}
              {dial.notFor.length ? <Badge tone="serious">{tl("detail.clientDoNotCall", { clients: dial.notFor.join(", ") })}</Badge> : null}
              {emailStop ? (
                <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Badge tone="serious">{t("emailStop.badge")}</Badge>
                  <span>{[stopWords, formatDate(emailStop.since, locale)].filter(Boolean).join(", ")}</span>
                  {user.role === "admin" ? (
                    <Popup
                      variant="link"
                      dialogSize="sm"
                      label={t("emailStop.allow")}
                      title={t("emailStop.confirmTitle", { name })}
                      description={[stopWords ? `${stopWords}.` : t("emailStop.noRecord"), t("emailStop.confirm"), stopElsewhere].filter(Boolean).join(" ")}
                    >
                      <AllowEmailForm contactId={contact.id} seenAt={readAt.toISOString()} />
                    </Popup>
                  ) : null}
                </span>
              ) : null}
            </>
          }
          chips={
            <>
              {contact.email || contact.phone || contact.directPhone || contact.hqPhone || linkedin ? (
                <ContactChips
                  contactId={contact.id}
                  email={contact.email}
                  numbers={[
                    { field: "phone", icon: Smartphone, label: tcon("new.mobile"), value: contact.phone, e164: callMobile },
                    { field: "directPhone", icon: Phone, label: tcon("new.phoneDirect"), value: contact.directPhone, e164: callDirect },
                    { field: "hqPhone", icon: Building2, label: tcon("new.phoneHq"), value: contact.hqPhone, e164: callHq },
                  ]}
                  linkedin={linkedin ? { href: linkedin, label: t("linkedin") } : null}
                  callMode={callMode}
                  capeOrigin={capeOrigin}
                />
              ) : (
                <Popup variant="link" label={tl("detail.addContactDetails")} title={t("editTitle")} description={t("editDescription")} dialogSize="lg">
                  {editForm}
                </Popup>
              )}
              {lushaEnabled ? <EnrichButton action={enrichContactAction.bind(null, contact.id, null)} /> : null}
            </>
          }
        />
      </HeadBand>

      <MetricStrip
        label={tr("glance")}
        metrics={[
          { key: "open", icon: Kanban, label: t("tiles.open"), value: openDeals.length, hint: money(sumByCurrency(openDeals)), href: "#opportunities" },
          { key: "won", icon: Trophy, label: t("tiles.won"), value: wonDeals.length, hint: money(sumByCurrency(wonDeals)), href: "#opportunities" },
          {
            key: "touchpoints",
            icon: MessagesSquare,
            label: tl("detail.tiles.touchpoints"),
            value: touchpoints,
            hint: touchpoints ? tl("detail.tiles.touchpointsHint", conversations) : null,
            href: "#activity",
          },
          {
            key: "lastContact",
            icon: PhoneCall,
            label: tl("detail.tiles.lastContact"),
            value: lastContact ? timeAgo(lastContact.occurredAt, locale) : tl("table.never"),
            hint: lastContact ? formatDate(lastContact.occurredAt, locale) : null,
            href: "#activity",
          },
          {
            key: "openTasks",
            icon: ListChecks,
            label: tl("detail.tiles.openTasks"),
            value: openTasks.length,
            hint: overdueTasks.length ? tl("detail.tiles.overdue", { count: overdueTasks.length }) : null,
            href: "#next-steps",
          },
        ]}
      />

      {features.capeLink() ? <CapeWaitingNotice subject={{ contactId: contact.id }} /> : null}

      <LayoutEditing editing={editing} object="contact" layout={layout} admin={user.role === "admin"} own={layout.own}>
      <RecordColumns
        work={
          recordColumn(layout, "work", {
            commitments: <RecordCommitments subject={{ contactId: contact.id }} tasks={toTaskItems(tasks, locale)} attention={[]} call={call} email={contact.email} />,

            opportunities: <RecordCard
              id="opportunities"
              title={t("deals")}
              head={
                <Popup icon={<Plus className="size-3.5" aria-hidden />} label={td("new.title")} title={td("new.title")} description={td("new.subtitle")} dialogSize="lg">
                  <NewDealForm
                    defaultOwnerId={user.id}
                    customFields={dealFields}
                    rules={settings.requiredFields}
                    hidden={settings.hiddenFields}
                    currencies={settings.currencies}
                    defaultCurrency={settings.defaultCurrency}
                    defaultContactId={contact.id}
                    pipelines={pipelines.filter((pipeline) => !pipeline.archivedAt).map((pipeline) => ({
                      id: pipeline.id,
                      name: `${pipeline.brandName} · ${pipeline.name}`,
                      stages: pipeline.stages
                        .filter((stage) => !stage.isWon && !stage.isLost && !stage.archivedAt)
                        .map((stage) => ({ id: stage.id, name: stage.name })),
                    }))}
                    contacts={[{
                      id: contact.id,
                      label: `${contact.firstName} ${contact.lastName}`.trim() + (company ? ` — ${company.name}` : ""),
                    }]}
                    users={users.filter((u) => u.kind === "person")}
                  />
                </Popup>
              }
            >
              {deals.length === 0 ? (
                <p className="px-5 py-6 text-center text-sm text-muted-foreground">{t("noDeals")}</p>
              ) : (
                // Scrolls inside the card, not the page.
                <ul className="max-h-[min(60dvh,460px)] divide-y divide-border/60 overflow-y-auto overscroll-contain">
                  {deals.map((deal) => {
                    const dealOwner = deal.ownerId ? userById.get(deal.ownerId) : undefined;
                    return (
                      <li key={deal.id}>
                        <Link href={`/deals/${deal.id}`} className={`${rowLink} flex-wrap`}>
                          <div className="min-w-0 flex-1 basis-60">
                            <p className="truncate text-sm font-medium">{deal.title}</p>
                            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                              <span className="inline-flex items-center gap-1">
                                <Kanban size={12} aria-hidden />
                                {stageName.get(deal.stageId) ?? "—"}
                              </span>
                              {dealOwner ? <Person name={dealOwner.name} image={personAvatar(null, dealOwner.email, settings.gravatarPhotos)} hue={personHue(dealOwner.id)} person={dealOwner.id} size="xs" /> : null}
                              {/* On someone else's opportunity, not its main contact. */}
                              {deal.role === "attached" ? <span>{td("detail.alsoOn")}</span> : null}
                            </div>
                          </div>
                          <span className="flex shrink-0 items-center gap-3">
                            {deal.valueCentimes !== null ? (
                              <span className="text-sm font-semibold tabular-nums">{formatCentimes(deal.valueCentimes, deal.currency)}</span>
                            ) : null}
                            <Badge tone={deal.status === "won" ? "good" : deal.status === "lost" ? "serious" : "accent"}>{tc(deal.status)}</Badge>
                            <ArrowUpRight size={14} className="text-accent-700" aria-hidden />
                          </span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
            </RecordCard>,
          }, editing)
        }
        facts={
          recordColumn(layout, "facts", {
            details: <RecordCard title={t("details")} head={pencil(t("editTitle"))}>
              <Facts>
                {shown("leadSource") ? <Fact label={tl("new.leadSource")}>{option("leadSourceOptions", contact.leadSource) ?? <Unset>{tl("detail.notSet")}</Unset>}</Fact> : null}
                <Fact label={tcon("table.added")}>{formatDate(contact.createdAt, locale)}</Fact>
                {contact.growthScore !== null ? (
                  <Fact label={t("marketingScore")}>
                    {contact.growthScoreUrl ? (
                      <FromApp app="growth" href={contact.growthScoreUrl}>
                        {growthScoreWords({ score: contact.growthScore, band: contact.growthScoreBand })}
                      </FromApp>
                    ) : (
                      growthScoreWords({ score: contact.growthScore, band: contact.growthScoreBand })
                    )}
                  </Fact>
                ) : null}
              </Facts>
            </RecordCard>,

            customFields: (
              <FieldsCard
                entity="contact"
                recordId={contact.id}
                values={contact.customFields}
                admin={user.role === "admin"}
                builtin={[
                  ...(layout.off.includes("company")
                    ? [
                        {
                          key: "companySize",
                          value: contact.companySize,
                          action: patchContactFieldAction.bind(null, contact.id, "companySize"),
                          options: optionsWithStored(settings.companySizes, contact.companySize ?? "", (v) => option("companySizeOptions", v) ?? v),
                        },
                        { key: "vertical", value: contact.vertical, action: patchContactFieldAction.bind(null, contact.id, "vertical") },
                        {
                          key: "location",
                          value: contact.location,
                          action: patchContactFieldAction.bind(null, contact.id, "location"),
                          // With no region list, free text.
                          options: regions.length ? offeredOptions(regions, contact.location) : undefined,
                          editList: user.role === "admin" && regions.length ? <EditOptionList list="region" title={tk("regions")} items={regions} /> : undefined,
                        },
                      ]
                    : []),
                  {
                    key: "preferredLanguage",
                    value: contact.preferredLanguage,
                    action: patchContactFieldAction.bind(null, contact.id, "preferredLanguage"),
                    options: offeredOptions(languages, contact.preferredLanguage),
                    editList: user.role === "admin" ? <EditOptionList list="language" title={tl("detail.languages")} items={languages} /> : undefined,
                  },
                ]}
              />
            ),

            company: <RecordCard
              title={tcon("table.company")}
              head={
                <>
                  {pencil(tl("detail.editCompany"))}
                  {company ? (
                    <Link href={`/companies/${company.id}`} className="inline-flex items-center gap-1 px-1.5 text-xs font-medium text-accent-700">
                      {tl("detail.openCompanyLink")}<ArrowUpRight size={14} aria-hidden />
                    </Link>
                  ) : null}
                </>
              }
            >
              <div className="flex items-center gap-3 px-5 pt-4">
                {company ? <CompanyMark name={company.name} image={logo} size="md" /> : null}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{company?.name ?? tl("detail.noCompany")}</p>
                  {shown("location") ? <p className="text-xs text-muted-foreground">{contact.location || tl("detail.noRegion")}</p> : null}
                </div>
              </div>
              <Facts>
                {shown("companySize") ? <Fact label={tl("new.companySize")}>{option("companySizeOptions", contact.companySize) ?? <Unset>{tl("detail.notSet")}</Unset>}</Fact> : null}
                {shown("vertical") ? <Fact label={tl("new.vertical")}>{contact.vertical || <Unset>{tl("detail.notSet")}</Unset>}</Fact> : null}
              </Facts>
            </RecordCard>,

            leads: contactLeads.length > 0 ? (
              <RecordCard title={t("leads")}>
                <ul className="max-h-80 divide-y divide-border/60 overflow-y-auto overscroll-contain">
                  {contactLeads.map((lead) => (
                    <li key={lead.id}>
                      <Link href={`/leads/${lead.id}`} className={rowLink}>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">{td("detail.capturedOn", { date: formatDate(lead.createdAt, locale) })}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">{humanizeOption(lead.source)}</p>
                        </div>
                        <Badge tone={leadStatusTone(lead.status)}>
                          {stageLabel(settings.leadStageLabels, lead.status, (k) => tl(`statuses.${k}`))}
                        </Badge>
                        <ArrowUpRight size={14} className="shrink-0 text-accent-700" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
              </RecordCard>
            ) : null,

            support: features.culpeoSupport() ? <SupportCard subject={{ contactId: contact.id }} userId={user.id} /> : null,

            sites: contactSites.length > 0 ? (
              <RecordCard title={t("sites")}>
                <ul className="max-h-80 divide-y divide-border/60 overflow-y-auto overscroll-contain">
                  {contactSites.map((site) => (
                    <li key={site.siteId}>
                      <Link href={`/companies/${site.companyId}#sites`} className={rowLink}>
                        <MapPin size={14} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{site.siteName}</p>
                          {site.address || site.location ? (
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">{[site.address, site.location].filter(Boolean).join(" · ")}</p>
                          ) : null}
                        </div>
                        <ArrowUpRight size={14} className="shrink-0 text-accent-700" aria-hidden />
                      </Link>
                    </li>
                  ))}
                </ul>
              </RecordCard>
            ) : null,

            /* The partners module can be switched off, and contacts are core, so the gate sits here. */
            referralPartner: features.module("partners") ? (
              <ReferralPartner entity="contact" entityId={contact.id} attribution={attribution} conflict={false} />
            ) : null,

            notes: contact.notes ? (
              <RecordCard title={tcon("new.notes")} head={pencil(tl("detail.editNotes"))}>
                <p className="px-5 py-4 text-sm break-words whitespace-pre-wrap text-muted-foreground">{contact.notes}</p>
              </RecordCard>
            ) : null,

            swift: features.growthLink() ? <SwiftCard contactId={contact.id} userId={user.id} /> : null,

            google: features.mailSync() ? <GooglePanel contactId={contact.id} /> : null,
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
