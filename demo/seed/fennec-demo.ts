// Demo only. Mounted into the Fennec image as scripts/demo-larkmoor.ts and run with `npx tsx` after
// scripts/seed-demo.ts. Two pieces of Larkmoor's own configuration, then the link to Corsac:
//
// - A lead converts to a deal from New too (a fresh instance converts from every working stage after
//   it): Larkmoor qualifies a quote request on reading it ("Can convert from here", set_lead_stage).
// - Fennec's paper integration points at the NDA template demo/seed/corsac-demo.ts made: the NDA paper
//   kind draws from it, its Counterparty and Effective date boxes take Fennec's facts, and its one
//   role is the counterparty. Then each NDA and agreement already in Corsac is recorded on its deal,
//   in the state Corsac reports, so a deal's paper says what was sent and what came back signed.
//
// Before that, Larkmoor's history (datePastWork): seed-demo.ts makes every record as the demo starts, so each
// account, its person, company, lead, deal, timeline and tasks, moves back to when Larkmoor had it, on the one clock
// every demo seed keeps (the enquiries in Pampas, the NDAs in Corsac, the calls in Cape and Arctic, Culpeo's
// conversations): an account began before anything that happened about it. Stages are entered, deals won and lost
// on their own dates, answered enquiries have their first response done and a won deal its kickoff. The one
// enquiry that has just come in is Hollowmere's in Pampas (demo/seed/pampas-demo.ts), in nobody's CRM yet.
//
// Then the calls, on the timelines of the people they were with, as each app's link to Fennec files them:
// - Arctic's five meetings: each `meeting.enhanced`, built by the suite's own builder from the meeting Arctic's
//   seed made, recorded as a delivery from Arctic, which Fennec's worker puts on the person's timeline and the
//   deal with its action items as tasks.
// - Cape's week of calls (demo/seed/cape-demo.ts): each `call.completed`, built to the shared contract from Cape's
//   own rows and recorded as a delivery from Cape.
// The demo runs neither link, so this reads Arctic's and Cape's databases, as Cape's demo seed reads Fennec's.
// Culpeo has no link to Fennec, so its conversations stay in Culpeo. Ruth Calder and Jonah Pell are members first
// (ensureColleagues), so Ruth's calls are hers; the tasks and notices the worker raises from the filings are then
// dated from the calls and meetings (dateFiledWork), and the suite events queued for Admin from the story
// (dateSuiteEvents). Larkmoor chose its business clock (UTC, US dialling) when it set Fennec up (setBusinessClock).
//
// The deals seed-demo.ts made predate the paper integration, as a real team's would: the worker (started
// before this script) first evaluates the rules their creation queued, while paper is still off, so
// the NDA rule drafts nothing for a deal that has since been won or lost. Corsac starts beside Fennec,
// so its API is waited for too. Idempotent: a second run changes nothing.
import { createHash } from "node:crypto";
import { buildMeetingEnhanced, callCompletedSchema, CONTRACT_VERSION } from "@codefox/shared/contracts/events.ts";
import { and, asc, eq, inArray, isNull, like, notLike, sql as dsql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import postgres from "postgres";
import { normalizeCompanyName, normalizeEmail } from "../src/common/normalize";
import { db, sql, type Tx } from "../src/db/client";
import {
  activities, analyticsEvents, auditEvents, brands, bundleItems, bundles, callTargets, calls, companies, companyEngagement, contacts, customFieldDefs, dashboards, dealContacts, dealPapers,
  deals, decisions, discoveryMeetings, emailMessages, emailTemplates, favourites, forecastSnapshots, leads, notifications, partnerLeads, partnerPayouts, partners, pipelineMilestones,
  pipelineStages, pipelines, priceListItems, priceLists, products, proposalLines, proposals, salesTargets, savedViewPins, savedViews, sequenceEnrollments, sequenceSteps, sequences,
  siteContacts, sites, tasks, users,
} from "../src/db/schema";
import { createCustomField } from "../src/modules/custom-fields/service";
import { createDashboard } from "../src/modules/dashboards/service";
import { quoteTotals } from "../src/modules/proposals/totals";
import { arcticMeetingIdempotencyKey } from "../src/modules/capture/arctic-webhook";
import { capeIdempotencyKey } from "../src/modules/capture/cape-call";
import { recordWebhookDelivery } from "../src/modules/capture/service";
import { kickoffTitle } from "../src/modules/deals/kickoff-title";
import { getTemplate } from "../src/modules/integrations/corsac/client";
import { advanceLeadStatus } from "../src/modules/leads/service";
import { closingPaperName } from "../src/modules/paper/kinds";
import { paperStatusFor } from "../src/modules/paper/service";
import { setStageConverts } from "../src/modules/settings/option-lists";
import { getSettings, setSetting, SettingsError } from "../src/modules/settings/registry";

const SIGNER_ROLE = "Client signer";

/** The demo person's name, the same in every app's seed (DEMO_NAME when the compose sets one). */
const VISITOR = process.env.DEMO_NAME?.trim() || "Tamsin Reed";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.now();
const today = now - (now % DAY);
const ago = (hours: number) => new Date(now - hours * HOUR);
/** `day` days ago (0 today) at `hour` UTC: demo/seed/cape-demo.ts's clock. */
const at = (day: number, hour: number) => new Date(today - day * DAY + hour * HOUR);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface ListedDocument {
  id: string;
  title: string;
  status: "draft" | "pending" | "completed" | "declined" | "voided" | "expired";
  createdAt?: string | null;
  sentAt: string | null;
  completedAt: string | null;
}

async function corsac(path: string): Promise<{ data: ListedDocument[] } | null> {
  const origin = process.env.CORSAC_ORIGIN;
  const key = process.env.CORSAC_API_KEY;
  if (!origin || !key) return null;
  const res = await fetch(new URL(path, origin), { headers: { authorization: `Bearer ${key}`, accept: "application/json" } }).catch(() => null);
  return res?.ok ? ((await res.json()) as { data: ListedDocument[] }) : null;
}

/** Corsac's templates, once its API answers and its seed has made the NDA (up to five minutes). */
async function waitForTemplate(): Promise<ListedDocument | null> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const nda = (await corsac("/api/v1/templates"))?.data.find((t) => t.title === "Mutual NDA");
    if (nda) return nda;
    if (attempt === 0) console.log("  waiting for Corsac's NDA template...");
    await wait(3000);
  }
  return null;
}

/** Corsac's documents once its seed has finished them: the Orrinfield draft is the last it makes (up to three minutes). */
async function corsacDocuments(): Promise<ListedDocument[]> {
  let listed: ListedDocument[] = [];
  for (let attempt = 0; attempt < 60; attempt += 1) {
    listed = (await corsac("/api/v1/documents?limit=100"))?.data ?? [];
    if (listed.some((d) => d.title === "Supply agreement: Orrinfield Motors (draft)")) break;
    if (attempt === 0) console.log("  waiting for Corsac's seed to finish its documents...");
    await wait(3000);
  }
  return listed;
}

/** The rules seed-demo.ts queued, evaluated by the worker (up to two minutes). */
async function waitForSeedRules(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const [row] = await db.execute<{ n: number }>(
      dsql`select count(*)::int as n from job_outbox where kind = 'automation.evaluate' and status in ('pending', 'running')`,
    );
    if (!row || row.n === 0) return;
    if (attempt === 0) console.log(`  waiting for the worker to evaluate ${row.n} rules from the seed...`);
    await wait(2000);
  }
  throw new Error("the worker never evaluated the seed's rules (check: docker logs foxden-demo-fennec-1)");
}

/** The deal whose title starts with the company's name, as seed-demo.ts titles them. */
async function dealFor(company: string) {
  const [deal] = await db
    .select({ id: deals.id, contactId: deals.contactId, companyId: deals.companyId, contactCompanyId: contacts.companyId })
    .from(deals)
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .where(like(deals.title, `${company}:%`))
    .limit(1);
  return deal ?? null;
}

/**
 * When Larkmoor had each account seed-demo.ts makes: its start (the enquiry Pampas has, or the introduction), and
 * the day its deal entered the stage it is in, was won (its roll-out agreed to start two weeks on) or was lost. Each
 * is before every call, conversation and paper the other seeds date about it.
 */
const ACCOUNTS: Array<{ company: string; start: Date; stage?: Date; won?: Date; lost?: Date }> = [
  { company: "Ostrel Freight", start: ago(120 * 24) },
  { company: "Brennow Textiles", start: ago(70 * 24), won: ago(42 * 24) },
  { company: "Norvik Retail", start: ago(63 * 24), won: ago(35 * 24) },
  { company: "Cadrell Consulting", start: ago(45 * 24), lost: ago(21 * 24) },
  { company: "Orrinfield Motors", start: ago(35 * 24), stage: ago(8 * 24) },
  { company: "Quillbrook Foods", start: ago(19 * 24), stage: ago(5 * 24) },
  { company: "Harnwick Events", start: ago(9 * 24), stage: ago(6 * 24) },
  { company: "Dunbeck Realty", start: ago(8 * 24) },
  { company: "Pennard Academy", start: ago(147) },
  { company: "Velmora Logistics", start: ago(146) },
  { company: "Saltmere Foods", start: ago(144) },
  { company: "Ravelin Freight", start: ago(120) },
  { company: "Tessaly Clinics", start: ago(98) },
  // Qualified into a deal an hour after Ruth Calder's call with Elena Voss (demo/seed/cape-demo.ts).
  { company: "Costalune Imports", start: ago(96), stage: at(1, 12.5) },
  { company: "SEO Links", start: ago(48) },
];

/** When Ruth Calder's 14-minute call with Elena Voss ended (demo/seed/cape-demo.ts): Costalune's lead walked its stages then. */
const COSTALUNE_CALL_END = new Date(at(1, 11.5).getTime() + 14 * 60_000);

/** Tables whose rows are not an account's history: the job and delivery logs, and payouts, which seed-demo.ts dates. */
const UNDATED = /outbox|^job_|^webhook_deliveries$|^partner_payouts$|^__drizzle/;

/**
 * Moves each account back to its start, once: while the Velmora deal is still less than a day old. Every dated column
 * of every row about the account (by its deal, person, company or lead) moves by the same amount, so the account keeps
 * its own order; then the dates that are events of their own are set.
 */
async function datePastWork(ownerId: string): Promise<void> {
  const [velmora] = await db.select({ createdAt: deals.createdAt }).from(deals).where(like(deals.title, "Velmora Logistics:%")).limit(1);
  if (!velmora || velmora.createdAt.getTime() < now - DAY) return;

  // An enquiry nobody answered in days is not Larkmoor's: a lead seed-demo.ts left in New has been tried by phone.
  const fresh = await db.select({ id: leads.id }).from(leads).where(and(eq(leads.sourceDetail, "demo-data"), eq(leads.status, "new")));
  await db.transaction(async (tx) => {
    for (const { id } of fresh) await advanceLeadStatus(tx, { leadId: id, to: "outreach_attempted", actorUserId: ownerId });
  });

  const columns = await sql<Array<{ table: string; column: string; type: string }>>`
    select c.table_name as table, c.column_name as column, c.data_type as type
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
    where c.table_schema = 'public' and c.is_generated = 'NEVER' order by c.table_name, c.ordinal_position`;
  const tables = new Map<string, { dated: Array<{ column: string; date: boolean }>; keys: string[] }>();
  for (const { table, column, type } of columns) {
    if (UNDATED.test(table)) continue;
    const entry = tables.get(table) ?? { dated: [], keys: [] };
    if (type === "date" || type.startsWith("timestamp")) entry.dated.push({ column, date: type === "date" });
    if (["deal_id", "contact_id", "company_id", "lead_id"].includes(column)) entry.keys.push(column);
    if (column === "id" && ["deals", "contacts", "companies", "leads"].includes(table)) entry.keys.push(`${table}.id`);
    tables.set(table, entry);
  }

  await sql.begin(async (tx) => {
    for (const account of ACCOUNTS) {
      const companyIds = (await tx<Array<{ id: string }>>`select id from companies where name = ${account.company}`).map((r) => r.id);
      if (companyIds.length === 0) continue;
      const contactIds = (await tx<Array<{ id: string }>>`select id from contacts where company_id = any(${companyIds}::text[])`).map((r) => r.id);
      const dealIds = (await tx<Array<{ id: string }>>`
        select id from deals where company_id = any(${companyIds}::text[]) or contact_id = any(${contactIds}::text[])`).map((r) => r.id);
      const leadIds = (await tx<Array<{ id: string }>>`
        select id from leads where company_id = any(${companyIds}::text[]) or contact_id = any(${contactIds}::text[])`).map((r) => r.id);
      const [first] = await tx<Array<{ at: Date | null }>>`
        select least(min(created_at), (select min(created_at) from companies where id = any(${companyIds}::text[]))) as at
        from contacts where id = any(${contactIds}::text[])`;
      if (!first?.at) continue;
      const shift = `${Math.round((new Date(first.at).getTime() - account.start.getTime()) / 1000)} seconds`;
      const ids: Record<string, string[]> = {
        deal_id: dealIds, contact_id: contactIds, company_id: companyIds, lead_id: leadIds,
        "deals.id": dealIds, "contacts.id": contactIds, "companies.id": companyIds, "leads.id": leadIds,
      };
      for (const [table, { dated, keys }] of tables) {
        if (dated.length === 0 || keys.length === 0) continue;
        const set = dated.map(({ column, date }) => (date ? `"${column}" = ("${column}" - $1::interval)::date` : `"${column}" = "${column}" - $1::interval`));
        const where = keys.map((key, i) => `"${key.endsWith(".id") ? "id" : key}" = any($${i + 2}::text[])`);
        await tx.unsafe(`update "${table}" set ${set.join(", ")} where ${where.join(" or ")}`, [shift, ...keys.map((key) => ids[key]!)]);
      }

      // The events of their own: the stage entered, the deal won or lost, the lead qualified.
      // postgres.js binds by the server's inferred type; an ISO string binds to timestamptz, date and text alike.
      const iso = (d: Date) => d.toISOString();
      const moved = account.won ?? account.lost ?? account.stage;
      // The audit log of every record about the account moves with it; the stage move, the win or the loss is its own day.
      const entities = [...dealIds, ...contactIds, ...companyIds, ...leadIds];
      await tx`update audit_events set created_at = created_at - ${shift}::interval where entity_id = any(${entities}::text[])`;
      if (moved) {
        await tx`update activities set occurred_at = ${iso(moved)}, created_at = ${iso(moved)}
          where deal_id = any(${dealIds}::text[]) and kind = 'stage_changed' and subject_type = 'deal'`;
        await tx`update audit_events set created_at = ${iso(moved)} where entity_id = any(${dealIds}::text[]) and action = 'deal.stage_changed'`;
        await tx`update deals set stage_entered_at = ${iso(moved)}, updated_at = greatest(updated_at, ${iso(moved)}) where id = any(${dealIds}::text[])`;
      }
      if (account.won) {
        await tx`update deals set won_at = ${iso(account.won)}, agreed_start_at = ${iso(new Date(account.won.getTime() + 14 * DAY))}
          where id = any(${dealIds}::text[]) and won_at is not null`;
      }
      if (account.lost) await tx`update deals set lost_at = ${iso(account.lost)} where id = any(${dealIds}::text[]) and lost_at is not null`;
      if (account.company === "Costalune Imports" && account.stage) {
        // The deal and its own events are an hour after Ruth's call; the person and the enquiry keep the start they
        // moved to above (the Pampas enquiry); the lead walked its stages as the call ended.
        const stage = account.stage;
        await tx`update deals set created_at = ${iso(stage)}, updated_at = ${iso(stage)} where id = any(${dealIds}::text[])`;
        await tx`update activities set occurred_at = ${iso(stage)}, created_at = ${iso(stage)}
          where deal_id = any(${dealIds}::text[]) and (subject_type = 'deal' or title like 'Lead converted%')`;
        const steps = await tx<Array<{ id: string }>>`
          select id from activities where contact_id = any(${contactIds}::text[]) and kind = 'system' and subject_type = 'contact'
            and title like 'Lead stage:%' order by occurred_at, created_at, id`;
        for (const [i, { id }] of steps.entries()) {
          const when = iso(new Date(COSTALUNE_CALL_END.getTime() + (i + 1) * 2 * 60_000));
          await tx`update activities set occurred_at = ${when}, created_at = ${when} where id = ${id}`;
        }
        await tx`update leads set qualified_at = ${iso(stage)}, discovery_completed_at = ${iso(new Date(stage.getTime() - 10 * 60_000))}
          where id = any(${leadIds}::text[]) and qualified_at is not null`;
        await tx`update audit_events set created_at = ${iso(COSTALUNE_CALL_END)} where entity_id = any(${leadIds}::text[]) and action = 'lead.stage_changed'`;
        await tx`update audit_events set created_at = ${iso(stage)}
          where (entity_id = any(${leadIds}::text[]) and action = 'lead.converted') or (entity_id = any(${dealIds}::text[]) and action like 'deal.%')`;
      }
    }
    // An answered enquiry's first response was done two hours in. A won deal's kickoff was raised for its owner when
    // it was won, due three days on, and done the day after.
    await tx`update tasks set completed_at = created_at + interval '2 hours' where sla_kind = 'first_response' and completed_at is null`;
    await tx`update tasks t set created_at = d.won_at, due_at = d.won_at + interval '3 days', owner_id = coalesce(t.owner_id, d.owner_id),
        completed_at = coalesce(t.completed_at, d.won_at + interval '1 day')
      from deals d where t.deal_id = d.id and t.sla_kind = 'kickoff' and d.won_at is not null`;
    // Payouts dated before seed-demo.ts dated them from the demo's clock.
    await tx`update partner_payouts set paid_on = (now() - interval '20 days')::date where reference = 'demo-payout-1' and paid_on < now() - interval '60 days'`;
    await tx`update partner_payouts set paid_on = (now() - interval '13 days')::date where reference = 'demo-clawback-1' and paid_on < now() - interval '60 days'`;
  });

  // A kickoff's title names the day the deal was won and its agreed start, which have just moved.
  const kickoffs = await db
    .select({ taskId: tasks.id, deal: deals })
    .from(tasks)
    .innerJoin(deals, eq(deals.id, tasks.dealId))
    .where(eq(tasks.slaKind, "kickoff"));
  for (const { taskId, deal } of kickoffs) {
    await db.update(tasks).set({ title: kickoffTitle(deal, await closingPaperName(db, deal.id)) }).where(eq(tasks.id, taskId));
  }
  console.log(`  + Larkmoor's accounts dated from their first enquiry (${fresh.length} waiting leads tried by phone)`);
}

/** The Arctic meetings filed on their deals here, one with each account Arctic's seed has a call with. */
const ARCTIC_CALLS = ["m_d3e000000001", "m_d3e000000002", "m_d3e000000003", "m_d3e000000004", "m_d3e000000005"];

interface ArcticMeeting {
  id: string;
  orgId: string;
  title: string;
  platform?: string | null;
  meetingUrl?: string | null;
  durationSec?: number;
  organizerEmail?: string | null;
  invitedAttendees?: Array<{ email: string; displayName?: string | null; isOrgMember?: boolean }>;
  summary?: { tldr?: string; decisions?: string[]; actionItems?: Array<{ text: string; owner: string | null; done?: boolean }>; topics?: string[] } | null;
}

/**
 * Files Arctic's meetings, and answers the action items Arctic already has as done (the contract carries no such
 * flag, so Fennec raises every item as a task; `dateFiledWork` closes these).
 */
async function fileArcticCalls(): Promise<string[]> {
  const done: string[] = [];
  const url = process.env.DEMO_ARCTIC_DATABASE_URL;
  if (!url) return done;
  const arctic = postgres(url, { max: 1, onnotice: () => {} });
  try {
    let rows: Array<{ data: ArcticMeeting; startedAt: Date }> = [];
    for (let attempt = 0; attempt < 60 && rows.length < ARCTIC_CALLS.length; attempt += 1) {
      rows = await arctic<Array<{ data: ArcticMeeting; startedAt: Date }>>`
        select data, started_at as "startedAt" from meetings where id = any(${ARCTIC_CALLS}) order by started_at`.catch(() => []);
      if (rows.length < ARCTIC_CALLS.length) {
        if (attempt === 0) console.log("  waiting for Arctic's calls...");
        await wait(3000);
      }
    }
    if (rows.length === 0) {
      console.warn("  Arctic's calls never appeared; the deals show no meeting");
      return done;
    }
    const origin = process.env.DEMO_ARCTIC_ORIGIN;
    for (const row of rows) {
      const m = row.data;
      for (const item of m.summary?.actionItems ?? []) if (item.done) done.push(item.text.slice(0, 300));
      const payload = buildMeetingEnhanced({
        orgId: m.orgId,
        meetingId: m.id,
        title: m.title,
        platform: m.platform ?? null,
        meetingUrl: m.meetingUrl ?? null,
        sourceUrl: origin ? `${origin}/?meeting=${encodeURIComponent(m.id)}` : null,
        // The column, which demo/reanchor.sql keeps on this week, not the copy inside the meeting's data.
        startedAt: new Date(row.startedAt).toISOString(),
        durationSec: m.durationSec ?? 0,
        organizerEmail: m.organizerEmail ?? null,
        attendees: (m.invitedAttendees ?? []).map((a) => ({ email: a.email, name: a.displayName ?? null, external: !a.isOrgMember })),
        transcript: null,
        segments: null,
        summary: m.summary
          ? {
              tldr: m.summary.tldr ?? "",
              decisions: m.summary.decisions ?? [],
              actionItems: (m.summary.actionItems ?? []).map(({ text, owner }) => ({ text, owner })),
              topics: m.summary.topics ?? [],
            }
          : null,
        visibility: "org",
        emittedAt: new Date().toISOString(),
      });
      const filed = await recordWebhookDelivery(db, "recall", arcticMeetingIdempotencyKey(payload)!, payload);
      if (filed) console.log(`  + ${m.title}: Arctic's call, filed on its deal`);
    }
  } finally {
    await arctic.end({ timeout: 5 });
  }
  return done;
}

/** Cape's database: its own variable, or the Arctic one's server with Cape's database name. */
function capeDatabaseUrl(): string | null {
  if (process.env.DEMO_CAPE_DATABASE_URL) return process.env.DEMO_CAPE_DATABASE_URL;
  const arctic = process.env.DEMO_ARCTIC_DATABASE_URL;
  if (!arctic) return null;
  const url = new URL(arctic);
  url.pathname = "/cape";
  return url.toString();
}

/** Cape's wrap-up outcomes as the contract's disposition. */
const DISPOSITIONS: Record<string, { label: string; category: "connected" | "positive" | "callback" | "wrong_number" }> = {
  resolved: { label: "Resolved", category: "connected" },
  interested: { label: "Interested", category: "positive" },
  follow_up: { label: "Follow up", category: "callback" },
  call_back_later: { label: "Call back later", category: "callback" },
  wrong_number: { label: "Wrong number", category: "wrong_number" },
};

/** How Cape's interaction ended, in the contract's words. */
const RESULTS: Record<string, "answered" | "missed" | "no-answer" | "busy"> = {
  handled: "answered",
  "timed-out": "missed",
  abandoned: "missed",
  "closed-hours": "missed",
  "no-answer": "no-answer",
  busy: "busy",
};

interface CapeCall {
  id: string;
  direction: "inbound" | "outbound";
  outcome: string;
  startedAt: Date;
  endedAt: Date;
  answeredAt: Date | null;
  externalNumber: string | null;
  line: string | null;
  agentEmail: string | null;
  note: string | null;
  wrapUp: string | null;
}

async function fileCapeCalls(): Promise<void> {
  const url = capeDatabaseUrl();
  const email = process.env.SEED_OWNER_EMAIL?.trim().toLowerCase() ?? process.env.DEMO_EMAIL?.trim().toLowerCase();
  if (!url || !email) return;
  const orgId = `org_${email.split("@")[1]!.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
  const cape = postgres(url, { max: 1, onnotice: () => {} });
  try {
    let rows: CapeCall[] = [];
    for (let attempt = 0; attempt < 100 && rows.length === 0; attempt += 1) {
      rows = await cape<CapeCall[]>`
        select i.id, i.direction, i.outcome, i.started_at as "startedAt", i.closed_at as "endedAt",
          (select l.answered_at from legs l where l.interaction_id = i.id and l.role = 'customer' limit 1) as "answeredAt",
          cn.e164 as "externalNumber", n.e164 as line, u.email as "agentEmail",
          (select w.note from wrapup_notes w where w.interaction_id = i.id limit 1) as note,
          (select e.payload->>'outcome' from call_events e where e.interaction_id = i.id and e.type = 'wrapup.recorded' limit 1) as "wrapUp"
        from interactions i
        left join caller_numbers cn on cn.interaction_id = i.id
        left join numbers n on n.id = i.number_id
        left join users u on u.id = i.owner_user_id
        where i.id like 'int_d3m0larkmoor%' order by i.started_at`.catch(() => []);
      if (rows.length === 0) {
        if (attempt === 0) console.log("  waiting for Cape's calls...");
        await wait(3000);
      }
    }
    let filed = 0;
    for (const call of rows) {
      const start = new Date(call.startedAt).getTime();
      const end = new Date(call.endedAt).getTime();
      const answered = call.answeredAt ? new Date(call.answeredAt).getTime() : null;
      const secs = (ms: number) => Math.min(24 * 3600, Math.max(0, Math.round(ms / 1000)));
      const [person] = call.externalNumber
        ? await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.normalizedPhone, call.externalNumber)).limit(2)
        : [];
      const disposition = call.wrapUp ? DISPOSITIONS[call.wrapUp] : undefined;
      const payload = callCompletedSchema.parse({
        v: CONTRACT_VERSION,
        source: "cape",
        orgId,
        emittedAt: new Date(end).toISOString(),
        type: "call.completed",
        id: call.id,
        direction: call.direction,
        externalNumber: call.externalNumber,
        line: call.line,
        agentEmail: call.agentEmail,
        fennecContactId: person?.id ?? null,
        startedAt: new Date(start).toISOString(),
        answeredAt: answered ? new Date(answered).toISOString() : null,
        endedAt: new Date(end).toISOString(),
        ringSec: secs((answered ?? end) - start),
        talkSec: answered ? secs(end - answered) : 0,
        holdSec: 0,
        result: RESULTS[call.outcome] ?? "failed",
        disposition: disposition && call.wrapUp ? { code: call.wrapUp, ...disposition } : null,
        note: call.note,
        campaign: null,
        recording: null,
      });
      if (await recordWebhookDelivery(db, "cape", capeIdempotencyKey(payload)!, payload)) filed += 1;
    }
    if (filed > 0) console.log(`  + ${filed} of Cape's calls, filed on the timelines of the people they were with`);
  } finally {
    await cape.end({ timeout: 5 });
  }
}

/** Tamsin's colleagues as Admin names them (demo/seed/admin-demo.mjs): Ruth makes calls in Cape, Jonah writes in Library. */
const COLLEAGUES = [
  { email: "ruth@example.com", name: "Ruth Calder" },
  { email: "jonah@example.com", name: "Jonah Pell" },
];

/**
 * Ruth and Jonah as Fennec members, as a first sign-in through Admin would make them, so a call Ruth made in Cape is
 * hers here too (`call.completed` names its agent by email) and Admin links them to Fennec.
 */
async function ensureColleagues(): Promise<void> {
  for (const { email, name } of COLLEAGUES) {
    const id = `usr_${createHash("sha256").update(`demo-user:${email}`).digest("hex").slice(0, 16)}`;
    const made = await db.insert(users).values({ id, email, name, role: "member" }).onConflictDoNothing({ target: users.email }).returning({ id: users.id });
    if (made[0]) console.log(`  + ${name}, a member`);
  }
}

/**
 * Larkmoor's business clock, chosen when it set Fennec up (before its first account): UTC, every demo seed's story
 * clock, and the US dialling region its +1 numbers are in. A box that sets either variable keeps its own.
 */
async function setBusinessClock(ownerId: string): Promise<void> {
  const setUp = ago(121 * 24).toISOString();
  for (const [key, value] of [["business_timezone", "UTC"], ["phone_region", "US"]] as const) {
    const [stored] = await db.execute<{ key: string }>(dsql`select key from app_settings where key = ${key}`);
    if (stored) continue;
    try {
      await db.transaction((tx) => setSetting(tx, key, value, ownerId));
    } catch (err) {
      if (err instanceof SettingsError) continue;
      throw err;
    }
    await db.execute(dsql`update app_settings set updated_at = ${setUp} where key = ${key}`);
    await db.execute(dsql`update audit_events set created_at = ${setUp} where entity_type = 'app_settings' and entity_id = ${key}`);
    console.log(`  + business clock: ${key} ${value}`);
  }
}

/** The worker done with what the filings queued: the deliveries, and the rules and pushes they raised (up to two minutes). */
async function waitForWorker(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const [row] = await db.execute<{ n: number }>(
      dsql`select count(*)::int as n from job_outbox where status in ('pending', 'running') and run_at <= now()`,
    );
    if (!row || row.n === 0) return;
    if (attempt === 0) console.log(`  waiting for the worker to file ${row.n} jobs...`);
    await wait(2000);
  }
  console.warn("  the worker is still busy; what it files later keeps today's date");
}

/**
 * What the filings made, dated by what they are about: the worker files a call or a meeting today, so its tasks and
 * notices would be raised after they fell due. Only ever moves a date back, so a second run, or anything a person
 * does later, is left alone. `done` is the action items Arctic already has as done.
 */
async function dateFiledWork(done: string[]): Promise<void> {
  await waitForWorker();
  await sql.begin(async (tx) => {
    // A call-back is raised when the call ends.
    await tx`update tasks t set created_at = c.ended_at from calls c where t.call_id = c.id and t.created_at > c.ended_at`;
    // A task a call's wrap-up raised without naming the call: from the person's last call before it fell due.
    await tx`
      update tasks t set created_at = c.at
      from (select contact_id, ended_at as at from calls) c
      where t.created_at > t.due_at and t.contact_id = c.contact_id and t.call_id is null
        and coalesce(t.body, '') not like 'Action item from meeting%'
        and c.at = (select max(c2.ended_at) from calls c2 where c2.contact_id = t.contact_id and c2.ended_at <= t.due_at)`;
    // A meeting's action items when the meeting ends; those Arctic has as done were done the day after, or by their due.
    await tx`
      update tasks t set created_at = a.occurred_at + make_interval(mins => coalesce(a.duration_minutes, 0))
      from activities a
      where t.body like 'Action item from meeting "%' and a.kind = 'meeting' and a.deal_id = t.deal_id
        and right(a.title, length(substring(t.body from 'Action item from meeting "([^\n]*)"'))) = substring(t.body from 'Action item from meeting "([^\n]*)"')
        and t.created_at > a.occurred_at + make_interval(mins => coalesce(a.duration_minutes, 0))`;
    if (done.length > 0) {
      await tx`update tasks set completed_at = least(due_at, created_at + interval '1 day')
        where body like 'Action item from meeting "%' and title = any(${done}::text[]) and completed_at is null and dismissed_at is null`;
    }
    // A notice when what it is about happened: a lead when it came in, a missed call when the caller last rang, a
    // deal when it entered its stage, a person when they were added.
    await tx`
      update notifications n set created_at = x.at
      from (
        select n2.id, case
          when n2.href ~ '^/leads/' then (select l.created_at from leads l where l.id = substring(n2.href from '^/leads/([^/?#]+)'))
          when n2.href ~ '^/tasks/' then (
            select coalesce(max(c2.ended_at), t.created_at) from tasks t
            left join calls c on c.id = t.call_id
            left join calls c2 on c2.external_number = c.external_number and c2.direction = 'inbound' and not c2.connected
            where t.id = substring(n2.href from '^/tasks/([^/?#]+)') group by t.created_at)
          when n2.href ~ '^/deals/' then (select d.stage_entered_at from deals d where d.id = substring(n2.href from '^/deals/([^/?#]+)'))
          when n2.href ~ '^/contacts/' then (select ct.created_at from contacts ct where ct.id = substring(n2.href from '^/contacts/([^/?#]+)'))
        end as at
        from notifications n2
      ) x
      where n.id = x.id and x.at is not null and x.at < n.created_at`;
  });
  console.log("  + the filed calls' and meetings' tasks and notices dated from them");
}

/**
 * The suite events Fennec queued for Admin, on the story's clock: a lead's creation when it came in, a deal's move
 * into the stage it is in when it entered it, an earlier move when the deal was made. Only moves a date back. The
 * worker may already have posted them, so Admin's seed reads the dates back from here (demo/seed/admin-demo.mjs).
 */
async function dateSuiteEvents(): Promise<void> {
  const stamp = (column: string) => dsql.raw(`to_jsonb(to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`);
  await db.execute(dsql`
    update suite_event_outbox o set event = jsonb_set(o.event, '{occurredAt}', ${stamp("l.created_at")})
    from leads l
    where o.event->>'type' = 'fennec.lead.created' and l.id = o.event->'subject'->>'leadId'
      and (o.event->>'occurredAt')::timestamptz > l.created_at`);
  await db.execute(dsql`
    update suite_event_outbox o
    set event = jsonb_set(o.event, '{occurredAt}', case when o.event->'data'->>'toStageId' = d.stage_id then ${stamp("d.stage_entered_at")} else ${stamp("d.created_at")} end)
    from deals d
    where o.event->>'type' = 'fennec.deal.stage_changed' and d.id = o.event->'subject'->>'dealId'
      and (o.event->>'occurredAt')::timestamptz > case when o.event->'data'->>'toStageId' = d.stage_id then d.stage_entered_at else d.created_at end`);
}

// ---------------------------------------------------------------------------------------------------------------------
// The rest of Larkmoor (deepenLarkmoor). seed-demo.ts makes a handful of accounts; a team's CRM is never that thin, so
// this adds the years of ordinary work around them: forty customers and prospects with their people, a pipeline with
// deals at every stage and six months of wins and losses, every kind of enquiry in every lead status, the timeline of
// calls, mail and meetings behind each, quotes from the catalogue, targets, saved views, dashboards and the rest of what
// a visitor can open, spread across Tamsin, Ruth and Jonah. Every date is counted back from the day the demo starts.
//
// Written as history, directly: nothing here queues a job or reacts (no rule, no prediction, no Pulse handoff), so
// it never waits on the worker and lands with the dates it was given. One transaction, guarded by its first company:
// a second run changes nothing, and a run that failed leaves nothing behind.
// ---------------------------------------------------------------------------------------------------------------------

/** A seeded generator, so the story is the same every night. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MARKER_COMPANY = "cmp_lk_deep_kestrel";
const lkId = (prefix: string, key: string) => `${prefix}_lk_${createHash("sha256").update(key).digest("hex").slice(0, 14)}`;
const slugOf = (text: string) => text.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const dateOnly = (d: Date) => d.toISOString().slice(0, 10);

async function put<T extends PgTable>(tx: Tx, table: T, rows: Array<T["$inferInsert"]>): Promise<void> {
  for (let i = 0; i < rows.length; i += 300) await tx.insert(table).values(rows.slice(i, i + 300)).onConflictDoNothing();
}

// Who the customers are. Region is where they are based, size a band of the instance's company_sizes.
const CUSTOMERS: Array<[key: string, name: string, vertical: string, size: string, where: string, people: number]> = [
  ["kestrel", "Kestrel Dairy", "Food & Beverage", "201_500", "UK", 3],
  ["aldermoor", "Aldermoor Hospital Trust", "Healthcare", "1001_plus", "UK", 3],
  ["pellwick", "Pellwick Garden Centres", "Retail", "501_1000", "UK", 2],
  ["fenmoor", "Fenmoor Distribution", "Logistics", "201_500", "UK", 3],
  ["thornbury", "Thornbury Law LLP", "Professional Services", "51_200", "UK", 2],
  ["westcombe", "Westcombe College", "Education", "201_500", "UK", 2],
  ["garrowby", "Garrowby Hotels", "Hospitality", "501_1000", "UK", 3],
  ["ironvale", "Ironvale Engineering", "Manufacturing", "201_500", "USA", 2],
  ["marlowe", "Marlowe & Finch Accountants", "Professional Services", "11_50", "USA", 2],
  ["oakhaven", "Oakhaven County Council", "Public Sector", "1001_plus", "USA", 3],
  ["sundial", "Sundial Bakeries", "Food & Beverage", "51_200", "USA", 2],
  ["corvane", "Corvane Pharmacy Group", "Healthcare", "201_500", "USA", 3],
  ["lowrie", "Lowrie Auto Parts", "Automotive", "51_200", "USA", 2],
  ["highmere", "Highmere Gyms", "Hospitality", "51_200", "Canada", 2],
  ["dovecote", "Dovecote Books", "Retail", "11_50", "UK", 1],
  ["wexham", "Wexham Builders Merchants", "Construction", "201_500", "UK", 2],
  ["tarnvale", "Tarn & Vale Outdoor", "Retail", "51_200", "Canada", 2],
  ["redfern", "Redfern Print Works", "Manufacturing", "11_50", "USA", 1],
  ["caldervale", "Calder Vale Primary Federation", "Education", "51_200", "UK", 2],
  ["hartsmoor", "Hartsmoor Veterinary Group", "Healthcare", "51_200", "USA", 2],
  ["bellwether", "Bellwether Coworking", "Real Estate", "51_200", "USA", 2],
  ["northgate", "Northgate Cinemas", "Hospitality", "201_500", "USA", 3],
  ["pinecrest", "Pinecrest Senior Living", "Healthcare", "201_500", "USA", 2],
  ["silverleaf", "Silverleaf Cafes", "Hospitality", "51_200", "Canada", 2],
  ["brightwater", "Brightwater Brewing", "Food & Beverage", "11_50", "UK", 1],
  ["ashdown", "Ashdown Logistics Park", "Logistics", "51_200", "UK", 2],
  ["quarrylane", "Quarry Lane Studios", "Professional Services", "1_10", "USA", 1],
  ["lyndhurst", "Lyndhurst Motor Group", "Automotive", "501_1000", "USA", 3],
  ["merrow", "Merrow Electronics", "Manufacturing", "201_500", "USA", 2],
  ["stonebridge", "Stonebridge Housing Association", "Public Sector", "501_1000", "UK", 3],
  ["harrowgate", "Harrowgate Rugby Club", "Hospitality", "11_50", "UK", 1],
  ["elmsworth", "Elmsworth Pharma Labs", "Healthcare", "501_1000", "USA", 2],
  ["penhallow", "Penhallow Marine", "Manufacturing", "51_200", "Canada", 2],
  ["cobalt", "Cobalt Fitness Studios", "Hospitality", "1_10", "USA", 1],
  ["greywater", "Greywater Energy", "Construction", "201_500", "Canada", 2],
  ["fairlight", "Fairlight Property Group", "Real Estate", "51_200", "USA", 2],
  ["rookery", "Rookery Preschools", "Education", "11_50", "USA", 1],
  ["tidewell", "Tidewell Seafood", "Food & Beverage", "51_200", "Canada", 2],
  ["amberley", "Amberley Furniture Outlet", "Retail", "11_50", "USA", 1],
  ["vantage", "Vantage Call Centres", "Professional Services", "501_1000", "USA", 2],
  // Enquirers who have not become opportunities yet.
  ["ploverfield", "Ploverfield Nurseries", "Retail", "11_50", "UK", 1],
  ["hawkridge", "Hawkridge Storage", "Logistics", "51_200", "UK", 1],
  ["marshlowther", "Marsh & Lowther Solicitors", "Professional Services", "11_50", "UK", 1],
  ["oldcastle", "Oldcastle Pub Company", "Hospitality", "201_500", "UK", 1],
  ["brindle", "Brindle Bakery", "Food & Beverage", "1_10", "USA", 1],
  ["saffronrow", "Saffron Row Restaurants", "Hospitality", "51_200", "USA", 1],
  ["lanternhill", "Lanternhill School", "Education", "51_200", "Canada", 1],
  ["mossgate", "Mossgate Medical Centre", "Healthcare", "11_50", "USA", 1],
  ["drayton", "Drayton Tools", "Manufacturing", "11_50", "USA", 1],
  ["yarrowby", "Yarrowby Farm Shop", "Retail", "1_10", "UK", 1],
  ["kingsfield", "Kingsfield Dental", "Healthcare", "11_50", "Canada", 1],
  ["tallis", "Tallis Music Academy", "Education", "11_50", "USA", 1],
  ["fernhollow", "Fernhollow Care Homes", "Healthcare", "201_500", "UK", 1],
  ["gantry", "Gantry Brewery", "Food & Beverage", "11_50", "UK", 1],
  ["ellesmere", "Ellesmere Outfitters", "Retail", "51_200", "USA", 1],
  ["wickerby", "Wickerby Hardware", "Retail", "11_50", "USA", 1],
  ["penrose", "Penrose Podiatry", "Healthcare", "1_10", "Canada", 1],
  ["sable", "Sable Auto Detailing", "Automotive", "1_10", "USA", 1],
  ["harbourside", "Harbourside Deli", "Food & Beverage", "1_10", "Canada", 1],
  ["quillon", "Quillon Print & Copy", "Retail", "11_50", "USA", 1],
];

const FIRST = ["Amara", "Callum", "Dev", "Elise", "Farid", "Greta", "Hugo", "Imani", "Joaquin", "Katya", "Leon", "Mei", "Noor", "Oskar", "Petra", "Quentin", "Rosa", "Soren", "Tilda", "Umar", "Vera", "Wes", "Xenia", "Yusuf", "Zara", "Anselm", "Bianca", "Cormac", "Delia", "Emeka", "Fiona", "Gideon", "Hattie", "Isaac", "Jorun", "Kofi", "Lena", "Mateus", "Nadia", "Orla", "Pavel", "Rhea", "Silas", "Thea", "Ulrich", "Valeria", "Wren", "Yara", "Zane", "Ines", "Jasper", "Kira", "Lorcan", "Marta", "Nico", "Opal", "Piers", "Reza", "Sabine", "Tobias"];
const LAST = ["Abara", "Brockway", "Castellan", "Dunmore", "Eastwick", "Farrow", "Garnett", "Holloway", "Ibsen", "Jarrow", "Kessler", "Lindqvist", "Moreno", "Navarro", "Okafor", "Pemberton", "Quayle", "Rasmussen", "Sandoval", "Thackeray", "Underhill", "Vasquez", "Whitlock", "Yardley", "Zielinski", "Ashcroft", "Beaumont", "Calloway", "Draper", "Ellison", "Fairweather", "Goodwin", "Hargreave", "Iverson", "Jessop", "Kowalski", "Lockhart", "Mercado", "Nakamura", "Osei", "Prescott", "Rourke", "Stannard", "Tennant", "Urquhart", "Valdez", "Wetherby", "Yoon", "Zubiri", "Alder", "Bright", "Cranmer", "Deveraux", "Elwood", "Fenwick", "Gallagher", "Haldane", "Ingram", "Jovanovic", "Kerrigan"];
const TITLES: string[][] = [
  ["Operations Director", "Head of Facilities", "Managing Director", "Estates Manager", "Site Director", "Head of Procurement"],
  ["Procurement Manager", "Facilities Coordinator", "Purchasing Lead", "Office Manager", "Buyer", "Supply Chain Manager"],
  ["Finance Controller", "Project Manager", "IT Manager", "Health and Safety Lead", "Warehouse Supervisor"],
];
const BUYING_ROLES = ["decision_maker", "procurement", "influencer"];
const LEAD_SOURCES = ["website", "referral", "linkedin", "event", "outbound", "other"] as const;
const SOURCE_KIND: Record<string, "website" | "outbound" | "referral" | "import" | "manual"> = {
  website: "website", referral: "referral", linkedin: "outbound", event: "manual", outbound: "outbound", other: "manual",
};

type DealKind = "q" | "p" | "n" | "w" | "l";
// company, project, kind, value (whole dollars), owner (0 Tamsin, 1 Ruth, 2 Jonah, -1 nobody), days: age when open, days
// since it closed when won or lost; stageAgo: days in the current stage; why: the lost reason.
const DEALS: Array<{ co: string; project: string; k: DealKind; v: number; o: number; a: number; s?: number; why?: string; partner?: number }> = [
  { co: "kestrel", project: "chiller room shelving", k: "q", v: 22000, o: 1, a: 6, s: 6 },
  { co: "pellwick", project: "garden centre racking, three sites", k: "q", v: 38000, o: 0, a: 9, s: 9 },
  { co: "westcombe", project: "library shelving refresh", k: "q", v: 16500, o: 2, a: 4, s: 4 },
  { co: "marlowe", project: "office seating and storage", k: "q", v: 7800, o: 1, a: 3, s: 3 },
  { co: "highmere", project: "locker rooms and bench seating", k: "q", v: 19000, o: 2, a: 12, s: 12 },
  { co: "redfern", project: "paper store racking", k: "q", v: 11400, o: 0, a: 15, s: 15 },
  { co: "pinecrest", project: "dining room seating, two homes", k: "q", v: 27500, o: 1, a: 7, s: 7 },
  { co: "silverleaf", project: "counter and seating refit", k: "q", v: 9200, o: -1, a: 2, s: 2 },
  { co: "tarnvale", project: "stockroom shelving", k: "q", v: 14800, o: -1, a: 5, s: 5 },
  { co: "ashdown", project: "dock office fit-out", k: "q", v: 21000, o: 2, a: 8, s: 8 },
  { co: "rookery", project: "classroom storage and seating", k: "q", v: 6400, o: 1, a: 11, s: 11 },
  { co: "greywater", project: "site cabin racking", k: "q", v: 33000, o: 0, a: 26, s: 26 },
  { co: "vantage", project: "agent seating, 300 workstations", k: "q", v: 85000, o: 0, a: 10, s: 10 },
  { co: "lowrie", project: "parts counter racking", k: "q", v: 17600, o: 2, a: 18, s: 18 },
  { co: "aldermoor", project: "ward storage shelving", k: "p", v: 64000, o: 0, a: 41, s: 14 },
  { co: "fenmoor", project: "pallet racking, new bay", k: "p", v: 52000, o: 1, a: 33, s: 10 },
  { co: "garrowby", project: "lobby and bar seating", k: "p", v: 48000, o: 1, a: 37, s: 12 },
  { co: "sundial", project: "bakery rack systems", k: "p", v: 23500, o: 2, a: 25, s: 9 },
  { co: "northgate", project: "auditorium seating, screens 4 to 6", k: "p", v: 72000, o: 0, a: 52, s: 20 },
  { co: "corvane", project: "pharmacy shelving roll-out, 12 stores", k: "p", v: 58000, o: 2, a: 45, s: 6 },
  { co: "ironvale", project: "tool store racking", k: "p", v: 29500, o: 1, a: 30, s: 11 },
  { co: "oakhaven", project: "depot and archive shelving", k: "p", v: 91000, o: 0, a: 60, s: 27 },
  { co: "bellwether", project: "hot-desk seating and lockers", k: "p", v: 24500, o: 2, a: 21, s: 5 },
  { co: "quarrylane", project: "studio storage", k: "p", v: 5200, o: 1, a: 19, s: 8 },
  { co: "stonebridge", project: "estate office fit-out", k: "p", v: 43000, o: 2, a: 38, s: 15 },
  { co: "hartsmoor", project: "clinic waiting room seating", k: "p", v: 12800, o: 1, a: 17, s: 4 },
  { co: "thornbury", project: "partner floor fit-out", k: "n", v: 68000, o: 0, a: 58, s: 9 },
  { co: "lyndhurst", project: "showroom fit-out, two sites", k: "n", v: 96000, o: 0, a: 66, s: 6 },
  { co: "merrow", project: "component store racking", k: "n", v: 39500, o: 2, a: 47, s: 4 },
  { co: "elmsworth", project: "cold store shelving", k: "n", v: 78000, o: 1, a: 55, s: 8 },
  { co: "wexham", project: "yard cantilever racking", k: "n", v: 44000, o: 2, a: 40, s: 3 },
  { co: "penhallow", project: "boatshed racking", k: "n", v: 31000, o: 1, a: 35, s: 5 },
  { co: "amberley", project: "showroom shelving", k: "n", v: 8800, o: 1, a: 23, s: 2 },
  { co: "caldervale", project: "hall seating and stage storage", k: "n", v: 18500, o: 0, a: 29, s: 7 },
  { co: "kestrel", project: "warehouse racking", k: "w", v: 41000, o: 0, a: 3, partner: 0 },
  { co: "corvane", project: "pharmacy shelving, pilot four stores", k: "w", v: 26500, o: 2, a: 6 },
  { co: "lyndhurst", project: "service bay benches", k: "w", v: 34000, o: 1, a: 10 },
  { co: "tidewell", project: "cold chain shelving", k: "w", v: 18700, o: 1, a: 16 },
  { co: "garrowby", project: "restaurant seating", k: "w", v: 29800, o: 2, a: 22, partner: 1 },
  { co: "oakhaven", project: "records store shelving", k: "w", v: 55000, o: 0, a: 31 },
  { co: "marlowe", project: "office fit-out", k: "w", v: 12400, o: 1, a: 36 },
  { co: "westcombe", project: "science block storage", k: "w", v: 21900, o: 2, a: 40 },
  { co: "fenmoor", project: "mezzanine and racking", k: "w", v: 84000, o: 0, a: 47 },
  { co: "harrowgate", project: "clubhouse seating", k: "w", v: 9600, o: 2, a: 53 },
  { co: "pellwick", project: "plant room shelving", k: "w", v: 15300, o: 1, a: 61 },
  { co: "dovecote", project: "shop fit-out", k: "w", v: 7200, o: 1, a: 68 },
  { co: "northgate", project: "foyer seating", k: "w", v: 36500, o: 0, a: 79, partner: 0 },
  { co: "ironvale", project: "bench and storage wall", k: "w", v: 27400, o: 2, a: 88 },
  { co: "sundial", project: "van-bay shelving", k: "w", v: 14100, o: 1, a: 97 },
  { co: "brightwater", project: "taproom seating", k: "w", v: 11200, o: 0, a: 108 },
  { co: "hartsmoor", project: "practice fit-out", k: "w", v: 17800, o: 0, a: 112 },
  { co: "aldermoor", project: "pharmacy store racking", k: "w", v: 48500, o: 2, a: 121 },
  { co: "stonebridge", project: "tenant hub fit-out", k: "w", v: 39000, o: 1, a: 133, partner: 2 },
  { co: "thornbury", project: "records room shelving", k: "w", v: 8900, o: 0, a: 149 },
  { co: "greywater", project: "site office seating", k: "w", v: 22000, o: 1, a: 168 },
  { co: "highmere", project: "gym bench seating", k: "w", v: 13500, o: 2, a: 175 },
  { co: "quarrylane", project: "studio fit-out", k: "l", v: 13000, o: 1, a: 5, why: "price" },
  { co: "silverleaf", project: "cafe seating", k: "l", v: 9800, o: 2, a: 12, why: "competitor" },
  { co: "tarnvale", project: "store racking", k: "l", v: 21500, o: 0, a: 20, why: "no_budget" },
  { co: "bellwether", project: "lounge seating", k: "l", v: 31000, o: 2, a: 29, why: "timing" },
  { co: "wexham", project: "builders yard shelving", k: "l", v: 26000, o: 1, a: 41, why: "price" },
  { co: "rookery", project: "nursery fit-out", k: "l", v: 7600, o: 0, a: 52, why: "no_decision" },
  { co: "redfern", project: "workshop racking", k: "l", v: 12200, o: 1, a: 66, why: "went_silent" },
  { co: "lowrie", project: "workshop fit-out", k: "l", v: 38000, o: 2, a: 80, why: "competitor" },
  { co: "amberley", project: "outlet racking", k: "l", v: 6900, o: 0, a: 99, why: "timing" },
  { co: "hartsmoor", project: "kennel shelving", k: "l", v: 11500, o: 1, a: 118, why: "price" },
];

// Enquiries that are still leads, by status.
const LEAD_ONLY: Array<{ co: string; status: string; a: number; o: number; src: number; dq?: string }> = [
  { co: "ploverfield", status: "new", a: 0.3, o: -1, src: 0 },
  { co: "hawkridge", status: "new", a: 1, o: -1, src: 0 },
  { co: "marshlowther", status: "new", a: 1.5, o: 0, src: 2 },
  { co: "oldcastle", status: "new", a: 2.2, o: 1, src: 0 },
  { co: "brindle", status: "new", a: 3, o: 2, src: 0 },
  { co: "saffronrow", status: "new", a: 5, o: -1, src: 3 },
  { co: "lanternhill", status: "outreach_attempted", a: 3, o: 1, src: 0 },
  { co: "mossgate", status: "outreach_attempted", a: 4, o: 2, src: 1 },
  { co: "drayton", status: "outreach_attempted", a: 6, o: 0, src: 4 },
  { co: "yarrowby", status: "contacted", a: 7, o: 1, src: 0 },
  { co: "kingsfield", status: "contacted", a: 9, o: 2, src: 2 },
  { co: "tallis", status: "contacted", a: 12, o: 0, src: 0 },
  { co: "fernhollow", status: "discovery_booked", a: 10, o: 1, src: 1 },
  { co: "gantry", status: "discovery_booked", a: 14, o: 0, src: 3 },
  { co: "ellesmere", status: "discovery_completed", a: 18, o: 2, src: 0 },
  { co: "wickerby", status: "discovery_completed", a: 24, o: 1, src: 4 },
  { co: "penrose", status: "nurture", a: 40, o: 0, src: 0 },
  { co: "sable", status: "nurture", a: 55, o: 2, src: 5 },
  { co: "harbourside", status: "disqualified", a: 16, o: 1, src: 0, dq: "no_budget" },
  { co: "quillon", status: "disqualified", a: 33, o: 2, src: 4, dq: "not_a_fit" },
];

const ENQUIRIES: Record<string, string[]> = {
  Retail: ["We are fitting out a second shop and need shelving and a counter quoted.", "Our stockroom is a mess. Looking at boltless shelving, can someone call?", "Opening a pop-up in spring: display units and seating, small budget."],
  Logistics: ["New depot, 3,000 pallet positions. Need racking designed and priced.", "Looking at a mezzanine over our dispatch area. Can you survey?"],
  Hospitality: ["Refurbishing the dining room, 80 covers. Seating and storage please.", "We want stackable chairs for the function room and a storage cage."],
  Education: ["Two classrooms and a library to refit this summer. Desks, seating and shelving.", "We need storage and seating for the new sixth form block."],
  Healthcare: ["Waiting room refit for three sites, need a supply and install quote.", "Clinical store shelving: we need cleanable stainless units."],
  "Food & Beverage": ["Cold room shelving, stainless, for two units. Please quote.", "Dry store racking and a prep area bench."],
  Manufacturing: ["Workshop benches and tool storage for a new line.", "Component store racking, heavy duty, about 40 bays."],
  "Professional Services": ["Office refit: seating, storage and reception.", "Archive shelving for our records room, plus a new reception desk."],
  Automotive: ["Parts counter and racking for the new service centre.", "Workshop fit-out: benches, tool wall and racking."],
  "Public Sector": ["Tender for depot and archive shelving. Please send your framework pricing.", "Estate office fit-out under our framework agreement."],
  Construction: ["Cantilever racking for the timber yard and site cabin shelving.", "Site welfare units fit-out, seating and lockers."],
  "Real Estate": ["Fit-out for our new coworking floor: seating, lockers, storage.", "Showroom and sales suite fit-out."],
};

const NOTES = [
  "Site visit done: measured {n} bays, access is through the loading dock only. Needs installation out of hours.",
  "{who} confirmed the budget is approved; finance wants a revised quote with delivery split into two drops.",
  "Competitor quote is lower on price. Stressed lead time and the installation warranty.",
  "Decision committee meets next week. {who} will present our quote.",
  "{who} asked for references from similar jobs. Sent two case studies.",
  "Purchase order expected end of month, subject to the board signing off the refit.",
  "Spoke to {who}: they want to see a sample of the shelving finish before ordering.",
  "Floor plan received. Aisles are tight, so recommending narrower bays and a mobile option.",
  "Waiting on landlord consent for the mezzanine. Chase on Thursday.",
  "Verbal yes from {who}. Paperwork to follow.",
];
const CALL_NOTES = [
  "Walked through the quote line by line. Questions on delivery dates; will confirm with the depot.",
  "Left a voicemail. Will try again tomorrow morning.",
  "{who} is happy with the layout. Wants a second option with fewer bays.",
  "Agreed a site survey for next week.",
  "Discussed payment terms: they want 45 days. Checking with finance.",
  "Brief call: they are still comparing suppliers, decision in two weeks.",
];
const EMAIL_SUBJECTS = ["Quote for {project}", "Revised quote: {project}", "Site survey confirmation", "Following up on our call", "Delivery schedule for {project}", "Samples and finishes", "Thanks for your time today"];

const TASK_TITLES: Array<[title: string, kind: "call" | "email" | null]> = [
  ["Call {who} to confirm the site survey date", "call"],
  ["Send revised quote to {company}", "email"],
  ["Chase signed order form from {company}", "email"],
  ["Book installation slot for {company}", null],
  ["Follow up on {project} quote", "call"],
  ["Prepare layout drawing for {company}", null],
  ["Check stock for {company} order", null],
  ["Send case studies to {who}", "email"],
  ["Confirm delivery window with {who}", "call"],
  ["Review pricing with finance before replying to {company}", null],
];

// The catalogue: sku, name, unit, list price in dollars.
const PRODUCTS: Array<[sku: string, name: string, unit: string, price: number, group: string]> = [
  ["LS-BOLT-1800", "Boltless shelving bay, 1800 mm, 5 levels", "bay", 185, "shelving"],
  ["LS-BOLT-2400", "Boltless shelving bay, 2400 mm, heavy duty", "bay", 265, "shelving"],
  ["LS-STEEL-CR", "Cold-room stainless shelving bay", "bay", 420, "shelving"],
  ["LS-MOB-REC", "Mobile shelving carriage, records", "carriage", 2150, "shelving"],
  ["LS-ARCH", "Archive box shelving unit", "unit", 148, "shelving"],
  ["LR-PAL-STD", "Pallet racking bay, 2700 x 1100", "bay", 520, "racking"],
  ["LR-PAL-HD", "Pallet racking bay, heavy duty", "bay", 760, "racking"],
  ["LR-CANT", "Cantilever racking arm set", "set", 640, "racking"],
  ["LR-MEZ", "Mezzanine floor, per square metre", "m2", 95, "racking"],
  ["LR-GUARD", "Upright protector", "each", 38, "racking"],
  ["LR-DRIVE", "Drive-in racking bay", "bay", 980, "racking"],
  ["LC-STACK", "Stackable chair, polypropylene", "chair", 42, "seating"],
  ["LC-RECEP", "Reception sofa, 3 seat", "sofa", 960, "seating"],
  ["LC-BENCH", "Locker room bench, 1800 mm", "bench", 235, "seating"],
  ["LC-TIER", "Tiered auditorium seat, folding", "seat", 185, "seating"],
  ["LC-TASK", "Task chair, mesh back", "chair", 205, "seating"],
  ["LC-CAFE", "Cafe chair, upholstered", "chair", 118, "seating"],
  ["LF-BENCH", "Workshop bench, 2400 mm, steel top", "bench", 690, "fit_out"],
  ["LF-TOOLWALL", "Tool storage wall panel set", "set", 540, "fit_out"],
  ["LF-COUNTER", "Service counter, modular", "counter", 1850, "fit_out"],
  ["LF-LOCK", "Steel locker, 6 doors", "unit", 410, "fit_out"],
  ["LS-INSTALL-DAY", "Installation crew, per day", "day", 980, "service"],
  ["LS-SURVEY", "Site survey and drawings", "visit", 450, "service"],
  ["LS-DELIVERY", "Delivery, per pallet", "pallet", 65, "service"],
];
const PRICE_LISTS: Array<[name: string, department: string, factor: number, isDefault: boolean]> = [
  ["Standard (USD)", "Direct sales", 1, true],
  ["Trade and reseller (USD)", "Channel", 0.88, false],
  ["Public sector framework (USD)", "Public sector", 0.92, false],
];
const BUNDLES: Array<[name: string, description: string, items: Array<[sku: string, qty: number]>]> = [
  ["Dry store shelving, 10 bays", "Boltless bays with delivery and a day of installation", [["LS-BOLT-1800", 10], ["LS-DELIVERY", 2], ["LS-INSTALL-DAY", 1]]],
  ["Pallet racking starter, 8 bays", "Standard bays, protectors, survey and two days to fit", [["LR-PAL-STD", 8], ["LR-GUARD", 16], ["LS-SURVEY", 1], ["LS-INSTALL-DAY", 2]]],
  ["Reception seating set", "Two sofas and six cafe chairs", [["LC-RECEP", 2], ["LC-CAFE", 6]]],
  ["Workshop bench station", "Bench, tool wall and half a day to fit", [["LF-BENCH", 1], ["LF-TOOLWALL", 1], ["LS-INSTALL-DAY", 0.5]]],
  ["Cold room shelving kit, 6 bays", "Stainless bays, delivered and fitted", [["LS-STEEL-CR", 6], ["LS-DELIVERY", 1], ["LS-INSTALL-DAY", 1]]],
];
// What a quote for each kind of job is made of: sku and the share of the value.
const RECIPES: Record<string, Array<[string, number]>> = {
  shelving: [["LS-BOLT-1800", 0.45], ["LS-BOLT-2400", 0.25], ["LS-DELIVERY", 0.05], ["LS-INSTALL-DAY", 0.2]],
  racking: [["LR-PAL-STD", 0.4], ["LR-PAL-HD", 0.25], ["LR-GUARD", 0.05], ["LS-INSTALL-DAY", 0.2]],
  seating: [["LC-STACK", 0.3], ["LC-CAFE", 0.25], ["LC-RECEP", 0.25], ["LS-DELIVERY", 0.05]],
  fit_out: [["LF-BENCH", 0.3], ["LF-COUNTER", 0.25], ["LF-TOOLWALL", 0.15], ["LS-INSTALL-DAY", 0.2]],
  mixed: [["LS-BOLT-1800", 0.3], ["LC-TASK", 0.3], ["LF-LOCK", 0.2], ["LS-INSTALL-DAY", 0.15]],
};
const lineOf = (project: string) =>
  /racking|mezzanine|cantilever/.test(project) ? "racking" : /shelving|storage|rack systems/.test(project) ? "shelving" : /seating|chairs/.test(project) ? "seating" : /fit-out|bench/.test(project) ? "fit_out" : "mixed";

const SITE_STREETS = ["Foundry Road", "Canal Street", "Mill Lane", "Station Approach", "Harbour Way", "Park Avenue", "Quarry Lane", "Commerce Drive", "Ropewalk", "Old Market Place"];

interface Cast {
  tamsin: string;
  ruth: string;
  jonah: string;
}

async function deepenLarkmoor(ownerId: string): Promise<void> {
  const [marker] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, MARKER_COMPANY)).limit(1);
  if (marker) return;
  const people = await db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.email, COLLEAGUES.map((c) => c.email)));
  const ruth = people.find((p) => p.email === "ruth@example.com")?.id;
  const jonah = people.find((p) => p.email === "jonah@example.com")?.id;
  if (!ruth || !jonah) throw new Error("Ruth and Jonah are members first (ensureColleagues)");
  const cast: Cast = { tamsin: ownerId, ruth, jonah };
  const owners = [cast.tamsin, cast.ruth, cast.jonah];
  const ownerOf = (i: number) => (i < 0 ? null : owners[i % 3]!);

  const [pipeline] = await db.select().from(pipelines).orderBy(asc(pipelines.position)).limit(1);
  if (!pipeline) throw new Error("no pipeline");
  const stageRows = await db.select().from(pipelineStages).where(eq(pipelineStages.pipelineId, pipeline.id));
  const stage = (slug: string) => stageRows.find((s) => s.slug === slug)!;
  const stageName = (id: string) => stageRows.find((s) => s.id === id)!.name;
  const [brandRow] = await db.select({ id: brands.id }).from(brands).limit(1);
  if (!brandRow) throw new Error("no brand");
  const brand = { id: brandRow.id };

  const rand = seeded(20261124);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
  const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
  /** `days` back from the demo's day, at an hour of the working day; never later than a moment ago. */
  const when = (days: number, hour = between(8, 17), minute = between(0, 59)) =>
    new Date(Math.min(today - days * DAY + hour * HOUR + minute * 60_000, now - 120_000));
  const between2 = (a: Date, b: Date, frac: number) => new Date(Math.min(a.getTime() + (b.getTime() - a.getTime()) * frac, now - 120_000));
  const fill = (text: string, vars: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");

  // ----- Companies and the people at them -------------------------------------------------------------------------
  const customerOf = new Map(CUSTOMERS.map((c) => [c[0], c]));
  const dealCreated = new Map<string, Date>();
  const earliest = new Map<string, Date>();
  const touch = (co: string, at: Date) => {
    const have = earliest.get(co);
    if (!have || at < have) earliest.set(co, at);
  };

  interface DealPlan {
    id: string; spec: (typeof DEALS)[number]; i: number; created: Date; proposalAt: Date | null; negotiationAt: Date | null;
    closedAt: Date | null; stageEntered: Date; fromLead: boolean; contactIdx: number; moves: Array<{ to: string; at: Date }>;
  }
  const plans: DealPlan[] = DEALS.map((spec, i) => {
    const id = lkId("dl", `deal-${i}`);
    const closed = spec.k === "w" || spec.k === "l";
    const cycle = spec.k === "w" ? between(16, 58) : between(10, 45);
    const created = closed ? when(spec.a + cycle) : when(spec.a);
    const closedAt = closed ? when(spec.a) : null;
    const stageEntered = closed ? closedAt! : when(spec.s ?? spec.a);
    let proposalAt: Date | null = null;
    let negotiationAt: Date | null = null;
    if (spec.k === "p") proposalAt = stageEntered;
    if (spec.k === "n") {
      negotiationAt = stageEntered;
      proposalAt = between2(created, stageEntered, 0.55);
    }
    if (spec.k === "w") {
      proposalAt = between2(created, closedAt!, 0.35);
      if (i % 5 !== 0) negotiationAt = between2(created, closedAt!, 0.72);
    }
    if (spec.k === "l" && i % 3 !== 0) proposalAt = between2(created, closedAt!, 0.5);
    const moves: DealPlan["moves"] = [];
    if (proposalAt) moves.push({ to: "proposal-commercials", at: proposalAt });
    if (negotiationAt) moves.push({ to: "negotiation-decision", at: negotiationAt });
    if (spec.k === "w") moves.push({ to: "closed-won", at: closedAt! });
    if (spec.k === "l") moves.push({ to: "closed-lost", at: closedAt! });
    dealCreated.set(id, created);
    touch(spec.co, i % 3 === 1 && spec.k !== "l" ? new Date(created.getTime() - 8 * DAY) : created);
    return { id, spec, i, created, proposalAt, negotiationAt, closedAt, stageEntered, fromLead: i % 3 === 1, contactIdx: i % 2, moves };
  });
  const leadPlans = LEAD_ONLY.map((spec, i) => {
    const created = new Date(Math.min(now - spec.a * DAY - between(0, 3) * HOUR, now - 600_000));
    touch(spec.co, created);
    return { spec, i, id: lkId("lead", `lead-${i}`), created };
  });

  // Contacts, as many as each company says. Phones are in the demo's 555 range, kept clear of every other seed's.
  let phoneSeq = 0;
  interface Person { id: string; coKey: string; first: string; last: string; email: string; phone: string | null; title: string; slot: number; created: Date }
  const peopleOf = new Map<string, Person[]>();
  const personRows: Array<typeof contacts.$inferInsert> = [];
  const companyRows: Array<typeof companies.$inferInsert> = [];
  CUSTOMERS.forEach(([key, name, vertical, size, where, count], ci) => {
    const coId = key === "kestrel" ? MARKER_COMPANY : lkId("cmp", key);
    const start = earliest.get(key) ?? when(between(40, 160));
    const coStart = new Date(start.getTime() - between(1, 5) * DAY);
    const domain = `${slugOf(name)}.example`;
    companyRows.push({
      id: coId, name, normalizedName: normalizeCompanyName(name), website: `https://www.${domain}`, phone: `+1 202 555 ${String(300 + ci * 3).padStart(4, "0")}`,
      vertical, companySize: size, location: where, createdAt: coStart, updatedAt: start,
      customFields: { account_tier: size === "1001_plus" || size === "501_1000" ? "strategic" : size === "201_500" ? "key" : "standard", branches: between(1, size === "1_10" ? 1 : 12) },
    });
    const list: Person[] = [];
    for (let j = 0; j < count; j += 1) {
      const first = FIRST[(ci * 5 + j * 17) % FIRST.length]!;
      const last = LAST[(ci * 7 + j * 13 + 3) % LAST.length]!;
      const phone = (ci + j) % 7 === 3 ? null : `+1202555${String(300 + phoneSeq).padStart(4, "0")}`;
      phoneSeq += 1;
      const created = new Date(coStart.getTime() + j * between(1, 6) * DAY);
      const person: Person = {
        id: lkId("cnt", `${key}-${j}`), coKey: key, first, last, email: `${first}.${last}@${domain}`.toLowerCase(), phone, slot: j,
        title: pick(TITLES[Math.min(j, 2)]!), created: created > start ? start : created,
      };
      list.push(person);
      personRows.push({
        id: person.id, companyId: coId, firstName: first, lastName: last, email: person.email, normalizedEmail: normalizeEmail(person.email), phone: phone ? phone.replace("+1202", "+1 202 ").replace(/(\d{3})(\d{4})$/, "$1 $2") : null,
        normalizedPhone: phone, jobTitle: person.title, leadSource: LEAD_SOURCES[ci % LEAD_SOURCES.length], vertical, companySize: size, location: where, preferredLanguage: "en",
        source: SOURCE_KIND[LEAD_SOURCES[ci % LEAD_SOURCES.length]!]!, sourceDetail: "demo-data", createdAt: person.created, updatedAt: person.created,
        customFields: { buying_role: BUYING_ROLES[Math.min(j, 2)], contact_method: pick(["email", "phone", "teams"]) },
        notes: j === 0 && ci % 4 === 0 ? "Prefers a morning call. Copy their assistant on quotes." : null,
      });
    }
    peopleOf.set(key, list);
  });
  // Partners: three companies that introduce or deliver work, and the enquiries from two more.
  const PARTNER_ORGS: Array<[key: string, name: string, kind: string, nature: string, first: string, last: string]> = [
    ["hallamrowe", "Hallam Rowe Facilities", "referral", "Facilities managers who recommend us on refits", "Colm", "Hallam"],
    ["brightpath", "Brightpath Installations", "delivery", "Subcontract installation crews for large racking jobs", "Dana", "Brightpath"],
    ["tallowstreet", "Tallow Street Interiors", "referral", "Interior designers who specify our seating", "Ilse", "Tallow"],
  ];
  const PARTNER_LEAD_ORGS: Array<[key: string, name: string, status: string, kind: string, first: string, last: string]> = [
    ["mercerridge", "Mercer Ridge Fit-out", "new", "referral", "Tamar", "Mercer"],
    ["halcyon", "Halcyon Surveyors", "contacted", "referral", "Rafe", "Halcyon"],
    ["orchardint", "Orchard Interiors", "converted", "referral", "Nell", "Orchard"],
    ["kilnworth", "Kilnworth Brokers", "disqualified", "technology", "Piet", "Kilnworth"],
  ];
  const partnerPerson = new Map<string, { co: string; contact: string }>();
  [...PARTNER_ORGS, ...PARTNER_LEAD_ORGS].forEach((row, i) => {
    const [key, name, , , first, last] = [row[0], row[1], row[2], row[3], row[4], row[5]] as string[];
    const coId = lkId("cmp", `partner-${key}`);
    const cId = lkId("cnt", `partner-${key}`);
    const created = when(150 - i * 14);
    const domain = `${slugOf(name!)}.example`;
    companyRows.push({ id: coId, name: name!, normalizedName: normalizeCompanyName(name), website: `https://www.${domain}`, vertical: "Professional Services", companySize: "11_50", location: "USA", createdAt: created, updatedAt: created });
    personRows.push({
      id: cId, companyId: coId, firstName: first!, lastName: last!, email: `${first}.${last}@${domain}`.toLowerCase(), normalizedEmail: `${first}.${last}@${domain}`.toLowerCase(),
      jobTitle: "Partnerships", preferredLanguage: "en", source: "referral", sourceDetail: "demo-data", createdAt: created, updatedAt: created,
    });
    partnerPerson.set(key!, { co: coId, contact: cId });
  });

  // ----- Everything about the work: deals, leads, their timelines -----------------------------------------------
  const NAMES = [VISITOR, "Ruth Calder", "Jonah Pell"];
  const nameOf = (i: number) => (i < 0 ? VISITOR : NAMES[i % 3]!);
  const dealRows: Array<typeof deals.$inferInsert> = [];
  const leadRows: Array<typeof leads.$inferInsert> = [];
  const actRows: Array<typeof activities.$inferInsert> = [];
  const auditRows: Array<typeof auditEvents.$inferInsert> = [];
  const analyticsRows: Array<typeof analyticsEvents.$inferInsert> = [];
  const milestoneRows: Array<typeof pipelineMilestones.$inferInsert> = [];
  const emailRows: Array<typeof emailMessages.$inferInsert> = [];
  const callRows: Array<typeof calls.$inferInsert> = [];
  const taskRows: Array<typeof tasks.$inferInsert> = [];
  const meetingRows: Array<typeof discoveryMeetings.$inferInsert> = [];
  const dealContactRows: Array<typeof dealContacts.$inferInsert> = [];
  let seq = 0;
  const nid = (prefix: string) => lkId(prefix, `n${(seq += 1)}`);
  const lastActivity = new Map<string, Date>();
  const note = (id: string, at: Date) => {
    const have = lastActivity.get(id);
    if (!have || at > have) lastActivity.set(id, at);
  };

  const LEAD_LABEL: Record<string, string> = {
    new: "New", outreach_attempted: "Attempted", contacted: "Contacted", discovery_booked: "Meeting booked",
    discovery_completed: "Meeting held", converted: "Converted", nurture: "Nurture", disqualified: "Disqualified",
  };

  interface Subject { contact: Person; co: string; coName: string; dealId: string | null; ownerIdx: number; project: string }
  /** One call, email, meeting or note on a record's timeline, with the rows that sit behind it. */
  function timelineEvent(kind: "call" | "email" | "meeting" | "note", at: Date, s: Subject): void {
    const actor = ownerOf(s.ownerIdx) ?? pick(owners);
    const vars = { who: `${s.contact.first} ${s.contact.last}`, company: s.coName, project: s.project, n: String(between(6, 40)) };
    const base = {
      id: nid("act"), subjectType: s.dealId ? ("deal" as const) : ("contact" as const), subjectId: s.dealId ?? s.contact.id,
      contactId: s.contact.id, dealId: s.dealId, actorUserId: actor, occurredAt: at, createdAt: at,
    };
    if (s.dealId) note(s.dealId, at);
    note(s.contact.id, at);
    if (kind === "note") {
      actRows.push({ ...base, kind: "note", title: "Note", body: fill(pick(NOTES), vars) });
    } else if (kind === "email") {
      const subject = fill(pick(EMAIL_SUBJECTS), vars);
      const messageId = nid("eml");
      const opened = rand() < 0.6 ? new Date(Math.min(at.getTime() + between(10, 600) * 60_000, now - 60_000)) : null;
      const bounced = rand() < 0.03;
      emailRows.push({
        id: messageId, brandId: brand.id, contactId: s.contact.id, dealId: s.dealId, toEmail: s.contact.email, subject,
        bodyHtml: `<p>Hi ${s.contact.first},</p><p>${fill("Following up on {project} for {company}. Let me know if you would like to go through it together.", vars)}</p><p>Best regards,<br/>${nameOf(owners.indexOf(actor))}</p>`,
        status: bounced ? "bounced" : opened ? (rand() < 0.3 ? "clicked" : "opened") : "delivered", sentAt: at, deliveredAt: bounced ? null : new Date(at.getTime() + 60_000),
        openedAt: bounced ? null : opened, bouncedAt: bounced ? new Date(at.getTime() + 90_000) : null, createdAt: at,
      });
      actRows.push({ ...base, kind: "email_sent", title: `Email sent: ${subject}`, payload: { emailMessageId: messageId, toEmail: s.contact.email } });
    } else if (kind === "meeting") {
      const what = pick(["Site survey", "Quote walkthrough", "Layout review", "Contract review", "Intro meeting"]);
      actRows.push({
        ...base, kind: "meeting", title: `Meeting: ${what} at ${s.coName}`, body: fill(pick(NOTES), vars), durationMinutes: between(30, 90),
        participants: [`${s.contact.first} ${s.contact.last}`, nameOf(owners.indexOf(actor))], outcomeSummary: `${what}: next step agreed.`,
      });
    } else {
      const connected = rand() < 0.72;
      const minutes = connected ? between(2, 18) : 0;
      const activityId = base.id;
      const callId = nid("call");
      callRows.push({
        id: callId, provider: "cape", providerCallId: `larkmoor-deep-${callId}`, direction: "outbound", externalNumber: s.contact.phone, contactId: s.contact.id,
        dealId: s.dealId, ownerId: actor, activityId, outcome: connected ? pick(["call_connected", "call_connected", "meeting_booked"]) : pick(["no_answer", "no_answer", "busy"]),
        connected, startedAt: at, endedAt: new Date(at.getTime() + (minutes * 60 + 20) * 1000), talkTimeSec: minutes * 60, createdAt: at, updatedAt: at,
      });
      actRows.push({
        ...base, kind: "call", title: connected ? `Outbound call: connected (${minutes} min)` : "Outbound call: no answer",
        body: connected ? fill(pick(CALL_NOTES), vars) : "Left a voicemail.", durationMinutes: minutes || null,
        payload: { source: "cape", callId, direction: "outbound" },
      });
    }
  }
  /** A spread of events between two moments, the last one at `last`. */
  function timeline(s: Subject, from: Date, to: Date, count: number, last: Date | null, meetings: boolean): void {
    const kinds = [] as Array<"call" | "email" | "meeting" | "note">;
    for (let e = 0; e < count; e += 1) kinds.push(e === 0 ? "note" : meetings && e === 2 ? "meeting" : pick(["call", "email", "call", "note", "email"]));
    kinds.forEach((kind, e) => {
      const frac = (e + 1) / (count + 1);
      const at = e === count - 1 && last ? last : between2(from, to, Math.min(0.97, frac + rand() * 0.05));
      timelineEvent(kind, at > from ? at : new Date(from.getTime() + HOUR), s);
    });
  }

  // Each person is on the timeline from the day they were added.
  for (const list of peopleOf.values()) {
    for (const p of list) {
      actRows.push({
        id: nid("act"), kind: "system", subjectType: "contact", subjectId: p.id, contactId: p.id, title: "Contact created (website)",
        occurredAt: p.created, createdAt: p.created,
      });
    }
  }

  for (const p of plans) {
    const sp = p.spec;
    const co = customerOf.get(sp.co)!;
    const crew = peopleOf.get(sp.co)!;
    const contact = crew[p.contactIdx % crew.length]!;
    const ownerIdx = sp.o;
    const owner = ownerOf(ownerIdx);
    const coId = sp.co === "kestrel" ? MARKER_COMPANY : lkId("cmp", sp.co);
    const finalSlug = { q: "qualified-opportunity", p: "proposal-commercials", n: "negotiation-decision", w: "closed-won", l: "closed-lost" }[sp.k];
    const open = sp.k === "q" || sp.k === "p" || sp.k === "n";
    const end = p.closedAt ?? new Date(now);
    const actor = owner ?? cast.tamsin;
    const subject: Subject = { contact, co: sp.co, coName: co[1], dealId: p.id, ownerIdx, project: sp.project };

    // Stage history: opened at Qualified, then each move.
    actRows.push({
      id: nid("act"), kind: "system", subjectType: "deal", subjectId: p.id, contactId: contact.id, dealId: p.id, actorUserId: actor,
      title: "Opportunity created in Qualified", payload: {}, occurredAt: p.created, createdAt: p.created,
    });
    analyticsRows.push({ id: nid("ane"), eventType: "deal_created", brandId: brand.id, contactId: contact.id, dealId: p.id, pipelineId: pipeline.id, stageId: stage("qualified-opportunity").id, payload: {}, occurredAt: p.created });
    let fromSlug = "qualified-opportunity";
    let convertedAudit: string | null = null;
    for (const move of p.moves) {
      const from = stage(fromSlug);
      const to = stage(move.to);
      const auditId = nid("aud");
      actRows.push({
        id: nid("act"), kind: "stage_changed", subjectType: "deal", subjectId: p.id, contactId: contact.id, dealId: p.id, actorUserId: actor,
        title: `${from.name} → ${to.name}`, payload: { fromStageId: from.id, toStageId: to.id }, occurredAt: move.at, createdAt: move.at,
      });
      auditRows.push({
        id: auditId, actorUserId: actor, action: "deal.stage_changed", entityType: "deal", entityId: p.id, before: { stageId: from.id, status: "open" },
        after: { stageId: to.id, status: to.isWon ? "won" : to.isLost ? "lost" : "open" }, createdAt: move.at,
      });
      analyticsRows.push({ id: nid("ane"), eventType: "deal_stage_changed", brandId: brand.id, contactId: contact.id, dealId: p.id, pipelineId: pipeline.id, stageId: to.id, payload: { from: from.slug, to: to.slug }, occurredAt: move.at });
      if (to.isWon) analyticsRows.push({ id: nid("ane"), eventType: "deal_won", brandId: brand.id, dealId: p.id, pipelineId: pipeline.id, payload: { valueCentimes: String(sp.v * 100) }, occurredAt: move.at });
      if (to.isLost) analyticsRows.push({ id: nid("ane"), eventType: "deal_lost", brandId: brand.id, dealId: p.id, pipelineId: pipeline.id, payload: { lostReason: sp.why ?? null }, occurredAt: move.at });
      const step = to.isWon ? "won" : to.isLost ? "lost" : to.role === "negotiation" ? "negotiation" : null;
      if (step) milestoneRows.push({ id: nid("ms"), companyKey: coId, cycle: 1, dealId: p.id, step, happenedAt: move.at, proof: "stage_move", proofRef: auditId, ownerId: owner });
      if (to.isWon && !p.negotiationAt) milestoneRows.push({ id: nid("ms"), companyKey: coId, cycle: 1, dealId: p.id, step: "negotiation", happenedAt: move.at, proof: "filled_in", ownerId: owner });
      fromSlug = move.to;
    }
    void convertedAudit;

    // Timeline.
    const events = sp.k === "l" ? between(2, 4) : between(3, 6);
    const stale = open && (sp.s ?? 0) >= 14;
    let last: Date | null = null;
    if (open) {
      const days = stale ? Math.max(1, Math.min(sp.a - 1, (sp.s ?? 1) + between(0, 3))) : between(0, Math.max(0, Math.min(5, sp.a - 1)));
      last = when(days);
    }
    timeline(subject, p.created, end, events, last, sp.k !== "q" || p.i % 2 === 0);
    // A second person from the company, on the bigger jobs, joins the deal.
    if (crew.length > 1 && sp.v >= 20000) {
      const other = crew[(p.contactIdx + 1) % crew.length]!;
      dealContactRows.push({ id: nid("dcn"), dealId: p.id, contactId: other.id, addedBy: actor, createdAt: between2(p.created, end, 0.2) });
    }

    const lastAt = lastActivity.get(p.id) ?? p.created;
    const idle = open ? Math.max(0, Math.floor((now - lastAt.getTime()) / DAY)) : 0;
    const lostBits: Partial<typeof deals.$inferInsert> = {};
    if (sp.k === "l") {
      const why = sp.why!;
      const rival = pick(["Stockwell Racking", "Apex Storage Systems", "Brightline Interiors"]);
      Object.assign(lostBits, {
        lostReason: why,
        detailedExplanation: {
          price: "The buyer took the lowest of three quotes. Our installation warranty did not close the gap.",
          competitor: `They went with ${rival}, who could deliver two weeks sooner.`,
          no_budget: "The refit was cut from this year's capital plan.",
          timing: "The project was pushed to next year while the landlord agreed the lease.",
          no_decision: "The committee never met a decision and the project stalled.",
          went_silent: "Three follow-ups went unanswered after the second quote.",
        }[why] ?? null,
        objections: why === "price" ? "Per-bay price was about 12% above the winner." : why === "competitor" ? "Lead time was the deciding factor." : null,
        competitor: why === "price" || why === "competitor" ? rival : null,
        previousProposal: p.proposalAt ? `Quote 1, $${sp.v.toLocaleString("en-US")}` : null,
        whatWouldChange: why === "price" ? "A framework discount or phased delivery." : why === "timing" ? "A confirmed lease and budget year." : "A named sponsor and a date for the decision.",
        suggestedWinbackDate: dateOnly(new Date(now + between(20, 140) * DAY)),
      });
    }
    const overdueClose = open && sp.k !== "q" && p.i % 7 === 3;
    dealRows.push({
      id: p.id, pipelineId: pipeline.id, stageId: stage(finalSlug).id, contactId: contact.id, companyId: coId, ownerId: owner,
      title: `${co[1]}: ${sp.project}`, valueCentimes: BigInt(sp.v) * 100n, currency: "USD", location: co[4],
      expectedClose: open ? dateOnly(new Date(now + (overdueClose ? -between(1, 9) : sp.k === "q" ? between(30, 90) : sp.k === "p" ? between(10, 50) : between(2, 25)) * DAY)) : null,
      status: sp.k === "w" ? "won" : sp.k === "l" ? "lost" : "open", wonAt: sp.k === "w" ? p.closedAt : null, lostAt: sp.k === "l" ? p.closedAt : null,
      agreedStartAt: sp.k === "w" ? new Date(p.closedAt!.getTime() + 14 * DAY) : null, stageEnteredAt: p.stageEntered, lastActivityAt: lastAt, idleDays: idle,
      warmthScore: open ? Math.max(8, Math.min(96, 88 - idle * 3 + (sp.k === "n" ? 6 : 0))) : sp.k === "w" ? 100 : 20,
      customFields: {
        product_line: lineOf(sp.project), install_required: lineOf(sp.project) !== "seating" || p.i % 2 === 0,
        ...(sp.k !== "q" ? { survey_date: dateOnly(between2(p.created, end, 0.25)) } : {}),
        ...(co[2] === "Public Sector" ? { tender_ref: `TND-2026-${String(100 + p.i)}` } : {}),
      },
      createdAt: p.created, updatedAt: lastAt > p.stageEntered ? lastAt : p.stageEntered, ...lostBits,
    });
  }

  // Leads: the enquiries that converted into the deals above, and the ones still being worked.
  const PATH: Record<string, string[]> = {
    new: [], outreach_attempted: ["outreach_attempted"], contacted: ["outreach_attempted", "contacted"],
    discovery_booked: ["outreach_attempted", "contacted", "discovery_booked"],
    discovery_completed: ["outreach_attempted", "contacted", "discovery_booked", "discovery_completed"],
    converted: ["outreach_attempted", "contacted", "discovery_booked", "discovery_completed"],
    nurture: ["outreach_attempted", "contacted", "nurture"], disqualified: ["outreach_attempted", "contacted"],
  };
  const DQ_TEXT: Record<string, string> = { no_budget: "No budget", not_a_fit: "Not a fit", spam: "Spam / not a real enquiry" };
  function makeLead(a: { id: string; ci: number; coKey: string; contact: Person; ownerIdx: number; created: Date; end: Date; status: string; dealId?: string; dealCreated?: Date; dq?: string; srcIdx: number }): void {
    const co = customerOf.get(a.coKey)!;
    const coId = a.coKey === "kestrel" ? MARKER_COMPANY : lkId("cmp", a.coKey);
    const owner = ownerOf(a.ownerIdx);
    const actor = owner ?? cast.tamsin;
    const source = LEAD_SOURCES[a.srcIdx % LEAD_SOURCES.length]!;
    const message = pick(ENQUIRIES[co[2]] ?? ENQUIRIES.Retail!);
    const path = PATH[a.status] ?? [];
    const hops = path.map((to, k) => ({ to, at: between2(a.created, a.end, (k + 1) / (path.length + 1)) }));
    const reached = (step: string) => hops.find((h) => h.to === step)?.at ?? null;
    actRows.push({
      id: nid("act"), kind: "system", subjectType: "contact", subjectId: a.contact.id, contactId: a.contact.id, title: "Lead captured", body: message,
      payload: { leadId: a.id, source }, occurredAt: a.created, createdAt: a.created,
    });
    analyticsRows.push({ id: nid("ane"), eventType: "lead_captured", brandId: brand.id, contactId: a.contact.id, payload: { source }, occurredAt: a.created });
    let from = "new";
    for (const hop of hops) {
      const auditId = nid("aud");
      actRows.push({
        id: nid("act"), kind: "system", subjectType: "contact", subjectId: a.contact.id, contactId: a.contact.id, actorUserId: actor,
        title: `Lead stage: ${LEAD_LABEL[from]} → ${LEAD_LABEL[hop.to]}`, payload: { leadId: a.id }, occurredAt: hop.at, createdAt: hop.at,
      });
      auditRows.push({ id: auditId, actorUserId: actor, action: "lead.stage_changed", entityType: "lead", entityId: a.id, before: { status: from }, after: { status: hop.to }, createdAt: hop.at });
      if (hop.to === "outreach_attempted" || hop.to === "contacted" || hop.to === "discovery_booked") {
        milestoneRows.push({ id: nid("ms"), companyKey: coId, cycle: 1, leadId: a.id, step: hop.to, happenedAt: hop.at, proof: "stage_move", proofRef: auditId, ownerId: owner });
      }
      if (hop.to === "discovery_completed") {
        milestoneRows.push({ id: nid("ms"), companyKey: coId, cycle: 1, leadId: a.id, step: "discovery_sat", happenedAt: hop.at, proof: "meeting", proofRef: `larkmoor-meeting-${a.id}`, ownerId: owner });
      }
      from = hop.to;
    }
    const held = reached("discovery_completed");
    const booked = reached("discovery_booked");
    if (booked) {
      meetingRows.push({
        id: nid("dsm"), leadId: a.id, contactId: a.contact.id, companyId: coId,
        scheduledAt: held ? new Date(held.getTime() - 2 * HOUR) : new Date(now + between(1, 5) * DAY + between(9, 15) * HOUR - ((now + 5 * DAY) % DAY) * 0),
        bookedAt: booked, outcome: held ? "sat" : "upcoming", decidedBy: held ? actor : null, decidedAt: held, createdAt: booked, updatedAt: held ?? booked,
      });
    }
    let disqualifiedAt: Date | null = null;
    if (a.status === "disqualified") {
      disqualifiedAt = a.end;
      auditRows.push({ id: nid("aud"), actorUserId: actor, action: "lead.disqualified", entityType: "lead", entityId: a.id, before: { status: from }, after: { status: "disqualified", reasonCode: a.dq, droppedAfterStep: from }, createdAt: a.end });
      actRows.push({
        id: nid("act"), kind: "system", subjectType: "contact", subjectId: a.contact.id, contactId: a.contact.id, actorUserId: actor,
        title: `Lead stage: ${LEAD_LABEL[from]} → Disqualified`, body: DQ_TEXT[a.dq ?? "not_a_fit"], payload: { leadId: a.id }, occurredAt: a.end, createdAt: a.end,
      });
    }
    if (a.status === "converted" && a.dealId && a.dealCreated) {
      const auditId = nid("aud");
      auditRows.push({ id: auditId, actorUserId: actor, action: "lead.converted", entityType: "lead", entityId: a.id, before: { status: "discovery_completed" }, after: { status: "converted", dealId: a.dealId }, createdAt: a.dealCreated });
      actRows.push({
        id: nid("act"), kind: "system", subjectType: "contact", subjectId: a.contact.id, contactId: a.contact.id, dealId: a.dealId, actorUserId: actor,
        title: "Lead converted into an Opportunity", payload: { leadId: a.id, dealId: a.dealId }, occurredAt: a.dealCreated, createdAt: a.dealCreated,
      });
      milestoneRows.push({ id: nid("ms"), companyKey: coId, cycle: 1, leadId: a.id, dealId: a.dealId, step: "opportunity", happenedAt: a.dealCreated, proof: "stage_move", proofRef: auditId, ownerId: owner });
    }
    // The work in between: calls and mail on the person's timeline, and the meeting when there was one.
    if (path.length > 0) {
      const subject: Subject = { contact: a.contact, co: a.coKey, coName: co[1], dealId: null, ownerIdx: a.ownerIdx, project: `${co[1]} enquiry` };
      timeline(subject, a.created, a.status === "converted" ? a.dealCreated ?? a.end : a.end, between(1, 3), null, false);
    }
    // The first response is an SLA task: done two hours in for an answered enquiry, due in a day for one still New.
    taskRows.push({
      id: nid("tsk"), title: "First response: reply within one business day", subjectType: "contact", subjectId: a.contact.id, contactId: a.contact.id,
      ownerId: owner, dueAt: new Date(a.created.getTime() + DAY), slaKind: "first_response", kind: null,
      completedAt: a.status === "new" ? null : new Date(a.created.getTime() + 2 * HOUR), createdAt: a.created,
    });
    leadRows.push({
      id: a.id, contactId: a.contact.id, companyId: coId, brandId: brand.id, source: SOURCE_KIND[source]!, sourceDetail: "demo-data", leadSource: source, vertical: co[2],
      companySize: co[3], location: co[4], message, ownerId: owner, status: a.status, qualifiedDealId: a.dealId ?? null,
      disqualifiedReason: a.status === "disqualified" ? DQ_TEXT[a.dq ?? "not_a_fit"] : null, disqualifiedReasonCode: a.status === "disqualified" ? (a.dq ?? null) : null,
      droppedAfterStep: a.status === "disqualified" ? from : null, qualifiedAt: a.status === "converted" ? a.dealCreated ?? null : null, disqualifiedAt,
      discoveryCompletedAt: held, decisionActorId: a.status === "converted" || a.status === "disqualified" ? actor : null,
      customFields: { project_size: between(40, 2400), timeline: pick(["within_a_month", "one_to_three_months", "three_to_six_months", "exploring"]) },
      createdAt: a.created, updatedAt: disqualifiedAt ?? held ?? hops.at(-1)?.at ?? a.created,
    });
  }
  for (const p of plans) {
    if (!p.fromLead || p.spec.k === "l") continue;
    const crew = peopleOf.get(p.spec.co)!;
    const leadCreated = new Date(p.created.getTime() - between(2, 6) * DAY);
    makeLead({
      id: lkId("lead", `deal-lead-${p.i}`), ci: p.i, coKey: p.spec.co, contact: crew[p.contactIdx % crew.length]!, ownerIdx: p.spec.o, created: leadCreated,
      end: p.created, status: "converted", dealId: p.id, dealCreated: p.created, srcIdx: p.i,
    });
  }
  for (const lp of leadPlans) {
    const crew = peopleOf.get(lp.spec.co)!;
    const end = lp.spec.status === "disqualified" ? new Date(Math.min(lp.created.getTime() + 4 * DAY, now - 600_000)) : new Date(now - between(1, 20) * 60 * 60_000 * (lp.spec.a < 2 ? 0.1 : 1));
    makeLead({
      id: lp.id, ci: lp.i, coKey: lp.spec.co, contact: crew[0]!, ownerIdx: lp.spec.o, created: lp.created, end: end > lp.created ? end : new Date(lp.created.getTime() + HOUR),
      status: lp.spec.status, dq: lp.spec.dq, srcIdx: lp.spec.src,
    });
  }

  // ----- Partners, and the deals they brought ---------------------------------------------------------------------
  const partnerRows: Array<typeof partners.$inferInsert> = [];
  const partnerLeadRows: Array<typeof partnerLeads.$inferInsert> = [];
  const payoutRows: Array<typeof partnerPayouts.$inferInsert> = [];
  const partnerId = (key: string) => lkId("prt", key);
  PARTNER_ORGS.forEach(([key, name, kind, nature], i) => {
    const pp = partnerPerson.get(key)!;
    const started = when(150 - i * 14);
    partnerRows.push({
      id: partnerId(key), contactId: pp.contact, companyId: pp.co, brandId: brand.id, ownerId: owners[i % 3]!, name, kind, partnershipNature: nature, commissionPct: "5.00",
      agreementSigned: true, agreementSignedAt: dateOnly(started), location: "USA", startDate: dateOnly(started), status: "active", createdAt: started, updatedAt: started,
    });
  });
  PARTNER_LEAD_ORGS.forEach(([key, name, status, kind], i) => {
    const pp = partnerPerson.get(key)!;
    const created = when(60 - i * 11);
    const decided = status === "converted" || status === "disqualified" ? when(30 - i * 6) : null;
    partnerLeadRows.push({
      id: lkId("pld", key), contactId: pp.contact, companyId: pp.co, brandId: brand.id, source: "outbound", sourceDetail: "demo-data", kind, location: "USA", ownerId: owners[i % 3]!,
      partnershipNature: `${name} could introduce fit-out and refit work`, message: "Interested in becoming a referral partner.", status,
      convertedPartnerId: status === "converted" ? partnerId(key) : null, convertedAt: status === "converted" ? decided : null,
      disqualifiedReason: status === "disqualified" ? "Not a fit: sells a competing range" : null, disqualifiedAt: status === "disqualified" ? decided : null,
      decisionActorId: decided ? cast.tamsin : null, createdAt: created, updatedAt: decided ?? created,
    });
    if (status === "converted") {
      partnerRows.push({
        id: partnerId(key), partnerLeadId: lkId("pld", key), contactId: pp.contact, companyId: pp.co, brandId: brand.id, ownerId: cast.tamsin, name, kind, partnershipNature: `${name} could introduce fit-out and refit work`,
        commissionPct: "5.00", agreementSigned: false, location: "USA", status: "pending", createdAt: decided!, updatedAt: decided!,
      });
    }
  });
  for (const p of plans) {
    if (p.spec.partner === undefined) continue;
    const row = dealRows.find((d) => d.id === p.id)!;
    const key = PARTNER_ORGS[p.spec.partner]![0];
    const confirmed = new Date(p.closedAt!.getTime() - between(1, 10) * DAY);
    Object.assign(row, {
      partnerId: partnerId(key), partnerPct: "5.00", partnerPctConfirmedAt: confirmed, partnerPctConfirmedBy: cast.tamsin,
      referralRevenueStartedOn: dateOnly(new Date(p.closedAt!.getTime() + 10 * DAY)),
    });
    const paidAt = new Date(p.closedAt!.getTime() + between(18, 30) * DAY);
    if (paidAt.getTime() < now) {
      payoutRows.push({
        id: nid("ppo"), partnerId: partnerId(key), dealId: p.id, amountCentimes: BigInt(p.spec.v) * 5n, currency: "USD", paidOn: dateOnly(paidAt),
        reference: `LK-PAY-${p.i}`, createdBy: cast.tamsin, createdAt: paidAt, updatedAt: paidAt,
      });
    }
  }

  // ----- Catalogue, price lists, bundles and the quotes built from them -------------------------------------------
  const productRows: Array<typeof products.$inferInsert> = PRODUCTS.map(([sku, name, unit, , group]) => ({
    id: lkId("prd", sku), sku, name, unit, description: `Larkmoor ${group.replace("_", "-")} range`, createdAt: when(170), updatedAt: when(170),
  }));
  const listRows: Array<typeof priceLists.$inferInsert> = PRICE_LISTS.map(([name, department, , isDefault]) => ({
    id: lkId("pls", name), name, department, currency: "USD", isDefault, createdAt: when(170), updatedAt: when(170),
  }));
  const listItemRows: Array<typeof priceListItems.$inferInsert> = PRICE_LISTS.flatMap(([name, , factor]) =>
    PRODUCTS.map(([sku, , , price]) => ({ priceListId: lkId("pls", name), productId: lkId("prd", sku), unitPriceCentimes: BigInt(Math.round(price * factor * 100)), createdAt: when(170), updatedAt: when(170) })),
  );
  const bundleRows: Array<typeof bundles.$inferInsert> = BUNDLES.map(([name, description]) => ({ id: lkId("bnd", name), name, description, createdAt: when(160), updatedAt: when(160) }));
  const bundleItemRows: Array<typeof bundleItems.$inferInsert> = BUNDLES.flatMap(([name, , items]) =>
    items.map(([sku, qty], position) => ({ bundleId: lkId("bnd", name), productId: lkId("prd", sku), quantity: qty.toFixed(3), position, createdAt: when(160) })),
  );
  const priceOf = (sku: string, factor: number) => BigInt(Math.round(PRODUCTS.find((p) => p[0] === sku)![3] * factor * 100));

  const proposalRows: Array<typeof proposals.$inferInsert> = [];
  const lineRows: Array<typeof proposalLines.$inferInsert> = [];
  /** A quote for `value` dollars, made of what that kind of job is made of; its total is returned. */
  function quote(a: { dealId: string; no: number; line: string; value: number; listIdx: number; at: Date; status: string; owner: string | null; discountPct: string; tag: string }): bigint {
    const [listName, , factor] = PRICE_LISTS[a.listIdx]!;
    const parts = [...(a.value >= 20000 ? ([["LS-SURVEY", 0]] as Array<[string, number]>) : []), ...RECIPES[a.line]!];
    const lines = parts.map(([sku, share], position) => {
      const unitPrice = priceOf(sku, factor);
      const quantity = sku === "LS-SURVEY" ? 1 : Math.max(1, Math.min(sku === "LS-INSTALL-DAY" ? 40 : 4000, Math.round((a.value * share * 100) / Number(unitPrice))));
      return {
        id: lkId("pln", `${a.tag}-${a.no}-${position}`), proposalId: lkId("prp", `${a.tag}-${a.no}`), productId: lkId("prd", sku),
        description: PRODUCTS.find((p) => p[0] === sku)![1], unit: PRODUCTS.find((p) => p[0] === sku)![2], quantity: quantity.toFixed(3), unitPriceCentimes: unitPrice,
        discountPct: position === 2 && a.no === 1 && a.value > 30000 ? "5.00" : "0.00", position, createdAt: a.at, updatedAt: a.at,
      };
    });
    const totals = quoteTotals(lines.map((l) => ({ quantity: l.quantity, unitPriceCentimes: l.unitPriceCentimes, discountPct: l.discountPct })), a.discountPct, "0");
    proposalRows.push({
      id: lkId("prp", `${a.tag}-${a.no}`), dealId: a.dealId, name: `Quote ${a.no}`, proposalDate: dateOnly(a.at), status: a.status, valueCentimes: totals.grandTotalCentimes, currency: "USD",
      createdBy: a.owner, createdAt: a.at, quoteNo: a.no, quotePrefix: "", priceListId: lkId("pls", listName), discountPct: a.discountPct, taxPct: "0.00",
    });
    lineRows.push(...lines);
    return totals.grandTotalCentimes;
  }
  for (const p of plans) {
    if (!p.proposalAt) continue;
    const sp = p.spec;
    const sector = customerOf.get(sp.co)![2];
    const listIdx = sector === "Public Sector" ? 2 : p.i % 6 === 0 ? 1 : 0;
    const discount = ["0.00", "0.00", "2.50", "5.00", "7.50", "0.00"][p.i % 6]!;
    const revised = sp.k === "n" || (sp.k === "w" && p.negotiationAt);
    const owner = ownerOf(sp.o);
    const first = quote({
      dealId: p.id, no: 1, line: lineOf(sp.project), value: revised ? sp.v * 1.06 : sp.v, listIdx, at: p.proposalAt, owner, discountPct: discount, tag: `deal-${p.i}`,
      status: revised ? "rejected" : sp.k === "p" && p.i % 3 === 0 ? "draft" : sp.k === "w" ? "accepted" : sp.k === "l" ? "rejected" : "sent",
    });
    let total = first;
    if (revised) {
      const at = p.negotiationAt ?? between2(p.proposalAt, p.closedAt ?? new Date(now), 0.6);
      total = quote({ dealId: p.id, no: 2, line: lineOf(sp.project), value: sp.v, listIdx, at, owner, discountPct: discount === "0.00" ? "3.00" : discount, tag: `deal-${p.i}`, status: sp.k === "w" ? "accepted" : "sent" });
    }
    dealRows.find((d) => d.id === p.id)!.valueCentimes = total;
  }

  // ----- Sites ----------------------------------------------------------------------------------------------------
  const siteRows: Array<typeof sites.$inferInsert> = [];
  const siteContactRows: Array<typeof siteContacts.$inferInsert> = [];
  const TOWNS = ["Bristol", "Leeds", "Cardiff", "Reading", "Norwich", "Dayton", "Tulsa", "Madison", "Spokane", "Halifax", "Kelowna", "Albany"];
  CUSTOMERS.slice(0, 40).forEach(([key, name, , size, where, count], ci) => {
    if (!(count >= 2 || size === "501_1000" || size === "1001_plus") || ci % 2 === 1 && size !== "1001_plus") return;
    const kinds = ["Head office", "Distribution centre", "Branch"];
    const n = size === "1001_plus" ? 4 : size === "501_1000" ? 3 : 2;
    const crew = peopleOf.get(key)!;
    for (let s = 0; s < n; s += 1) {
      const siteName = s < 2 ? kinds[s]! : `Branch: ${TOWNS[(ci + s) % TOWNS.length]}`;
      const id = lkId("sit", `${key}-${s}`);
      siteRows.push({ id, companyId: key === "kestrel" ? MARKER_COMPANY : lkId("cmp", key), name: siteName, address: `${between(2, 180)} ${SITE_STREETS[(ci + s) % SITE_STREETS.length]}, ${TOWNS[(ci + s * 3) % TOWNS.length]}`, location: where, createdAt: when(140 - s * 10), updatedAt: when(140 - s * 10) });
      siteContactRows.push({ siteId: id, contactId: crew[s % crew.length]!.id, addedBy: owners[s % 3]!, createdAt: when(139 - s * 10) });
      if (crew.length > 2 && s === 0) siteContactRows.push({ siteId: id, contactId: crew[2]!.id, addedBy: owners[s % 3]!, createdAt: when(138) });
    }
    void name;
  });

  // ----- Tasks: overdue, due today, coming up, done, and unassigned ------------------------------------------------
  const crewOf = (p: DealPlan) => peopleOf.get(p.spec.co)![p.contactIdx % peopleOf.get(p.spec.co)!.length]!;
  const futureAt = (days: number, hour = between(9, 16)) => new Date(today + days * DAY + hour * HOUR);
  function planTask(p: DealPlan | null, owner: string | null, due: Date | null, created: Date, done: Date | null): void {
    const [titleText, kind] = pick(TASK_TITLES);
    const target = p ?? plans[between(0, plans.length - 1)]!;
    const who = crewOf(target);
    taskRows.push({
      id: nid("tsk"), title: fill(titleText, { who: who.first, company: customerOf.get(target.spec.co)![1], project: target.spec.project }), subjectType: "deal", subjectId: target.id,
      contactId: who.id, dealId: target.id, ownerId: owner, createdBy: owner ?? cast.tamsin, dueAt: due, kind, completedAt: done, createdAt: created < new Date(now) ? created : new Date(now - HOUR),
    });
  }
  owners.forEach((owner, idx) => {
    const pool = plans.filter((p) => p.spec.o === idx && (p.spec.k === "q" || p.spec.k === "p" || p.spec.k === "n"));
    let n = idx;
    const next = () => pool[n++ % pool.length]!;
    for (let k = 0; k < 4; k += 1) {
      const due = when(between(1, 6));
      planTask(next(), owner, due, new Date(due.getTime() - between(2, 12) * DAY), null);
    }
    for (let k = 0; k < 3; k += 1) {
      const due = new Date(Math.min(today + DAY - 30 * 60_000, Math.max(today + (14 + k) * HOUR, now + 90 * 60_000)));
      planTask(next(), owner, due, when(between(1, 5)), null);
    }
    for (let k = 0; k < 5; k += 1) planTask(next(), owner, futureAt(1 + k * 2 - (k > 3 ? 1 : 0)), when(between(0, 4)), null);
    planTask(next(), owner, null, when(between(2, 9)), null);
    for (let k = 0; k < 6; k += 1) {
      const done = when(between(0, 12));
      planTask(next(), owner, new Date(done.getTime() + between(-1, 1) * DAY), new Date(done.getTime() - between(2, 6) * DAY), done);
    }
  });
  for (const p of plans.filter((x) => x.spec.o < 0)) planTask(p, null, futureAt(between(1, 3)), when(between(0, 2)), null);
  // A won deal's kickoff: raised for its owner the day it was won, due three days on, done the day after.
  for (const p of plans.filter((x) => x.spec.k === "w")) {
    const row = dealRows.find((d) => d.id === p.id)!;
    const dueAt = new Date(p.closedAt!.getTime() + 3 * DAY);
    const doneAt = new Date(p.closedAt!.getTime() + DAY);
    taskRows.push({
      id: nid("tsk"), title: kickoffTitle({ title: row.title, sowSignedAt: null, wonAt: p.closedAt, agreedStartAt: row.agreedStartAt ?? null, pulseDiscoveryChannelId: null }, "Contract"),
      subjectType: "deal", subjectId: p.id, contactId: row.contactId, dealId: p.id, ownerId: row.ownerId, dueAt, slaKind: "kickoff", kind: null,
      completedAt: doneAt.getTime() < now ? doneAt : null, createdAt: p.closedAt!,
    });
  }

  // ----- The Larkmoor seed's own accounts: more of their story, and their fields filled ----------------------------
  const EXISTING: Record<string, [vertical: string, size: string, where: string, owner: number, tier: string]> = {
    "Velmora Logistics": ["Logistics", "201_500", "USA", 1, "key"], "Tessaly Clinics": ["Healthcare", "51_200", "USA", 2, "standard"],
    "Quillbrook Foods": ["Food & Beverage", "201_500", "USA", 1, "key"], "Harnwick Events": ["Hospitality", "11_50", "USA", 2, "standard"],
    "Orrinfield Motors": ["Automotive", "201_500", "USA", 0, "key"], "Brennow Textiles": ["Manufacturing", "501_1000", "USA", 1, "strategic"],
    "Cadrell Consulting": ["Professional Services", "11_50", "USA", 2, "standard"], "Norvik Retail": ["Retail", "501_1000", "USA", 0, "strategic"],
    "Ostrel Freight": ["Logistics", "51_200", "USA", 0, "key"], "Pennard Academy": ["Education", "51_200", "USA", 2, "standard"],
    "Saltmere Foods": ["Food & Beverage", "51_200", "USA", 1, "standard"], "Dunbeck Realty": ["Real Estate", "11_50", "USA", 2, "standard"],
    "Ravelin Freight": ["Logistics", "201_500", "USA", 1, "key"], "Costalune Imports": ["Retail", "51_200", "USA", 1, "standard"],
  };
  const EXISTING_TITLES: Record<string, string> = {
    "nina@velmora-logistics.example": "Operations Director", "theo@tessaly-clinics.example": "Practice Manager", "priya@quillbrook-foods.example": "Procurement Lead",
    "lucas@harnwick-events.example": "Venue Manager", "grace@orrinfield-motors.example": "Workshop Manager", "hana@brennow-textiles.example": "Head of Buying",
    "felix@cadrell-consulting.example": "Office Manager", "maja@norvik-retail.example": "Head of Retail Operations", "ivo@ostrel-freight.example": "Partnerships Director",
  };
  const seedDeals = await db
    .select({ deal: deals, first: contacts.firstName, last: contacts.lastName, email: contacts.email, phone: contacts.normalizedPhone })
    .from(deals)
    .innerJoin(contacts, eq(contacts.id, deals.contactId))
    .where(notLike(deals.id, "dl_lk_%"));
  const seedTasks: Record<string, [title: string, kind: "call" | "email" | null, dueDays: number]> = {
    Orrinfield: ["Review contract redlines with {who}", "call", 1], Quillbrook: ["Send survey report to {who}", "email", -2], Harnwick: ["Confirm seating sample with {who}", "call", 0],
    Velmora: ["Book a site walk with {who}", null, 4], Tessaly: ["Reply to {who} with refit options", "email", -1],
  };
  const seedLastActivity: Array<[string, Date]> = [];
  for (const r of seedDeals) {
    const d = r.deal;
    const companyName = d.title.split(":")[0]!;
    const project = d.title.slice(companyName.length + 2);
    const open = d.status === "open";
    const end = d.wonAt ?? d.lostAt ?? new Date(now);
    const person: Person = { id: d.contactId, coKey: "", first: r.first, last: r.last, email: r.email ?? "", phone: r.phone, title: "", slot: 0, created: d.createdAt };
    const slug = stageRows.find((s) => s.id === d.stageId)?.slug ?? "";
    const last = open ? when(between(0, 3)) : null;
    timeline({ contact: person, co: "", coName: companyName, dealId: d.id, ownerIdx: 0, project }, d.createdAt, end, between(3, 5), last && last > d.createdAt ? last : null, true);
    if (last && last > d.createdAt) seedLastActivity.push([d.id, last]);
    if (slug !== "qualified-opportunity") {
      const value = Number(d.valueCentimes ?? 0n) / 100;
      quote({
        dealId: d.id, no: 1, line: lineOf(project), value: value || 20000, listIdx: 0, at: between2(d.createdAt, end, 0.4), owner: d.ownerId, discountPct: slug === "negotiation-decision" ? "5.00" : "0.00",
        tag: `seed-${d.id}`, status: d.status === "won" ? "accepted" : d.status === "lost" ? "rejected" : "sent",
      });
    }
    const t = seedTasks[companyName];
    if (t && open) {
      const due = t[2] === 0 ? new Date(Math.min(today + DAY - 30 * 60_000, Math.max(today + 15 * HOUR, now + 90 * 60_000))) : t[2] > 0 ? futureAt(t[2]) : when(-t[2]);
      taskRows.push({
        id: nid("tsk"), title: fill(t[0], { who: r.first }), subjectType: "deal", subjectId: d.id, contactId: d.contactId, dealId: d.id, ownerId: d.ownerId, createdBy: d.ownerId,
        dueAt: due, kind: t[1], createdAt: when(between(3, 8)),
      });
    }
  }

  // ----- A fortnight of calling, so each person's calls and targets have a recent shape -----------------------------
  for (let d = 0; d < 14; d += 1) {
    const day = new Date(today - d * DAY).getUTCDay();
    if (day === 0 || day === 6) continue;
    owners.forEach((owner, idx) => {
      const pool = plans.filter((p) => p.spec.o === idx && (p.spec.k === "q" || p.spec.k === "p" || p.spec.k === "n"));
      for (let c = 0; c < between(3, 7); c += 1) {
        const at = when(d, between(9, 17), between(0, 59));
        const open = pool.filter((p) => p.created < at);
        if (open.length === 0) continue;
        const p = open[between(0, open.length - 1)]!;
        timelineEvent("call", at, { contact: crewOf(p), co: p.spec.co, coName: customerOf.get(p.spec.co)![1], dealId: p.id, ownerIdx: idx, project: p.spec.project });
      }
    });
  }

  // ----- Everything else a visitor can open ------------------------------------------------------------------------
  const monthStart = (offset: number) => new Date(Date.UTC(new Date(today).getUTCFullYear(), new Date(today).getUTCMonth() + offset, 1));
  const targetRows: Array<typeof salesTargets.$inferInsert> = [];
  [100, 105, 110, 115, 120, 125, 130].forEach((k, i) => {
    targetRows.push({ id: nid("tgt"), ownerId: null, period: "month", periodStart: dateOnly(monthStart(i - 5)), targetValueCentimes: BigInt(k) * 100_000n, currency: "USD" });
  });
  [-1, 0, 1].forEach((m) => {
    owners.forEach((owner, idx) => {
      targetRows.push({ id: nid("tgt"), ownerId: owner, period: "month", periodStart: dateOnly(monthStart(m)), targetValueCentimes: BigInt([45, 42, 38][idx]!) * 100_000n, currency: "USD" });
    });
  });
  targetRows.push({ id: nid("tgt"), ownerId: null, period: "quarter", periodStart: dateOnly(new Date(Date.UTC(new Date(today).getUTCFullYear(), Math.floor(new Date(today).getUTCMonth() / 3) * 3, 1))), targetValueCentimes: 36_000_000n, currency: "USD" });
  const callTargetRows: Array<typeof callTargets.$inferInsert> = [
    { id: nid("ctg"), ownerId: null, period: "day", calls: 60 }, { id: nid("ctg"), ownerId: null, period: "week", calls: 300 },
    ...owners.flatMap((owner, idx) => [
      { id: nid("ctg"), ownerId: owner, period: "day" as const, calls: [15, 25, 20][idx]! },
      { id: nid("ctg"), ownerId: owner, period: "week" as const, calls: [75, 125, 100][idx]! },
    ]),
  ];

  const viewRows: Array<typeof savedViews.$inferInsert> = [];
  const pinRows: Array<typeof savedViewPins.$inferInsert> = [];
  const addView = (owner: string, list: string, name: string, query: string, visibility: "private" | "org", pin: boolean) => {
    const id = nid("viw");
    viewRows.push({ id, list, name, query, ownerId: owner, visibility, position: viewRows.filter((v) => v.ownerId === owner && v.list === list).length + 1, createdAt: when(between(10, 90)), updatedAt: when(between(1, 9)) });
    if (pin) pinRows.push({ userId: owner, viewId: id, createdAt: when(between(1, 9)) });
  };
  owners.forEach((owner, idx) => {
    addView(owner, "deals", "My open deals", `owner=${owner}&status=open`, "private", true);
    addView(owner, "tasks", "My overdue tasks", `owner=${owner}&status=overdue`, "private", idx === 0);
    addView(owner, "leads", "My leads", `owner=${owner}&status=`, "private", idx !== 0);
  });
  addView(cast.tamsin, "deals", "Closing soon", "focus=closing&status=open", "org", true);
  addView(cast.tamsin, "deals", "Needs attention", "focus=attention&status=open", "org", false);
  addView(cast.tamsin, "deals", "Won deals", "status=won", "org", false);
  addView(cast.ruth, "deals", "Lost deals", "status=lost", "org", false);
  addView(cast.ruth, "leads", "New leads to work", "status=new", "org", true);
  addView(cast.jonah, "leads", "Meetings booked", "status=discovery_booked", "org", false);
  addView(cast.tamsin, "companies", "Companies with open deals", "hasOpenDeals=true", "org", true);
  addView(cast.ruth, "companies", "UK accounts", "region=UK", "org", false);
  addView(cast.jonah, "companies", "Canadian accounts", "region=Canada", "org", false);
  addView(cast.tamsin, "contacts", "People on open deals", "hasOpenDeals=true", "org", false);
  addView(cast.jonah, "tasks", "Due today", "due=today", "org", false);

  const favouriteRows: Array<typeof favourites.$inferInsert> = [];
  owners.forEach((owner, idx) => {
    plans.filter((p) => p.spec.o === idx && p.spec.k !== "w" && p.spec.k !== "l").slice(0, 3).forEach((p, i) => favouriteRows.push({ userId: owner, recordId: p.id, position: i + 1, createdAt: when(between(2, 20)) }));
    favouriteRows.push({ userId: owner, recordId: [lkId("cmp", "oakhaven"), lkId("cmp", "lyndhurst"), lkId("cmp", "corvane")][idx]!, position: 4, createdAt: when(between(2, 20)) });
  });

  const notificationRows: Array<typeof notifications.$inferInsert> = [];
  owners.forEach((owner, idx) => {
    const mine = leadPlans.filter((l) => l.spec.o === idx || l.spec.o < 0).slice(0, 2);
    mine.forEach((l, i) => notificationRows.push({ id: nid("ntf"), userId: owner, kind: "lead", title: "New inbound lead", body: customerOf.get(l.spec.co)![1], href: `/leads/${l.id}`, readAt: i === 1 ? when(0, 8) : null, createdAt: l.created }));
    plans.filter((p) => p.spec.o === idx && p.spec.k === "n").slice(0, 2).forEach((p, i) => notificationRows.push({
      id: nid("ntf"), userId: owner, kind: "deal", title: "Deal moved to Negotiation", body: dealRows.find((d) => d.id === p.id)!.title, href: `/deals/${p.id}`, readAt: i === 1 ? when(0, 8) : null, createdAt: p.stageEntered,
    }));
    plans.filter((p) => p.spec.k === "w" && p.spec.o === idx).slice(0, 1).forEach((p) => notificationRows.push({
      id: nid("ntf"), userId: owner, kind: "deal", title: "Deal won", body: dealRows.find((d) => d.id === p.id)!.title, href: `/deals/${p.id}`, readAt: when(0, 8), createdAt: p.closedAt!,
    }));
  });

  const decisionRows: Array<typeof decisions.$inferInsert> = [];
  const decide = (p: DealPlan | null, coKey: string, scope: "deal" | "company" | "global", topics: string[], decision: string, reason: string, by: string, days: number) => {
    decisionRows.push({
      id: nid("dec"), companyId: coKey === "kestrel" ? MARKER_COMPANY : lkId("cmp", coKey), dealId: p?.id ?? null, scope, topics, decision, reason, decidedByUserId: cast.tamsin, decidedByName: by,
      decidedAt: when(days), recordedBy: cast.tamsin, createdAt: when(days),
    });
  };
  const byProject = (project: string) => plans.find((p) => p.spec.project === project)!;
  decide(byProject("mezzanine and racking"), "fenmoor", "deal", ["price", "payment_terms"], "5% volume discount on racking over $80,000, paid in two instalments", "They compared three suppliers and wanted a firmer price and staged cash flow.", "Tamsin Reed", 120);
  decide(byProject("records store shelving"), "oakhaven", "deal", ["scope", "duration"], "Install out of hours over two weekends, no weekday disruption", "The council cannot close the records room during the week.", "Tamsin Reed", 30);
  decide(null, "oakhaven", "company", ["payment_terms"], "Invoices are paid 30 days net, quoted on the public sector framework list", "Council procurement policy.", "Tamsin Reed", 95);
  decide(byProject("showroom fit-out, two sites"), "lyndhurst", "deal", ["scope", "team"], "Both showrooms fitted by the same crew, second site starts once the first is signed off", "The group wants one point of contact and a consistent finish.", "Ruth Calder", 20);
  decide(byProject("cold store shelving"), "elmsworth", "deal", ["technical"], "Stainless 316 grade on all shelving in the wash-down area", "Hygiene audit requirement.", "Ruth Calder", 18);
  decide(byProject("restaurant seating"), "garrowby", "deal", ["messaging"], "Seating finish is the hotel's brand teal, not the catalogue grey", "Brand guidelines for the refurbished dining room.", "Jonah Pell", 24);
  decide(null, "corvane", "company", ["terms"], "Pharmacy roll-out stores are fitted in batches of four, one batch a month", "Stock moves are limited by the pharmacy compliance team.", "Jonah Pell", 8);
  decide(null, "kestrel", "global", ["duration", "terms"], "Standard lead time is six weeks for racking and three for shelving; quote ten weeks over 50 bays", "Fabrication slots with the two subcontract installers.", "Tamsin Reed", 60);

  const openPlans = plans.filter((p) => p.spec.k === "q" || p.spec.k === "p" || p.spec.k === "n");
  const openTotal = openPlans.reduce((n, p) => n + p.spec.v, 0);
  const weighted = openPlans.reduce((n, p) => n + p.spec.v * (p.spec.k === "q" ? 0.3 : p.spec.k === "p" ? 0.6 : 0.8), 0);
  const forecastRows: Array<typeof forecastSnapshots.$inferInsert> = [];
  for (let w = 8; w >= 0; w -= 1) {
    const on = dateOnly(new Date(today - w * 7 * DAY));
    [0, 1].forEach((m) => {
      const scale = (0.62 + 0.045 * (8 - w)) * (m === 0 ? 1 : 0.7);
      forecastRows.push({
        id: nid("fsn"), snapshotOn: on, forecastMonth: dateOnly(monthStart(m)).slice(0, 7), currency: "USD", openCentimes: BigInt(Math.round(openTotal * scale)) * 100n,
        standardCentimes: BigInt(Math.round(weighted * scale * 0.55)) * 100n, claudeCentimes: BigInt(Math.round(weighted * scale * 0.6)) * 100n, createdAt: new Date(today - w * 7 * DAY + 6 * HOUR),
      });
    });
  }

  const engagementRows: Array<typeof companyEngagement.$inferInsert> = CUSTOMERS.slice(0, 40).map(([key], i) => {
    const messages = between(3, 42);
    const inbound = Math.round(messages * (0.3 + rand() * 0.25));
    return {
      companyId: key === "kestrel" ? MARKER_COMPANY : lkId("cmp", key), messages90d: messages, inbound90d: inbound, outbound90d: messages - inbound, lastInboundAt: when(between(0, 30)),
      lastOutboundAt: when(between(0, 12)), score: Math.min(98, 20 + messages * 2 + (i % 5) * 3), computedAt: when(0, 3),
    };
  });

  const FIELDS: Array<{ entity: string; key: string; label: string; type: string; options?: string[]; inList?: boolean }> = [
    { entity: "deal", key: "product_line", label: "Product line", type: "select", options: ["Shelving", "Racking", "Seating", "Fit-out", "Mixed"], inList: true },
    { entity: "deal", key: "install_required", label: "Installation required", type: "checkbox" },
    { entity: "deal", key: "survey_date", label: "Site survey date", type: "date" },
    { entity: "deal", key: "tender_ref", label: "Tender reference", type: "text" },
    { entity: "company", key: "account_tier", label: "Account tier", type: "select", options: ["Strategic", "Key", "Standard"], inList: true },
    { entity: "company", key: "branches", label: "Branches", type: "number" },
    { entity: "contact", key: "buying_role", label: "Buying role", type: "select", options: ["Decision maker", "Procurement", "Influencer", "End user"], inList: true },
    { entity: "contact", key: "contact_method", label: "Preferred contact method", type: "select", options: ["Email", "Phone", "Teams"] },
    { entity: "lead", key: "project_size", label: "Project size (sq m)", type: "number" },
    { entity: "lead", key: "timeline", label: "Project timeline", type: "select", options: ["Within a month", "One to three months", "Three to six months", "Exploring"], inList: true },
  ];

  await db.transaction(async (tx) => {
    // Custom fields first: the values below are keyed by them.
    for (const f of FIELDS) {
      const [have] = await tx.select({ id: customFieldDefs.id }).from(customFieldDefs).where(and(eq(customFieldDefs.entity, f.entity), eq(customFieldDefs.key, f.key))).limit(1);
      if (!have) await createCustomField(tx, ownerId, { entity: f.entity, key: f.key, label: f.label, type: f.type, options: f.options, inList: f.inList });
    }
    await put(tx, companies, companyRows);
    await put(tx, contacts, personRows);
    // Who looks after each account, and who the account's people are.
    for (const [key, name] of CUSTOMERS.map((c) => [c[0], c[1]] as const)) {
      const crew = peopleOf.get(key)!;
      const ci = CUSTOMERS.findIndex((c) => c[0] === key);
      await tx.update(companies).set({ accountOwnerId: owners[ci % 3]!, primaryContactId: crew[0]!.id, decisionMakerId: crew[0]!.id }).where(eq(companies.id, key === "kestrel" ? MARKER_COMPANY : lkId("cmp", key)));
      void name;
    }
    // A partner lead and the partner it became name each other: the lead goes in first, and is told after.
    await put(tx, partnerLeads, partnerLeadRows.map((r) => ({ ...r, convertedPartnerId: null })));
    await put(tx, partners, partnerRows);
    for (const r of partnerLeadRows) if (r.convertedPartnerId) await tx.update(partnerLeads).set({ convertedPartnerId: r.convertedPartnerId }).where(eq(partnerLeads.id, r.id));
    await put(tx, products, productRows);
    await put(tx, priceLists, listRows);
    await put(tx, priceListItems, listItemRows);
    await put(tx, bundles, bundleRows);
    await put(tx, bundleItems, bundleItemRows);
    await put(tx, deals, dealRows);
    await put(tx, leads, leadRows);
    await put(tx, dealContacts, dealContactRows);
    await put(tx, proposals, proposalRows);
    await put(tx, proposalLines, lineRows);
    await put(tx, activities, actRows);
    await put(tx, auditEvents, auditRows);
    await put(tx, analyticsEvents, analyticsRows);
    await put(tx, pipelineMilestones, milestoneRows);
    await put(tx, emailMessages, emailRows);
    await put(tx, calls, callRows);
    await put(tx, tasks, taskRows);
    await put(tx, discoveryMeetings, meetingRows);
    await put(tx, partnerPayouts, payoutRows);
    await put(tx, sites, siteRows);
    await put(tx, siteContacts, siteContactRows);
    await put(tx, salesTargets, targetRows);
    await put(tx, callTargets, callTargetRows);
    await put(tx, savedViews, viewRows);
    await put(tx, savedViewPins, pinRows);
    await put(tx, favourites, favouriteRows);
    await put(tx, notifications, notificationRows);
    await put(tx, decisions, decisionRows);
    await put(tx, forecastSnapshots, forecastRows);
    await put(tx, companyEngagement, engagementRows);

    // Two quote follow-ups beside the website one, and people enrolled in both.
    await put(tx, emailTemplates, [
      { id: lkId("tpl", "quote-followup-1"), brandId: brand.id, language: "en", slug: "quote-followup-1", name: "Quote follow-up 1", subject: "Your quote from Larkmoor", bodyHtml: "<p>Hi {{firstName}},</p><p>Just checking you received our quote for {{companyName}}. Happy to walk through it.</p><p>Best regards,<br/>{{senderName}}</p>" },
      { id: lkId("tpl", "quote-followup-2"), brandId: brand.id, language: "en", slug: "quote-followup-2", name: "Quote follow-up 2", subject: "Anything we can adjust?", bodyHtml: "<p>Hi {{firstName}},</p><p>If the layout or timing needs to change, we can revise the quote quickly.</p><p>Best regards,<br/>{{senderName}}</p>" },
    ]);
    const quoteSeq = lkId("seq", "quote-followup");
    await put(tx, sequences, [{ id: quoteSeq, brandId: brand.id, slug: "quote-followup", name: "Quote follow-up", description: "Two nudges after a quote has gone out.", createdAt: when(120) }]);
    await put(tx, sequenceSteps, [0, 1].map((position) => ({ id: lkId("sst", `quote-${position}`), sequenceId: quoteSeq, position, templateSlug: `quote-followup-${position + 1}`, delayBusinessDays: position === 0 ? 3 : 5, createdAt: when(120) })));
    const [website] = await tx.select({ id: sequences.id }).from(sequences).where(eq(sequences.slug, "website-followup")).limit(1);
    const enrolments: Array<typeof sequenceEnrollments.$inferInsert> = [];
    const enrol = (sequenceId: string, contactId: string, dealId: string | null, kind: "active" | "completed" | "stopped", at: Date, step: number) =>
      enrolments.push({
        id: nid("enr"), sequenceId, contactId, dealId, status: kind, currentStep: step, nextRunAt: kind === "active" ? new Date(now + between(1, 3) * DAY) : null,
        stopReason: kind === "stopped" ? "Replied" : null, completedAt: kind === "completed" ? new Date(Math.min(at.getTime() + 9 * DAY, now - HOUR)) : null, createdAt: at,
      });
    if (website) {
      leadPlans.filter((l) => ["outreach_attempted", "contacted", "nurture", "disqualified"].includes(l.spec.status)).forEach((l, i) =>
        enrol(website.id, peopleOf.get(l.spec.co)![0]!.id, null, i % 4 === 0 ? "completed" : i % 4 === 1 ? "stopped" : "active", l.created, i % 3),
      );
    }
    plans.filter((p) => p.spec.k === "p" || p.spec.k === "n").forEach((p, i) => enrol(quoteSeq, crewOf(p).id, p.id, i % 3 === 0 ? "completed" : i % 5 === 1 ? "stopped" : "active", p.proposalAt!, i % 2));
    await put(tx, sequenceEnrollments, enrolments);

    // Last activity on the Larkmoor seed's own deals moves on with what was added to them.
    for (const [id, at] of seedLastActivity) await tx.update(deals).set({ lastActivityAt: at }).where(eq(deals.id, id));
    // Their accounts, filled in: sector, size, region, who looks after them, and the fields the teams use.
    let slot = 0;
    for (const [name, [vertical, size, where, ownerIdx, tier]] of Object.entries(EXISTING)) {
      await tx.update(companies).set({ vertical, companySize: size, location: where, accountOwnerId: owners[ownerIdx]!, customFields: { account_tier: tier, branches: 2 + (slot += 1) } })
        .where(and(eq(companies.name, name), isNull(companies.vertical)));
      await tx.update(companies).set({ website: `https://www.${slugOf(name)}.example` }).where(and(eq(companies.name, name), isNull(companies.website)));
    }
    for (const [email, title] of Object.entries(EXISTING_TITLES)) {
      await tx.update(contacts).set({ jobTitle: title, customFields: { buying_role: "decision_maker", contact_method: "email" } }).where(and(eq(contacts.email, email), isNull(contacts.jobTitle)));
    }
    for (const r of seedDeals) {
      const project = r.deal.title.slice(r.deal.title.indexOf(":") + 2);
      await tx.update(deals).set({ customFields: { product_line: lineOf(project), install_required: true }, location: "USA" }).where(and(eq(deals.id, r.deal.id), dsql`custom_fields = '{}'::jsonb`));
    }

    // Dashboards the team keeps, shared with everyone.
    const viewer = { id: ownerId, role: "admin" as const };
    for (const [template, name] of [["sales_overview", "Sales overview"], ["pipeline_health", "Pipeline health"], ["rep_performance", "Rep performance"], ["lead_sources", "Where leads come from"], ["sales_activity", "Sales activity"], ["geography", "Pipeline by region"]] as const) {
      const [have] = await tx.select({ id: dashboards.id }).from(dashboards).where(eq(dashboards.name, name)).limit(1);
      if (!have) await createDashboard(tx, viewer, { template, name, visibility: "org" });
    }
  });
  console.log(
    `  + Larkmoor's wider story: ${companyRows.length} companies, ${personRows.length} people, ${dealRows.length} deals, ${leadRows.length} leads, ${actRows.length} timeline entries, ${taskRows.length} tasks, ${proposalRows.length} quotes`,
  );
}

async function main(): Promise<void> {
  const [owner] = await db.select().from(users).where(eq(users.role, "admin")).limit(1);
  if (!owner) throw new Error("no Fennec admin; run scripts/seed-demo.ts first");
  // The demo person goes by the same name in every app (seed-demo.ts named them "Demo User" before).
  if (owner.name !== VISITOR) await db.update(users).set({ name: VISITOR }).where(eq(users.id, owner.id));

  await db.transaction((tx) => setStageConverts(tx, owner.id, "new", true));
  await setBusinessClock(owner.id);
  await ensureColleagues();
  // The worker's first pass over the seed (the tasks its rules make) is part of the history datePastWork moves.
  await waitForSeedRules();
  await datePastWork(owner.id);
  await deepenLarkmoor(owner.id);
  const done = await fileArcticCalls();
  await fileCapeCalls();
  await dateFiledWork(done);
  await dateSuiteEvents();

  if (!process.env.CORSAC_API_KEY || !process.env.CORSAC_ORIGIN) {
    console.log("  Corsac is not configured; no deal paper linked");
    return;
  }
  const listed = await waitForTemplate();
  if (!listed) {
    console.warn("  Corsac's NDA template never appeared; the deal's agreement is not linked (check: docker logs foxden-demo-corsac-1)");
    return;
  }
  const settings = await getSettings(db);
  if (settings.paperTemplates.length === 0) {
    await waitForSeedRules();
    const template = await getTemplate(listed.id);
    if (!template.ok) throw new Error(`Corsac refused template ${listed.id}: ${template.reason}`);
    const box = (label: string) => template.value.fields.find((f) => f.label === label)?.id;
    const counterparty = box("Counterparty");
    const effective = box("Effective date");
    if (!counterparty || !effective) throw new Error(`template ${listed.id} has no Counterparty or Effective date box`);
    await db.transaction(async (tx) => {
      await setSetting(tx, "paper_templates", [`nda=${listed.id}`], owner.id);
      await setSetting(
        tx,
        "paper_fields",
        [`${listed.id}.counterparty_name=${counterparty}`, `${listed.id}.effective_date=${effective}`, `${listed.id}.role.counterparty=${SIGNER_ROLE}`],
        owner.id,
      );
    });
    console.log(`  + NDA paper drawn from Corsac template ${listed.id}`);
  }

  // Each document in Corsac, on its deal: "Mutual NDA: <company>" is the NDA, "Supply agreement:
  // <company>" (or "(draft)") the closing contract.
  for (const doc of await corsacDocuments()) {
    const nda = /^Mutual NDA: (.+)$/.exec(doc.title);
    const contract = /^Supply agreement: (.+?)( \(draft\))?$/.exec(doc.title);
    const company = nda?.[1] ?? contract?.[1];
    const deal = company ? await dealFor(company) : null;
    if (!deal) continue;
    const sentAt = doc.sentAt ? new Date(doc.sentAt) : null;
    const linked = await db
      .insert(dealPapers)
      .values({
        id: `ppr_demo_${doc.id.replace(/^doc_/, "")}`,
        dealId: deal.id,
        kind: nda ? "nda" : "contract",
        status: paperStatusFor(doc.status),
        templateId: nda ? listed.id : null,
        corsacDocumentId: doc.id,
        contactId: deal.contactId,
        companyId: deal.companyId ?? deal.contactCompanyId,
        // Prepared when it went out; a draft not sent yet, when Corsac drafted it.
        preparedAt: sentAt ?? (doc.createdAt ? new Date(doc.createdAt) : new Date()),
        sentAt,
        sentBy: sentAt ? owner.id : null,
        completedAt: doc.completedAt ? new Date(doc.completedAt) : null,
      })
      .onConflictDoNothing()
      .returning({ id: dealPapers.id });
    if (linked[0]) console.log(`  + ${doc.title} on its deal (${paperStatusFor(doc.status)})`);
  }
  const papers = await db.select({ id: dealPapers.id }).from(dealPapers).where(like(dealPapers.id, "ppr_demo_%"));
  console.log(`  Larkmoor demo data ready (${papers.length} deal papers linked to Corsac)`);
}

main()
  .then(() => sql.end())
  .catch(async (err) => {
    console.error(err);
    await sql.end();
    process.exit(1);
  });
