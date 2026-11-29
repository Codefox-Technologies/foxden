/**
 * The brain's daily report over MCP (product owner):
 *
 * - `brain_report`: read. What the brain did in a window of time, for a manager and for an agent a manager chose
 *   (lib/brain/report-readers.ts): counts, codes, times, the names of spaces and of companies with no space yet.
 *   Never a page's title or text, a call's title, a person's name or an address (lib/brain/report.ts says why each
 *   field may be held by a reader of no space). An agent that was not chosen is refused with what to ask for.
 * - `grant_brain_report`: a manager, acting as a person, chooses an agent to read it, or removes one, as Settings,
 *   Brain's Daily report does. An agent never makes that choice, for itself or for another agent. Audited, once per
 *   key.
 */
import { eq } from "drizzle-orm";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { brainReport, REPORT_HOURS_DEFAULT, REPORT_HOURS_MAX, type ReportSpace, type ReportWaitingKind } from "@/lib/brain/report";
import { readsReport, REPORT_ASK, REPORT_REACH, ReportReaderRefused, reportReaders, setReportReader } from "@/lib/brain/report-readers";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { ADMIN_ONLY, appUrl, iso, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, oncePerKey, refuse, viewerOf, WRITE, type Tool } from "./answer";

const HOUR_MS = 3_600_000;

const spaceAnswer = (s: ReportSpace | null) => (s ? { name: s.name, slug: s.slug, path: s.path } : null);
const waitingAnswer = (w: ReportWaitingKind) => ({ count: w.count, oldest_at: w.oldestAt ? iso(w.oldestAt) : null, oldest_days: w.oldestDays });

export const brainReportTool: Tool = {
  def: {
    name: "brain_report",
    title: "Read the brain's daily report",
    description:
      "Read only. What the brain did on its own in a window of time, as facts to post where a team looks each morning: for a manager, and for an agent a manager chose under Settings, Brain, Daily report (any other agent is refused, with what to ask for). " +
      `The window is the last ${REPORT_HOURS_DEFAULT} hours unless you send hours (1 to ${REPORT_HOURS_MAX}) or since (an ISO time, at most seven days back). ` +
      "calls.filed: each call's page the brain wrote in the window, with its space (name, slug, path), page_id, path, url, at, unmatched (true in the space for calls with no company, calls.unmatched_space), outside_attendees (true when someone from outside the organisation was on the call, false when nobody was: as Arctic marked the people invited, or true for a call filed in a company's space where Arctic named nobody, a phone call among them; null only for a call with no calendar invitation, so nobody named, that matched no company), updated (its page was there before the window), proposed (true only while it is a proposed page still waiting for a person: then page_id is null, path is its review, and it is one of waiting_for_a_person.proposed_pages) and accepted_from_proposal (it was a proposed page and a person accepted it: page_id and path are the page it became). A call whose proposed page was declined, withdrawn or replaced is no filed call: it is left out, and calls.proposals_closed counts those decided in the window. " +
      "calls.waiting: the calls waiting unfiled, by reason, each with its count, what they wait for (words), what would place them (would_place) and, where a company has no space yet, the companies' names as Fennec gave them. " +
      "runs: total, by_part (how many of each part's runs are done, stopped, failed or running) and trouble (the runs that failed or stopped, grouped by part, space and reason, each with its count, last_at, reason, ai_failure, words and needs_look, false for a stop that needs nobody). " +
      "parts: each part's name, whether it is on, and changed_at, when it was last switched on or off (null if never). ai: mode, reachable, off_words. " +
      "waiting_for_a_person: how many suggestions, proposed pages, gardener's suggestions and follow-up drafts wait across the organisation's shared spaces, with the oldest of each (oldest_at, oldest_days). " +
      "It carries no page's title or text, no call's title, no person's name and no address; a space is named whether or not you can open it, and a path opens only for someone who may. base_url is this install's address, for the paths.",
    inputSchema: {
      type: "object",
      properties: {
        hours: { type: "integer", minimum: 1, maximum: REPORT_HOURS_MAX, description: `The window, in hours back from now (default ${REPORT_HOURS_DEFAULT}, at most ${REPORT_HOURS_MAX}).` },
        since: { type: "string", description: "The window's start as an ISO 8601 time, at most seven days back, instead of hours." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const viewer = viewerOf(ctx);
    const db = getDb();
    if (!(await readsReport(db, viewer))) {
      if (ctx.user.kind === "agent") return refuse("forbidden", "This agent has not been chosen to read the brain's daily report.", {}, { fix: REPORT_ASK, who: "admins" });
      return refuse("forbidden", "Only a manager reads the brain's daily report, or an agent a manager chose for it.", {}, { fix: "Ask a manager for what you need to know, or to choose an agent to post it where you can read it (Settings, Brain, Daily report).", who: "admins" });
    }
    const now = new Date();
    if (args.hours !== undefined && args.since !== undefined) return refuse("invalid-argument", "Send hours or since, not both.");
    let since: Date;
    if (args.since !== undefined) {
      const at = typeof args.since === "string" ? new Date(args.since) : null;
      if (!at || Number.isNaN(at.getTime())) return refuse("invalid-argument", "since is an ISO 8601 time, such as 2026-11-16T08:30:00Z.");
      if (at.getTime() >= now.getTime()) return refuse("invalid-argument", "since is a time in the past.");
      if (now.getTime() - at.getTime() > REPORT_HOURS_MAX * HOUR_MS) return refuse("invalid-argument", `since is at most seven days back (${REPORT_HOURS_MAX} hours).`);
      since = at;
    } else {
      if (args.hours !== undefined && (typeof args.hours !== "number" || !Number.isInteger(args.hours) || args.hours < 1 || args.hours > REPORT_HOURS_MAX)) {
        return refuse("invalid-argument", `hours is a whole number from 1 to ${REPORT_HOURS_MAX}.`);
      }
      since = new Date(now.getTime() - ((args.hours as number | undefined) ?? REPORT_HOURS_DEFAULT) * HOUR_MS);
    }
    const r = await brainReport(db, viewer, { since, now });
    return json({
      window: { since: iso(r.since), until: iso(r.until), hours: r.hours },
      calls: {
        filed: r.calls.filed.map((c) => ({ space: spaceAnswer(c.space), page_id: c.pageId, path: c.path, url: c.path ? appUrl(c.path) : null, at: iso(c.at), unmatched: c.unmatched, outside_attendees: c.outsideAttendees, updated: c.updated, proposed: c.proposed, accepted_from_proposal: c.acceptedFromProposal })),
        filed_truncated: r.calls.filedTruncated,
        proposals_closed: r.calls.proposalsClosed,
        unmatched_space: spaceAnswer(r.calls.unmatchedSpace),
        waiting: r.calls.waiting.map((w) => ({ reason: w.reason, count: w.count, words: w.words, would_place: w.wouldPlace, companies: w.companies })),
        waiting_total: r.calls.waitingTotal,
      },
      runs: {
        total: r.runs.total,
        by_part: r.runs.byPart,
        trouble: r.runs.trouble.map((t) => ({ capability: t.capability, name: t.name, status: t.status, space: spaceAnswer(t.space), reason: t.reason, ai_failure: t.aiFailure, words: t.words, needs_look: t.needsLook, count: t.count, last_at: iso(t.lastAt) })),
        trouble_truncated: r.runs.troubleTruncated,
      },
      parts: r.parts.map((p) => ({ capability: p.capability, name: p.name, on: p.on, changed_at: p.changedAt ? iso(p.changedAt) : null })),
      ai: { mode: r.ai.mode, reachable: r.ai.reachable, off_words: r.ai.offWords },
      waiting_for_a_person: {
        suggestions: waitingAnswer(r.waiting.suggestions),
        proposed_pages: waitingAnswer(r.waiting.proposedPages),
        gardener_suggestions: waitingAnswer(r.waiting.gardenerSuggestions),
        followup_drafts: waitingAnswer(r.waiting.followupDrafts),
        path: r.waiting.path,
      },
      paths: { brain: r.paths.brain, run_log: r.paths.runLog },
      base_url: appUrl(""),
    });
  },
};

/** Why `grant_brain_report` never takes an agent's word. */
export const REPORT_BY_A_PERSON =
  "Choosing which agent reads the brain's daily report is a manager's choice, made as a person: an agent cannot make it, for itself or for another agent.";

export const grantBrainReportTool: Tool = {
  def: {
    name: "grant_brain_report",
    title: "Choose an agent to read the brain's daily report",
    description:
      "For a manager, acting as a person: choose an agent that may read brain_report (grant true, the default), or remove one (grant false), as Settings, Brain's Daily report does. " +
      "The agent is an active agent of the organisation, by its user id (describe_brain names the brain's own; People lists them all). " +
      `It gives the report and nothing else. ${REPORT_REACH} ` +
      "An agent calling this is refused: it never gives the report to itself or to another agent. Answers the agents chosen now (readers). Audited, once per idempotency key.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "The agent's user id (usr_...)." },
        grant: { type: "boolean", description: "true (the default) lets it read the report; false removes it, from its next call." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["agent_id", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.kind === "agent") return refuse("forbidden", REPORT_BY_A_PERSON, {}, { fix: "A manager chooses the agent under Settings, Brain, Daily report.", who: "admins" });
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager chooses which agents read the brain's daily report.");
    if (typeof args.agent_id !== "string" || !args.agent_id.trim()) return refuse("invalid-argument", "agent_id is the agent's user id.");
    if (args.grant !== undefined && typeof args.grant !== "boolean") return refuse("invalid-argument", "grant is true or false.");
    const [agentId, on] = [args.agent_id.trim(), args.grant !== false];
    const viewer = viewerOf(ctx);
    const db = getDb();
    try {
      // An organisation's change is in no space: its receipt is kept against the manager's personal space (set_brain's).
      const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, viewer.id));
      const personal = await ensurePersonalSpace(db, { id: viewer.id, organisationId: viewer.organisationId, email: me!.email });
      const done = await oncePerKey(viewer, key, personal, ["grant_brain_report", agentId, on], (tx) => setReportReader(tx, viewer, agentId, on));
      if (!done.ok) return KEY_REUSED();
      const readers = await reportReaders(db, viewer.organisationId);
      return json({ readers: readers.map((r) => ({ user_id: r.userId, name: r.name, active: r.active, granted_at: iso(r.grantedAt) })), reach: REPORT_REACH, replayed: done.replayed });
    } catch (e) {
      if (e instanceof ReportReaderRefused) return refuse("refused", e.message, {}, { fix: null, who: /Only a manager/.test(e.message) ? "admins" : "you" });
      throw e;
    }
  },
};
