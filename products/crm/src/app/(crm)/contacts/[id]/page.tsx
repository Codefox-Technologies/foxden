import type { Metadata } from "next";
import Link from "next/link";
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
import { requireUser } from "@/lib/session";
import { formatCentimes, sumByCurrency } from "@/common/money";
import { normalizePhone } from "@/common/normalize";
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
import { cloudtalkApiReady } from "@/modules/calls/click-to-call";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { getSettings } from "@/modules/settings/registry";
import { requiredNow } from "@/modules/data-model/required-fields";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { Composer } from "@/components/composer";
import { GooglePanel } from "@/components/google-panel";
import { Popup } from "@/components/popup";
import { CompanyMark } from "@/components/company-mark";
import { EnrichButton } from "@/components/enrich-button";
import { Badge, formatDate, leadStatusTone, timeAgo } from "@/components/ui";
import { RecordActivity } from "@/components/record/activity";
import { RecordCommitments } from "@/components/record/commitments";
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
import { NewDealForm } from "../../deals/new/new-deal-form";
import { EditContactForm } from "./edit-contact-form";
import { ModalRecord } from "@/components/modal";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";

// Cached per request so the tab title and the page body share one query.
const contactRow = cache((id: string) => getContactWithCompany(db, id));

/** The person as the page and the tab title name them. */
const nameOf = (contact: { firstName: string; lastName: string; email: string | null }) =>
  `${contact.firstName} ${contact.lastName}`.trim() || contact.email || "Contact";

// The activity reads a page at a time, as on the lead and opportunity pages: a
// full page probably has more behind it, and "Show earlier" reads one deeper.
const ACTIVITY_PAGE_SIZE = 200;
/** Entries shown before the fold. The rest are one click away. */
const ACTIVITY_HEAD = 20;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const row = await contactRow(id);
  return { title: row ? nameOf(row.contact) : "Contact" };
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
    // Rides along: it keys off the viewer, not the contact, so waiting for it
    // on its own bought nothing.
    cloudtalkApiReady(db, user.id),
    getSettings(db),
    // A person has no owner column. Who owns them is whoever owns the
    // relationship: their open opportunity's owner, else their working lead's,
    // the rule a missed call from them is routed by (modules/capture/service).
    openDealForContact(db, contact.id),
    openWorkingLead(db, contact.id),
    picklistLooks(db),
    // New opportunity asks for the opportunities' own fields (Corwin).
    activeCustomFields(db, "deal"),
    // The language list (PLAT-15), beside the person's language.
    optionList(db, "language"),
    // The region list (PLAT-18), beside the person's region.
    optionList(db, "region"),
  ]);

  const now = new Date();
  const name = nameOf(contact);
  const logo = company ? companyLogo(company.brandKit) : null;
  const lushaEnabled = features.lusha();
  // `off` is the instance with no CloudTalk at all: no button rather than one
  // that opens a `ct+tel:` link nothing on the machine answers. With "Call
  // with Cape" switched on (stage 9, review F6 I-3), it hands the number to Cape.
  const callMode = callButtonMode({ capeDial: features.capeDial(), cloudtalk: features.cloudtalk(), cloudtalkApi: canApiCall });
  const capeOrigin = withCape(callMode) ? env().CAPE_ORIGIN ?? null : null;
  // Click-to-call: normalise each number, and hide the button on a Do-Not-Call
  // contact (the server re-checks DNC regardless).
  const callMobile = contact.doNotCall ? null : normalizePhone(contact.phone);
  const callDirect = contact.doNotCall ? null : normalizePhone(contact.directPhone);
  const callHq = contact.doNotCall ? null : normalizePhone(contact.hqPhone);
  // The header's Call rings the person first: their mobile, then their own
  // line, then the switchboard.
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

  // The built-in fields an admin hid on Settings → Customize (Corwin).
  const shown = (key: string) => fieldShown(settings.hiddenFields, "contact", key);
  // The person's own details, in one form: the header's Edit and each card's pencil open it.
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
  // A note, a meeting or a call, in a dialog from the header and from Activity.
  const logActivity = (size: "default" | "sm") => (
    <Popup size={size} icon={<NotebookPen className={size === "sm" ? "size-3.5" : "size-4"} aria-hidden />} label={td("page.logActivity")} title={td("page.logActivity")} description={t("logActivityHint")}>
      <Composer contactId={contact.id} dialog />
    </Popup>
  );

  // The relationship in five numbers. Money is summed PER CURRENCY and only the
  // largest is shown: `deal.currency` varies, and adding AED into USD is the
  // mistake the reports made.
  const openDeals = deals.filter((d) => d.status === "open");
  const wonDeals = deals.filter((d) => d.status === "won");
  const money = (totals: ReturnType<typeof sumByCurrency>) =>
    totals[0]
      ? `${formatCentimes(totals[0].total, totals[0].currency)}${totals.length > 1 ? ` ${t("otherCurrencies", { count: totals.length - 1 })}` : ""}`
      : null;
  const conversations = { calls: 0, emails: 0, meetings: 0 };
  for (const item of timeline) {
    const group = touchGroup(item, now);
    if (group) conversations[group] += 1;
  }
  const touchpoints = conversations.calls + conversations.emails + conversations.meetings;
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
  // The person's own layout of the page, else the team's (Corwin).
  const layout = layoutFor(settings.recordLayout, await ownRecordLayout(db, user.id), "contact");
  // "Edit layout" on the page (Corwin): this page in edit mode, for the person or, by an admin, the team.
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
                doNotCall={{ contactId: contact.id, on: contact.doNotCall }}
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
              {/* The channel cased as the leads table shows it ("Manual"). */}
              <span>
                {humanizeOption(contact.source)}
                {contact.sourceDetail ? ` ${t("via", { detail: arcticDisplayText(contact.sourceDetail) })}` : null}
              </span>
              <span>{t("addedAgo", { ago: timeAgo(contact.createdAt, locale) })}</span>
              {contact.doNotCall ? <Badge tone="serious">{tl("detail.doNotCall")}</Badge> : null}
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
                    embedded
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
                // A person on thirty opportunities scrolls inside the card, not the page.
                <ul className="max-h-[min(60dvh,460px)] divide-y divide-border/60 overflow-y-auto overscroll-contain">
                  {deals.map((deal) => {
                    const dealOwner = deal.ownerId ? userById.get(deal.ownerId) : undefined;
                    return (
                      <li key={deal.id}>
                        <Link href={`/deals/${deal.id}`} className={`${rowLink} flex-wrap`}>
                          {/* On a phone the value and status drop under the title. */}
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
              </Facts>
            </RecordCard>,

            // Every field, built-in and the team's own, edited in place (Corwin).
            customFields: (
              <FieldsCard
                entity="contact"
                recordId={contact.id}
                values={contact.customFields}
                admin={user.role === "admin"}
                builtin={[
                  // A field shows once (Corwin): the name, job title, email, phone numbers
                  // and LinkedIn are the header's, where a rep acts from (Edit changes them), the
                  // lead source the Details card's, and size, vertical and region the Company
                  // card's while that card is on.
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
                          // The region picker (K1); with no list, free text.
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

            // Where the person came in: each lead they arrived as, at the stage it reached.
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

            /* Which of their company's places this person sits at. Attaching
                happens on the company page, where the sites are; this is the read. */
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

            /* The partners module can be switched off, and contacts are core, so
                the gate sits here (see components/record/referral-partner.tsx). */
            referralPartner: features.module("partners") ? (
              <ReferralPartner entity="contact" entityId={contact.id} attribution={attribution} conflict={false} />
            ) : null,

            notes: contact.notes ? (
              <RecordCard title={tcon("new.notes")} head={pencil(tl("detail.editNotes"))}>
                <p className="px-5 py-4 text-sm break-words whitespace-pre-wrap text-muted-foreground">{contact.notes}</p>
              </RecordCard>
            ) : null,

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
