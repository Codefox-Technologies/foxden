import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";

// Content-free measurement of a human-reviewed pilot: how often staff asked
// for a suggestion, what came back, and whether a suggestion was sent as-is,
// edited, or passed over; and, in auto inboxes, what the agent did with the
// conversations it held. No message, draft or visitor detail leaves the
// database; only counts and bounded usage figures do. The send counters are
// human sends: an agent reply carries an ai_run_id and a handoff is outgoing,
// but both are agent-authored and belong to the agent block.

type Counts = Record<string, number>;
export type PilotInboxReport = {
  inboxId: string; name: string; mode: string;
  runs: { total: number; reply: number; summary: number; byState: Counts; needsReviewByReason: Counts };
  sent: { withSuggestion: number; unchanged: number; edited: number; manualWhileSuggestionReady: number };
  usage: { attempts: number; inputTokens: number; outputTokens: number; latencyMs: { p50: number | null; max: number | null }; byOutcome: Counts };
  agent: { replies: number; handoffs: number; handoffsByReason: Counts; takeovers: number; returns: number; autoUsedToday: number };
};
export type PilotReport = { since: string; until: string; inboxes: PilotInboxReport[] };

const n = (value: unknown): number => Number(value ?? 0);

export async function pilotReport(db: Database, window: { since: Date; until?: Date }): Promise<PilotReport> {
  const sinceAt = window.since.toISOString();
  const untilAt = (window.until ?? new Date()).toISOString();
  const since = sql`${sinceAt}::timestamptz`;
  const until = sql`${untilAt}::timestamptz`;
  const runs = await db.execute(sql`
    select r.inbox_id, i.name, coalesce(p.mode, 'off') as mode, r.kind, r.state, r.reason, count(*)::int as total
    from ai_runs r join inboxes i on i.id = r.inbox_id left join ai_policies p on p.inbox_id = r.inbox_id
    where r.created_at >= ${since} and r.created_at < ${until}
    group by r.inbox_id, i.name, p.mode, r.kind, r.state, r.reason order by i.name`) as unknown as Array<{ inbox_id: string; name: string; mode: string; kind: string; state: string; reason: string | null; total: number }>;
  const sent = await db.execute(sql`
    select r.inbox_id, count(*) filter (where m.body = r.body)::int as unchanged, count(*) filter (where m.body <> r.body)::int as edited
    from messages m join ai_runs r on r.id = m.ai_run_id
    where not m.agent_authored and m.created_at >= ${since} and m.created_at < ${until} group by r.inbox_id`) as unknown as Array<{ inbox_id: string; unchanged: number; edited: number }>;
  // A ready suggestion stays ready, so it is "fresh" for one manual reply only:
  // the run must have been requested after the previous outgoing message in
  // that conversation and before this one. This is an approximation; the
  // suggestion's conversation version is not compared.
  const manual = await db.execute(sql`
    select c.inbox_id, count(*)::int as total from messages m join conversations c on c.id = m.conversation_id
    where m.kind = 'outgoing' and m.ai_run_id is null and not m.agent_authored and m.created_at >= ${since} and m.created_at < ${until}
      and exists (
        select 1 from ai_runs r where r.conversation_id = m.conversation_id and r.kind = 'reply' and r.state = 'ready' and r.created_at < m.created_at
          and r.created_at > coalesce((select max(p.created_at) from messages p where p.conversation_id = m.conversation_id and p.kind = 'outgoing' and p.created_at < m.created_at), '-infinity'::timestamptz))
    group by c.inbox_id`) as unknown as Array<{ inbox_id: string; total: number }>;
  const usage = await db.execute(sql`
    select r.inbox_id, u.outcome, count(*)::int as attempts, coalesce(sum(u.input_tokens), 0)::int as input_tokens, coalesce(sum(u.output_tokens), 0)::int as output_tokens
    from ai_usage u join ai_runs r on r.id = u.run_id
    where r.created_at >= ${since} and r.created_at < ${until} group by r.inbox_id, u.outcome`) as unknown as Array<{ inbox_id: string; outcome: string; attempts: number; input_tokens: number; output_tokens: number }>;
  const latency = await db.execute(sql`
    select r.inbox_id, percentile_cont(0.5) within group (order by u.latency_ms) as p50, max(u.latency_ms) as max
    from ai_usage u join ai_runs r on r.id = u.run_id
    where r.created_at >= ${since} and r.created_at < ${until} and u.latency_ms is not null group by r.inbox_id`) as unknown as Array<{ inbox_id: string; p50: number | string | null; max: number | null }>;
  // The agent's decisions are audit rows, not runs: a budget handoff has no run
  // at all, so an auto inbox can appear here without appearing in runs.
  const agent = await db.execute(sql`
    select c.inbox_id, i.name, coalesce(p.mode, 'off') as mode, a.action, coalesce(a.details->>'reason', '') as reason, count(*)::int as total
    from audit_events a join conversations c on c.id = a.conversation_id join inboxes i on i.id = c.inbox_id left join ai_policies p on p.inbox_id = c.inbox_id
    where a.action in ('agent_replied', 'agent_handoff', 'taken_over', 'returned_to_agent') and a.created_at >= ${since} and a.created_at < ${until}
    group by c.inbox_id, i.name, p.mode, a.action, reason`) as unknown as Array<{ inbox_id: string; name: string; mode: string; action: string; reason: string; total: number }>;
  const autoBudget = await db.execute(sql`
    select i.id as inbox_id, b.reserved from ai_daily_budgets b join inboxes i on b.scope = 'auto:' || i.id::text
    where b.day = (clock_timestamp() at time zone 'UTC')::date`) as unknown as Array<{ inbox_id: string; reserved: number }>;

  const inboxes = new Map<string, PilotInboxReport>();
  const inboxFor = (row: { inbox_id: string; name: string; mode: string }): PilotInboxReport => {
    const inbox = inboxes.get(row.inbox_id) ?? {
      inboxId: row.inbox_id, name: row.name, mode: row.mode,
      runs: { total: 0, reply: 0, summary: 0, byState: {}, needsReviewByReason: {} },
      sent: { withSuggestion: 0, unchanged: 0, edited: 0, manualWhileSuggestionReady: 0 },
      usage: { attempts: 0, inputTokens: 0, outputTokens: 0, latencyMs: { p50: null, max: null }, byOutcome: {} },
      agent: { replies: 0, handoffs: 0, handoffsByReason: {}, takeovers: 0, returns: 0, autoUsedToday: 0 },
    };
    inboxes.set(row.inbox_id, inbox);
    return inbox;
  };
  for (const row of runs) {
    const inbox = inboxFor(row);
    inbox.runs.total += row.total;
    inbox.runs[row.kind === "summary" ? "summary" : "reply"] += row.total;
    inbox.runs.byState[row.state] = (inbox.runs.byState[row.state] ?? 0) + row.total;
    if (row.state === "needs_review" && row.reason) inbox.runs.needsReviewByReason[row.reason] = (inbox.runs.needsReviewByReason[row.reason] ?? 0) + row.total;
  }
  for (const row of agent) {
    const inbox = inboxFor(row);
    if (row.action === "agent_replied") inbox.agent.replies += row.total;
    if (row.action === "taken_over") inbox.agent.takeovers += row.total;
    if (row.action === "returned_to_agent") inbox.agent.returns += row.total;
    if (row.action === "agent_handoff") {
      inbox.agent.handoffs += row.total;
      inbox.agent.handoffsByReason[row.reason] = (inbox.agent.handoffsByReason[row.reason] ?? 0) + row.total;
    }
  }
  for (const row of autoBudget) {
    const inbox = inboxes.get(row.inbox_id);
    if (inbox) inbox.agent.autoUsedToday = n(row.reserved);
  }
  for (const row of sent) {
    const inbox = inboxes.get(row.inbox_id);
    if (inbox) inbox.sent = { ...inbox.sent, withSuggestion: n(row.unchanged) + n(row.edited), unchanged: n(row.unchanged), edited: n(row.edited) };
  }
  for (const row of manual) {
    const inbox = inboxes.get(row.inbox_id);
    if (inbox) inbox.sent.manualWhileSuggestionReady = n(row.total);
  }
  for (const row of usage) {
    const inbox = inboxes.get(row.inbox_id);
    if (!inbox) continue;
    inbox.usage.attempts += n(row.attempts);
    inbox.usage.inputTokens += n(row.input_tokens);
    inbox.usage.outputTokens += n(row.output_tokens);
    inbox.usage.byOutcome[row.outcome] = (inbox.usage.byOutcome[row.outcome] ?? 0) + n(row.attempts);
  }
  for (const row of latency) {
    const inbox = inboxes.get(row.inbox_id);
    if (inbox) inbox.usage.latencyMs = { p50: row.p50 === null ? null : Math.round(Number(row.p50)), max: row.max === null ? null : n(row.max) };
  }
  return { since: sinceAt, until: untilAt, inboxes: [...inboxes.values()] };
}

const list = (counts: Counts): string => Object.entries(counts).map(([key, value]) => `${key}: ${value}`).join(", ") || "none";

export function formatPilotReport(report: PilotReport): string {
  const lines = [`Assistance pilot report · ${report.since} → ${report.until}`];
  if (report.inboxes.length === 0) lines.push("no assistance runs in this window");
  for (const inbox of report.inboxes) {
    lines.push("", `${inbox.name} · mode ${inbox.mode}`);
    lines.push(`  runs: ${inbox.runs.total} (reply ${inbox.runs.reply}, summary ${inbox.runs.summary}) · states: ${list(inbox.runs.byState)}`);
    lines.push(`  needs review by reason: ${list(inbox.runs.needsReviewByReason)}`);
    lines.push(`  sent with a suggestion: ${inbox.sent.withSuggestion} (unchanged: ${inbox.sent.unchanged}, edited: ${inbox.sent.edited}) · manual reply while a suggestion was ready: ${inbox.sent.manualWhileSuggestionReady}`);
    lines.push(`  usage: ${inbox.usage.attempts} attempts · ${inbox.usage.inputTokens} in / ${inbox.usage.outputTokens} out tokens · latency p50 ${inbox.usage.latencyMs.p50 ?? "unknown"} ms, max ${inbox.usage.latencyMs.max ?? "unknown"} ms · outcomes: ${list(inbox.usage.byOutcome)}`);
    lines.push(`  agent: replies ${inbox.agent.replies} · handoffs ${inbox.agent.handoffs} (${list(inbox.agent.handoffsByReason)}) · takeovers ${inbox.agent.takeovers} · returns ${inbox.agent.returns} · auto budget used today ${inbox.agent.autoUsedToday}`);
  }
  return lines.join("\n");
}
