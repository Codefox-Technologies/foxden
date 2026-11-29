/**
 * The brain's daily report (product owner): what the brain did in a
 * window of time, as facts a script can post where a team looks every morning. A manager's read, and an agent's that
 * a manager chose (./report-readers.ts); `brain_report` (lib/mcp/brain-report.ts) answers it.
 *
 * **Counts, codes, times and names of spaces. Nothing else.** It is read for the whole organisation, whatever the
 * caller may open, so every field here is one a reader of no space may hold:
 *
 * - **Never a page's title or text,** a call's title, summary or notes, a transcript, a person's name or an address.
 *   A call is its space, the address of its page (which only someone who may open that space can follow) and a time.
 * - **A space by its name and slug,** a shared space's only: a personal space is somebody's own and its slug is made
 *   from their address, so a run or a call there has no space named.
 * - **A company by the name Fennec gave it,** only for a call that waits because its company has no space yet: the
 *   name Settings, Brain already shows every manager (./listen/waiting.ts).
 * - **Whether anyone from outside was on a call** (`outsideAttendees`), a yes or a no made from the call's attendees
 *   as Arctic marked them (`brain_calls.payload`), never who: so a reader can tell a team's own call in the space for
 *   calls with no company from one a client was on.
 *
 * Bounded: runs are counted in the database, never listed one by one; calls filed and the groups of runs that failed
 * or stopped are capped (`REPORT_ROWS_MAX`), and the answer says when a cap cut it short.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { runNeedsLook } from "@/components/brain/brain-state";
import { runReasonWords } from "@/components/brain/brain-words";
import { aiStatus } from "@/lib/ai/status";
import type { AiMode } from "@/lib/ai/mode";
import { env, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { audit, BRAIN_CAPABILITIES, organisations, spaces, type BrainCapability } from "@/lib/db/schema";
import { pageProposalPath } from "@/lib/proposals/new-page";
import type { Viewer } from "@/lib/spaces/access";
import { gardenerComment } from "@/lib/waiting/garden";
import { waitingHref } from "@/lib/waiting/words";
import { waitingReasons } from "./listen/waiting";
import { AI_FAILURE_WORDS } from "./runs";
import { brainWords, listenOptions, orgSwitches, partTitle } from "./settings";

/** The window: 24 hours unless asked, and never more than seven days. */
export const REPORT_HOURS_DEFAULT = 24;
export const REPORT_HOURS_MAX = 7 * 24;
/** The most calls filed, and the most groups of runs that failed or stopped, one report lists. */
export const REPORT_ROWS_MAX = 200;

const DAY_MS = 86_400_000;

export interface ReportSpace {
  name: string;
  slug: string;
  path: string;
}

export interface ReportCall {
  /** The space its page is in now; null where that space is gone. */
  space: ReportSpace | null;
  /** The call's page, once there is one (the page an accepted proposal became, too); null while it is a proposed page waiting for a person. */
  pageId: string | null;
  /** Where to open it: the page, or the proposed page's review. Only someone who may open the space can. */
  path: string | null;
  /** When the brain last wrote it in the window. */
  at: Date;
  /** Filed in the space for calls with no company. */
  unmatched: boolean;
  /**
   * Whether anyone from outside the organisation was on it: as Arctic marked its attendees where it named any, else
   * true for a call filed in a company's space (Fennec filed someone on it under that company; a phone call from Cape
   * is placed so). Null only for a call Arctic named nobody on (no calendar invitation) that matched no company.
   */
  outsideAttendees: boolean | null;
  /** The page was there before the window: its notes were filed again, not for the first time. */
  updated: boolean;
  /** A proposed page still waiting for a person to accept it: not a page yet. Never true once it is decided. */
  proposed: boolean;
  /** It was filed as a proposed page and a person accepted it: `pageId` is the page it became. */
  acceptedFromProposal: boolean;
}

export interface ReportWaitingCalls {
  reason: string;
  count: number;
  /** What they wait for, and what would place them, in Settings, Brain's words. */
  words: string;
  wouldPlace: string;
  /** Companies Fennec named that have no space here, most calls first. */
  companies: Array<{ name: string; calls: number }>;
}

export interface ReportTrouble {
  capability: BrainCapability;
  name: string;
  status: "failed" | "stopped";
  space: ReportSpace | null;
  reason: string | null;
  aiFailure: string | null;
  words: string;
  /** Whether Settings, Brain counts it among the runs that need a look (a stop for want of nothing is not one). */
  needsLook: boolean;
  count: number;
  lastAt: Date;
}

export interface ReportWaitingKind {
  count: number;
  oldestAt: Date | null;
  oldestDays: number | null;
}

export interface BrainReport {
  since: Date;
  until: Date;
  hours: number;
  calls: {
    filed: ReportCall[];
    filedTruncated: boolean;
    /** Calls whose proposed page was declined, withdrawn or replaced in the window: no filed call, so not in `filed`. */
    proposalsClosed: number;
    unmatchedSpace: ReportSpace | null;
    waiting: ReportWaitingCalls[];
    waitingTotal: number;
  };
  runs: {
    total: number;
    byPart: Array<{ capability: BrainCapability; name: string; done: number; stopped: number; failed: number; running: number }>;
    trouble: ReportTrouble[];
    troubleTruncated: boolean;
  };
  parts: Array<{ capability: BrainCapability; name: string; on: boolean; changedAt: Date | null }>;
  ai: { mode: AiMode; reachable: boolean; offWords: string | null };
  waiting: { suggestions: ReportWaitingKind; proposedPages: ReportWaitingKind; gardenerSuggestions: ReportWaitingKind; followupDrafts: ReportWaitingKind; path: string };
  paths: { brain: string; runLog: string };
}

type Row = Record<string, unknown>;
const rows = async (db: Db, q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as Row[];
const date = (v: unknown) => (v instanceof Date ? v : new Date(String(v)));

/** A shared space as the report names it; a personal one is never named. */
const spaceOf = (name: unknown, slug: unknown, kind: unknown): ReportSpace | null =>
  typeof name === "string" && typeof slug === "string" && kind !== "personal" ? { name, slug, path: `/s/${slug}` } : null;

/**
 * When each part was last switched on or off for the organisation: read from its `brain.switch` audit rows in order
 * (each row says the part and whether it was on after the change), starting from what a part with no switch is
 * (`brain_on_by_default`). Null for a part nobody ever switched.
 */
async function switchedAt(db: Db, organisationId: string): Promise<Partial<Record<BrainCapability, Date>>> {
  const [org] = await db.select({ on: organisations.brainOnByDefault }).from(organisations).where(eq(organisations.id, organisationId));
  const changes = await db
    .select({ detail: audit.detail, at: audit.createdAt })
    .from(audit)
    .where(and(eq(audit.organisationId, organisationId), eq(audit.action, "brain.switch")))
    .orderBy(asc(audit.createdAt), asc(audit.id));
  const was = new Map<string, boolean>();
  const out: Partial<Record<BrainCapability, Date>> = {};
  for (const c of changes) {
    const capability = c.detail.capability;
    if (typeof capability !== "string" || typeof c.detail.on !== "boolean") continue;
    if ((was.get(capability) ?? org?.on === true) !== c.detail.on) out[capability as BrainCapability] = c.at;
    was.set(capability, c.detail.on);
  }
  return out;
}

export async function brainReport(db: Db, viewer: Viewer, opts: { since: Date; now?: Date; env?: Env }): Promise<BrainReport> {
  const org = viewer.organisationId;
  const until = opts.now ?? new Date();
  const since = opts.since;
  const [from, to] = [since.toISOString(), until.toISOString()];
  const e = opts.env ?? env();
  const words = await brainWords(db, org);
  const switches = await orgSwitches(db, org);

  // Calls filed: what a call notes run wrote on a call's own page in the window (never the calls folder, which is no
  // call's page), one line per call and space, where the page is now. A call filed as a proposed page is read as that
  // proposal stands now (`page_proposals.status`; `brain_call_pages` keeps the proposal's id after a person decides):
  // accepted, it is the page it became; still open, it waits; declined, withdrawn or replaced, it is no filed call.
  const filedRows = await rows(
    db,
    sql`
    WITH f AS (
      SELECT cp.meeting_id, cp.space_id, cp.page_proposal_id, cp.company_id,
             coalesce(cp.page_id, pp.page_id) AS page_id,
             cp.page_id IS NULL AND pp.status = 'accepted' AS accepted,
             cp.page_id IS NULL AND pp.status = 'open' AS proposed,
             pp.created_at AS proposed_at,
             max(i.created_at) AS at
        FROM brain_items i
        JOIN brain_runs r ON r.id = i.run_id AND r.capability = 'listen'
        JOIN brain_call_pages cp ON cp.organisation_id = i.organisation_id
         AND ((i.page_id IS NOT NULL AND cp.page_id = i.page_id) OR (i.kind = 'page-proposal' AND cp.page_proposal_id = i.proposal_id))
        LEFT JOIN page_proposals pp ON pp.organisation_id = cp.organisation_id AND pp.id = cp.page_proposal_id AND cp.page_id IS NULL
       WHERE i.organisation_id = ${org} AND i.kind IN ('version', 'page-proposal', 'proposal')
         AND i.created_at >= ${from}::timestamptz AND i.created_at < ${to}::timestamptz
         AND (cp.page_id IS NOT NULL OR pp.status = 'open' OR (pp.status = 'accepted' AND pp.page_id IS NOT NULL))
       GROUP BY cp.meeting_id, cp.space_id, cp.page_id, cp.page_proposal_id, cp.company_id, pp.page_id, pp.status, pp.created_at
       ORDER BY at, cp.meeting_id, cp.space_id
       LIMIT ${REPORT_ROWS_MAX + 1}
    )
    SELECT f.page_id, f.page_proposal_id, f.company_id, f.at, f.proposed, f.accepted, s.name, s.slug, s.kind,
           coalesce(f.proposed_at, pg.created_at) < ${from}::timestamptz AS updated,
           (SELECT bool_or(coalesce((a ->> 'external')::boolean, false))
              FROM brain_calls c, jsonb_array_elements(CASE WHEN jsonb_typeof(c.payload -> 'attendees') = 'array' THEN c.payload -> 'attendees' ELSE '[]'::jsonb END) a
             WHERE c.organisation_id = ${org} AND c.meeting_id = f.meeting_id) AS outside
      FROM f
      LEFT JOIN spaces s ON s.organisation_id = ${org} AND s.id = f.space_id AND s.deleted_at IS NULL
      LEFT JOIN pages pg ON pg.organisation_id = ${org} AND pg.id = f.page_id
     ORDER BY f.at, f.meeting_id, f.space_id`,
  );
  const filed: ReportCall[] = filedRows.slice(0, REPORT_ROWS_MAX).map((r) => {
    const space = spaceOf(r.name, r.slug, r.kind);
    const pageId = typeof r.page_id === "string" ? r.page_id : null;
    return {
      space,
      pageId,
      path: pageId ? `/p/${pageId}` : space && typeof r.page_proposal_id === "string" ? pageProposalPath(space.slug, r.page_proposal_id) : null,
      at: date(r.at),
      unmatched: r.company_id === null,
      // Arctic's mark on each attendee where it named any; else a call filed in a company's space had someone Fennec
      // files under that company on it (a phone call from Cape is placed so, by its contact).
      outsideAttendees: typeof r.outside === "boolean" ? r.outside : r.company_id !== null ? true : null,
      updated: r.updated === true,
      proposed: r.proposed === true,
      acceptedFromProposal: r.accepted === true,
    };
  });
  // Calls whose proposed page a person declined, or that was withdrawn or replaced, in the window: counted, never listed.
  const [closed] = await rows(
    db,
    sql`
    SELECT count(*)::int AS n
      FROM brain_call_pages cp
      JOIN page_proposals pp ON pp.organisation_id = cp.organisation_id AND pp.id = cp.page_proposal_id
     WHERE cp.organisation_id = ${org} AND cp.page_id IS NULL AND pp.status IN ('rejected', 'withdrawn', 'superseded')
       AND coalesce(pp.decided_at, pp.updated_at) >= ${from}::timestamptz AND coalesce(pp.decided_at, pp.updated_at) < ${to}::timestamptz`,
  );

  const listen = listenOptions(switches.listen.options);
  const [unmatched] = listen.unmatchedSpaceId
    ? await db.select({ name: spaces.name, slug: spaces.slug, kind: spaces.kind }).from(spaces).where(and(eq(spaces.organisationId, org), eq(spaces.id, listen.unmatchedSpaceId), sql`${spaces.deletedAt} IS NULL`))
    : [];

  // Calls waiting unfiled, with the product's own reasons and words. Of what would place them only the companies with
  // no space are passed on, by name; a space the brain may not file in is never named here.
  const reasons = await waitingReasons(db, viewer, words);
  const waiting: ReportWaitingCalls[] = reasons.map((r) => ({ reason: r.reason, count: r.count, words: r.waitsFor, wouldPlace: r.wouldPlace, companies: r.fix.companies.map((c) => ({ name: c.name, calls: c.calls })) }));

  // Runs, counted: how each part's runs ended, and the ones that failed or stopped by part, space and reason.
  const ended = await rows(db, sql`SELECT capability, status, count(*)::int AS n FROM brain_runs WHERE organisation_id = ${org} AND started_at >= ${from}::timestamptz AND started_at < ${to}::timestamptz GROUP BY capability, status`);
  const byPart = BRAIN_CAPABILITIES.map((capability) => {
    const n = (status: string) => Number(ended.find((r) => r.capability === capability && r.status === status)?.n ?? 0);
    return { capability, name: partTitle(capability, words), done: n("done"), stopped: n("stopped"), failed: n("failed"), running: n("running") };
  });
  const troubleRows = await rows(
    db,
    sql`
    SELECT r.capability, r.status, r.reason, r.ai_failure, s.name, s.slug, s.kind, count(*)::int AS n, max(r.started_at) AS last_at
      FROM brain_runs r
      LEFT JOIN spaces s ON s.organisation_id = r.organisation_id AND s.id = r.space_id AND s.deleted_at IS NULL
     WHERE r.organisation_id = ${org} AND r.status IN ('failed', 'stopped')
       AND r.started_at >= ${from}::timestamptz AND r.started_at < ${to}::timestamptz
     GROUP BY r.capability, r.status, r.reason, r.ai_failure, s.id, s.name, s.slug, s.kind
     ORDER BY last_at DESC
     LIMIT ${REPORT_ROWS_MAX + 1}`,
  );
  const trouble: ReportTrouble[] = troubleRows.slice(0, REPORT_ROWS_MAX).map((r) => {
    const capability = r.capability as BrainCapability;
    const [reason, aiFailure] = [typeof r.reason === "string" ? r.reason : null, typeof r.ai_failure === "string" ? r.ai_failure : null];
    const lastAt = date(r.last_at);
    return {
      capability,
      name: partTitle(capability, words),
      status: r.status as "failed" | "stopped",
      space: spaceOf(r.name, r.slug, r.kind),
      reason,
      aiFailure,
      words: runReasonWords(reason, aiFailure, AI_FAILURE_WORDS) ?? "no reason was recorded",
      needsLook: runNeedsLook({ status: String(r.status), reason, aiFailure, startedAt: lastAt }, until),
      count: Number(r.n),
      lastAt,
    };
  });

  const changed = await switchedAt(db, org);
  const ai = aiStatus(e);

  // What waits for a person, across the organisation's shared spaces: counts and the oldest of each, never which.
  const open = sql`sp.kind <> 'personal' AND sp.deleted_at IS NULL AND sp.archived_at IS NULL`;
  const waits = await rows(
    db,
    sql`
    SELECT 'suggestion' AS kind, count(*)::int AS n, min(p.created_at) AS oldest
      FROM proposals p
      JOIN pages pg ON pg.organisation_id = p.organisation_id AND pg.id = p.page_id
      JOIN spaces sp ON sp.organisation_id = pg.organisation_id AND sp.id = pg.space_id
     WHERE p.organisation_id = ${org} AND p.status = 'open' AND pg.trashed_at IS NULL AND pg.kind = 'doc' AND ${open}
       AND EXISTS (SELECT 1 FROM proposal_changes c WHERE c.proposal_id = p.id AND c.decision IS NULL)
    UNION ALL
    SELECT 'page', count(*)::int, min(pp.created_at)
      FROM page_proposals pp JOIN spaces sp ON sp.organisation_id = pp.organisation_id AND sp.id = pp.space_id
     WHERE pp.organisation_id = ${org} AND pp.status = 'open' AND ${open}
    UNION ALL
    SELECT 'gardener', count(DISTINCT t.id)::int, min(t.created_at)
      FROM comment_threads t
      JOIN comments k ON k.thread_id = t.id
      JOIN pages pg ON pg.organisation_id = t.organisation_id AND pg.id = t.page_id
      JOIN spaces sp ON sp.organisation_id = pg.organisation_id AND sp.id = pg.space_id
     WHERE t.organisation_id = ${org} AND t.resolved_at IS NULL AND k.deleted_at IS NULL AND ${gardenerComment("k")}
       AND pg.trashed_at IS NULL AND ${open}
    UNION ALL
    SELECT 'draft', count(*)::int, min(f.created_at) FROM brain_followups f WHERE f.organisation_id = ${org} AND f.state = 'draft'`,
  );
  const kind = (k: string): ReportWaitingKind => {
    const r = waits.find((w) => w.kind === k);
    const oldestAt = r?.oldest ? date(r.oldest) : null;
    return { count: Number(r?.n ?? 0), oldestAt, oldestDays: oldestAt ? Math.max(0, Math.floor((until.getTime() - oldestAt.getTime()) / DAY_MS)) : null };
  };

  return {
    since,
    until,
    hours: Math.round(((until.getTime() - since.getTime()) / 3_600_000) * 100) / 100,
    calls: {
      filed,
      filedTruncated: filedRows.length > REPORT_ROWS_MAX,
      proposalsClosed: Number(closed?.n ?? 0),
      unmatchedSpace: unmatched ? spaceOf(unmatched.name, unmatched.slug, unmatched.kind) : null,
      waiting,
      waitingTotal: waiting.reduce((t, r) => t + r.count, 0),
    },
    runs: { total: ended.reduce((t, r) => t + Number(r.n), 0), byPart, trouble, troubleTruncated: troubleRows.length > REPORT_ROWS_MAX },
    parts: BRAIN_CAPABILITIES.map((capability) => ({ capability, name: partTitle(capability, words), on: switches[capability].on, changedAt: changed[capability] ?? null })),
    ai: { mode: ai.mode, reachable: ai.mode !== "off", offWords: ai.offWords },
    waiting: { suggestions: kind("suggestion"), proposedPages: kind("page"), gardenerSuggestions: kind("gardener"), followupDrafts: kind("draft"), path: waitingHref() },
    paths: { brain: "/settings/brain", runLog: "/settings/brain#brain-runs" },
  };
}
