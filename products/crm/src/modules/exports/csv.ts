import { createTranslator } from "next-intl";
import { businessDateString } from "@/common/business-days";
import { db } from "@/db/client";
import { partnerLeads, partnerStatus, partners, deals } from "@/db/schema";
import { enumParam } from "@codefox/shared/list/params";
import messages from "../../../messages/en.json";
import { companiesToCsv } from "@/modules/companies/export";
import { listCompanies } from "@/modules/companies/repository";
import { contactsToCsv } from "@/modules/contacts/export";
import { contactPeople, listContacts } from "@/modules/contacts/repository";
import { activeCustomFields, relationNames } from "@/modules/custom-fields/service";
import { customListQuery } from "@/modules/custom-fields/lists";
import { FOCI, focusRules, matchesFocus, warmthBand } from "@/modules/deals/board-focus";
import { dealsToCsv } from "@/modules/deals/export";
import { listBoardDeals } from "@/modules/deals/repository";
import { leadSourceLabel } from "@/modules/leads/constants";
import { leadsToCsv } from "@/modules/leads/export";
import { LEAD_INVENTORY_STAGES } from "@/modules/leads/inventory";
import { renameMessages, type RecordNouns } from "@/modules/leads/noun";
import { reachedStep } from "@/modules/leads/progression-stages";
import { LEADS_TO_WORK, listLeads } from "@/modules/leads/repository";
import type { Lead } from "@/modules/leads/service";
import { stageLabel } from "@/modules/leads/stage-labels";
import { partnerLeadsToCsv } from "@/modules/partner-leads/export";
import { listPartnerLeads } from "@/modules/partner-leads/repository";
import { partnersToCsv } from "@/modules/partners/export";
import { listPartners } from "@/modules/partners/repository";
import type { Partner } from "@/modules/partners/service";
import { leadStages } from "@/modules/settings/option-lists";
import { picklistLooks } from "@/modules/settings/picklists";
import { getSettings } from "@/modules/settings/registry";
import { tasksToCsv } from "@/modules/tasks/export";
import { listOpenTasks, TASK_DUE_FILTERS, TASK_KINDS, TASK_SLA_FILTERS, TASK_STATUSES } from "@/modules/tasks/service";

/**
 * Each list's CSV export, from the same filters its page puts in the address (`q`, `owner`, `status` and the rest),
 * so the file holds what the list showed. The `/api/<list>/export` routes and the `export_records` MCP tool both
 * call `exportCsv`: the routes read the session and send the file, the tool returns it as a file.
 */

export const EXPORT_OBJECTS = ["leads", "contacts", "companies", "deals", "tasks", "partners", "partner_leads"] as const;
export type ExportObject = (typeof EXPORT_OBJECTS)[number];

// Cap so a pathologically large list can't OOM the export. 50k rows is a few MB of CSV; beyond that, filter first.
const MAX_EXPORT_ROWS = 50_000;
const STAGE_KEY_SHAPE = /^[a-z0-9][a-z0-9_]{0,39}$/;

/** The page's words for the instance's records, as `i18n/request.ts` renames them per request. */
type Words = { (key: string): string; has(key: string): boolean };
function words(namespace: "leads" | "common", nouns: RecordNouns): Promise<Words> {
  return Promise.resolve(createTranslator({ locale: "en", messages: renameMessages(messages, nouns), namespace }) as unknown as Words);
}

export interface CsvExport {
  csv: string;
  fileName: string;
}

/** One list's CSV, filtered by the page's own address parameters. `userId` is who asks (a task list's `owner=me`). */
export function exportCsv(object: ExportObject, params: URLSearchParams, userId: string): Promise<CsvExport> {
  switch (object) {
    case "companies":
      return companiesCsv(params);
    case "contacts":
      return contactsCsv(params);
    case "deals":
      return dealsCsv(params);
    case "leads":
      return leadsCsv(params);
    case "partner_leads":
      return partnerLeadsCsv(params);
    case "partners":
      return partnersCsv(params);
    case "tasks":
      return tasksCsv(params, userId);
  }
}

async function companiesCsv(params: URLSearchParams): Promise<CsvExport> {
    const rows = await listCompanies(db, {
    query: params.get("q") ?? undefined,
    region: params.get("region") ?? undefined,
    hasOpenDeals: params.get("hasOpenDeals") === "1",
    // The rest of what the bar offers. Without these the CSV was a different
    // list under the name of the one on screen: "Nobody on it yet" narrowed the
    // table and not the file, so exporting that view handed back every company,
    // and the column you had just sorted by was thrown away. The contacts
    // export already read its own pair back; this one never did.
    withoutContacts: params.get("noContacts") === "1",
    sort: params.get("sort") ?? undefined,
    dir: params.get("dir") ?? undefined,
    limit: MAX_EXPORT_ROWS,
  });

  const custom = await activeCustomFields(db, "company");
  const csv = companiesToCsv(
    rows.map(({ company, contactCount, openDeals }) => ({
      name: company.name,
      website: company.website,
      phone: company.phone,
      contactCount,
      openDeals,
      createdAt: company.createdAt,
      customFields: company.customFields,
    })),
    custom,
    await relationNames(db, custom, rows.map((r) => r.company.customFields)),
  );

  const filename = `companies-${businessDateString()}.csv`;
  return { csv, fileName: filename };
}

async function contactsCsv(params: URLSearchParams): Promise<CsvExport> {
    const { rows } = await listContacts(db, {
    query: params.get("q") ?? undefined,
    source: params.get("source") ?? undefined,
    companyId: params.get("companyId") ?? undefined,
    region: params.get("region") ?? undefined,
    hasOpenDeals: params.get("hasOpenDeals") === "1",
    // The rest of what the list offers. Without these the CSV was a different
    // list under the name of the one on screen: archived people missing from an
    // export taken on the Archived tab, and the column you had just sorted by
    // thrown away.
    archivedOnly: params.get("archived") === "1",
    sort: params.get("sort") ?? undefined,
    dir: params.get("dir") ?? undefined,
    // Mirror the Contacts page: the people on an opportunity, unless the list
    // is set to Everyone (PLAT-06), so the export is the list on screen.
    converted: contactPeople(params.get("people")) === "opportunity",
    limit: MAX_EXPORT_ROWS,
  });

  const custom = await activeCustomFields(db, "contact");
  const csv = contactsToCsv(
    rows.map(({ contact, companyName }) => ({
      firstName: contact.firstName,
      lastName: contact.lastName,
      jobTitle: contact.jobTitle,
      email: contact.email,
      phone: contact.phone,
      directPhone: contact.directPhone,
      hqPhone: contact.hqPhone,
      linkedinUrl: contact.linkedinUrl,
      companyName,
      source: contact.source,
      preferredLanguage: contact.preferredLanguage,
      createdAt: contact.createdAt,
      customFields: contact.customFields,
    })),
    custom,
    await relationNames(db, custom, rows.map((r) => r.contact.customFields)),
  );

  const filename = `contacts-${businessDateString()}.csv`;
  return { csv, fileName: filename };
}

async function dealsCsv(params: URLSearchParams): Promise<CsvExport> {
    const statusParam = params.get("status");
  const status =
    statusParam === "open" || statusParam === "won" || statusParam === "lost"
      ? statusParam
      : undefined;
  // "unassigned" is the list's "No owner": no user has that id, so it is
  // matched below rather than sent to the query.
  const owner = params.get("owner") || undefined;
  const focus = enumParam(params.get("focus"), FOCI);
  const now = new Date();
  const today = businessDateString(now);
  const settings = await getSettings(db);
  const custom = await activeCustomFields(db, "deal");
  const listed = await listBoardDeals(db, {
    pipelineSlug: params.get("pipeline") ?? undefined,
    ownerId: owner === "unassigned" ? undefined : owner,
    source: params.get("source") ?? undefined,
    status,
    stageSlug: params.get("stage") ?? undefined,
    query: params.get("q") ?? undefined,
    // The referral queue and the per-partner view are board filters like any
    // other; without them the button beside a narrowed board exported the whole
    // pipeline.
    partnerId: params.get("partner") ?? undefined,
    unconfirmedReferral: params.get("unconfirmed") === "1",
    // The opportunity's own fields, as the list filters by them.
    custom: customListQuery("deals", custom, Object.fromEntries(params), { tiebreak: deals.id }),
    limit: MAX_EXPORT_ROWS,
  });
  // The list's working views (closing this month, needs attention…), by the
  // same rule the page applies, so the file holds what the list showed.
  const rows = listed.filter(
    (d) =>
      (owner !== "unassigned" || d.ownerId === null) &&
      (!focus ||
        matchesFocus(
          {
            status: d.status,
            expectedClose: d.expectedClose,
            stageAgeDays: Math.max(0, Math.floor((now.getTime() - d.stageEnteredAt.getTime()) / 86_400_000)),
            cold: warmthBand(d.warmthScore, settings.dealWarmthBands) === "cold",
          },
          focus,
          today,
          focusRules(settings),
        )),
  );

  // The channel by the name the lists show, not its stored key (soft-launch test). The import does not read it back.
  const tc = await words("common", settings);
  const channelName = (value: string) => (tc.has(`sources.${value}`) ? tc(`sources.${value}`) : value);
  const csv = dealsToCsv(
    rows.map((d) => ({
      title: d.title,
      stageName: d.stageName,
      status: d.status,
      valueCentimes: d.valueCentimes,
      currency: d.currency,
      contactName: d.contactName,
      companyName: d.companyName,
      source: channelName(d.contactSource),
      ownerName: d.ownerName,
      createdAt: d.createdAt,
      expectedClose: d.expectedClose,
      pipelineName: d.pipelineName,
      contactEmail: d.contactEmail,
      contactPhone: d.contactPhone,
      wonAt: d.wonAt,
      lostAt: d.lostAt,
      customFields: d.customFields,
    })),
    custom,
    await relationNames(db, custom, rows.map((d) => d.customFields)),
  );

  const filename = `deals-${businessDateString()}.csv`;
  return { csv, fileName: filename };
}

async function leadsCsv(p: URLSearchParams): Promise<CsvExport> {
  const statusRaw = p.get("status");
  // The list's default view exports as it shows: New and Outreach attempted.
  const status =
    statusRaw === LEADS_TO_WORK
      ? LEADS_TO_WORK
      : statusRaw && STAGE_KEY_SHAPE.test(statusRaw)
        ? (statusRaw as Lead["status"])
        : undefined;

  // Any lead stage of the instance's, or an opportunity role (PROC-09), as the list takes it.
  const reachedParam = p.get("stageReached");
  const stageReached = reachedParam ? (reachedStep(reachedParam, (await leadStages(db)).map((s) => s.key)) ?? undefined) : undefined;
  const inventoryStage = enumParam(p.get("inventoryStage") ?? undefined, LEAD_INVENTORY_STAGES);
  const [{ rows }, settings] = await Promise.all([
    listLeads(db, {
      status,
      source: p.get("source") || undefined,
      leadSource: p.get("leadSource") || undefined,
      ownerId: p.get("owner") || undefined,
      region: p.get("region") || undefined,
      stageReached,
      inventoryStage,
      // All leads exports the bucket the list shows: not the discovery stages,
      // which the Opportunities board holds (the list page's `bucket`).
      bucket: !status && !inventoryStage && !stageReached,
      realOnly: p.get("realOnly") === "1",
      query: p.get("q") || undefined,
      limit: MAX_EXPORT_ROWS,
      // The CSV has no Last-contacted column, and at this limit the per-row
      // lookup is 50,000 probes into `activities` for a value never written out.
      withLastContacted: false,
    }),
    getSettings(db),
  ]);
  const custom = await activeCustomFields(db, "lead");

  // Status as the workspace calls the stage, else in words, never the slug.
  const stage = (slug: string) => stageLabel(settings.leadStageLabels, slug);
  // Lead sources by the names the list shows, never the stored slug.
  const [t, tc, looks] = await Promise.all([words("leads", settings), words("common", settings), picklistLooks(db)]);
  const sourceName = (value: string) => leadSourceLabel(value, settings.leadSources, t, looks) ?? value;
  // The channel by the name the list shows, as the lead source is (soft-launch test: it came out as "manual").
  const channelName = (value: string) => (tc.has(`sources.${value}`) ? tc(`sources.${value}`) : value);
  const csv = leadsToCsv(rows, stage, custom, await relationNames(db, custom, rows.map((r) => r.lead.customFields)), sourceName, channelName);
  const date = businessDateString();
  return { csv, fileName: `leads-${date}.csv` };
}

async function partnerLeadsCsv(p: URLSearchParams): Promise<CsvExport> {
  const statusRaw = p.get("status");
  // The list's tabs: a status on the instance's list, or To work (every working status). Either is
  // compared as written, so a value no status has filters to nothing rather than to everything.
  const status = statusRaw || undefined;
  const kind = p.get("kind") || undefined;

  const { rows } = await listPartnerLeads(db, {
    status,
    kind,
    ownerId: p.get("owner") || undefined,
    region: p.get("region") || undefined,
    query: p.get("q") || undefined,
    // Its own fields, as the list filters by them (K2).
    custom: customListQuery("partner_leads", await activeCustomFields(db, "partner_lead"), Object.fromEntries(p), { tiebreak: partnerLeads.id }),
    limit: MAX_EXPORT_ROWS,
  });

  const csv = partnerLeadsToCsv(rows);
  const date = businessDateString();
  return { csv, fileName: `partnership-leads-${date}.csv` };
}

async function partnersCsv(p: URLSearchParams): Promise<CsvExport> {
  const statusRaw = p.get("status");
  const status = (partnerStatus.enumValues as readonly string[]).includes(statusRaw ?? "")
    ? (statusRaw as Partner["status"])
    : undefined;

  // The partner's own fields: they filter the file as the list, and are its last columns (K2).
  const custom = await activeCustomFields(db, "partner");
  const { rows } = await listPartners(db, {
    status,
    ownerId: p.get("owner") || undefined,
    region: p.get("region") || undefined,
    query: p.get("q") || undefined,
    custom: customListQuery("partners", custom, Object.fromEntries(p), { tiebreak: partners.id }),
    limit: MAX_EXPORT_ROWS,
  });

  const csv = partnersToCsv(rows, custom, await relationNames(db, custom, rows.map((r) => r.partner.customFields)));
  const date = businessDateString();
  return { csv, fileName: `partners-${date}.csv` };
}

async function tasksCsv(params: URLSearchParams, userId: string): Promise<CsvExport> {
  
  const status = enumParam(params.get("status"), TASK_STATUSES);
  const ownerParam = params.get("owner") ?? undefined;
  // The whole SLA set plus "none", and the two filters the bar gained with the
  // due-window tiles. This read `sla === "first_response"` and nothing else, so
  // every other filter on screen was dropped and the CSV was a different list
  // under the name of the one being looked at.
  const sla = enumParam(params.get("sla"), TASK_SLA_FILTERS);
  const kind = enumParam(params.get("kind"), TASK_KINDS);
  const due = enumParam(params.get("due"), TASK_DUE_FILTERS);

  const { rows } = await listOpenTasks(db, {
    ownerId: ownerParam === "me" ? userId : ownerParam,
    status,
    slaKind: sla,
    kind,
    due,
    query: params.get("q") ?? undefined,
    limit: MAX_EXPORT_ROWS,
  });

  const csv = tasksToCsv(
    rows.map((t) => ({
      title: t.title,
      contactName: t.contactName,
      dealTitle: t.dealTitle,
      ownerName: t.ownerName,
      dueAt: t.dueAt,
      slaKind: t.slaKind,
      completedAt: t.completedAt,
      kind: t.kind,
      companyName: t.companyName,
    })),
  );

  const filename = `tasks-${businessDateString()}.csv`;
  return { csv, fileName: filename };
}
