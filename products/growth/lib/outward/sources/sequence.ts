import { inArray, sql } from "drizzle-orm";
import { canManage } from "@/lib/auth/require";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import type { SequenceDefinition } from "@/lib/outbound/definition";
import { sequenceSummary } from "@/lib/outbound/summary";
import { ENROL_WORDS, HELD_WORDS, SEQUENCE_COPY } from "@/lib/outbound/words";
import type { CalendarItem, OutwardSource, WaitingItem } from "../types";

const STEPS_DUE: Readonly<Record<string, (n: number) => string>> = {
  email: (n) => `${n} ${n === 1 ? "email" : "emails"}`,
  call: (n) => `${n} ${n === 1 ? "call" : "calls"}`,
  linkedin: (n) => `${n} LinkedIn`,
  whatsapp: (n) => `${n} WhatsApp`,
  task: (n) => `${n} ${n === 1 ? "task" : "tasks"}`,
};

export const sequenceSource: OutwardSource = {
  kind: "sequence",
  async waiting(dbx: DbOrTx, viewer) {
    const decide = viewer.kind !== "agent" && canManage(viewer);
    const asks = (await dbx.execute(sql`
      SELECT s.id, s.name, v.number, v.definition, v.asked_by, v.asked_at, v.ask_note, u.name AS asker,
        EXISTS (SELECT 1 FROM sequence_versions lv WHERE lv.sequence_id = s.id AND lv.state = 'live') AS started
      FROM sequence_versions v JOIN sequences s ON s.id = v.sequence_id LEFT JOIN users u ON u.id = v.asked_by
      WHERE v.state = 'waiting' AND s.state <> 'archived'
      ORDER BY v.asked_at, s.id`)) as unknown as Array<{ id: string; name: string; number: number; definition: SequenceDefinition; asked_by: string | null; asked_at: string | null; ask_note: string | null; asker: string | null; started: boolean }>;
    const askers = asks.map((a) => a.asked_by).filter((id): id is string => id !== null);
    const kinds = new Map(askers.length ? (await dbx.select({ id: users.id, kind: users.kind }).from(users).where(inArray(users.id, askers))).map((u) => [u.id, u.kind]) : []);
    const held = (await dbx.execute(sql`
      SELECT s.id, s.name, count(*)::int AS n,
        count(*) FILTER (WHERE e.held_by = 'ask')::int AS by_ask,
        count(*) FILTER (WHERE e.held_by = 'rule_change')::int AS by_rule,
        count(*) FILTER (WHERE e.held_by = 'entries_off')::int AS by_off,
        count(*) FILTER (WHERE e.held_by = 'changed')::int AS by_changed,
        min(e.created_at) AS first
      FROM enrolments e JOIN sequences s ON s.id = e.sequence_id
      WHERE e.state = 'waiting' AND s.state <> 'archived' AND e.held_by IS DISTINCT FROM 'handover'
      GROUP BY s.id, s.name ORDER BY min(e.created_at), s.id`)) as unknown as Array<{ id: string; name: string; n: number; by_ask: number; by_rule: number; by_off: number; by_changed: number; first: string }>;
    const out: WaitingItem[] = asks.map(
      (a): WaitingItem => ({
        kind: "sequence",
        id: a.id,
        title: a.name,
        detail: sequenceSummary(a.definition),
        href: `/outreach/${a.id}`,
        asks: a.started ? SEQUENCE_COPY.publish(a.number) : SEQUENCE_COPY.start,
        askedBy: a.asked_by ? { id: a.asked_by, name: a.asker ?? "An agent", agent: kinds.get(a.asked_by) === "agent" } : null,
        askedAt: a.asked_at ? new Date(a.asked_at) : new Date(),
        askedFor: null,
        note: a.ask_note,
        where: "People who are let in, one at a time, from the sequence's mailboxes",
        decide,
      }),
    );
    for (const h of held) {
      // Nobody asked for the daily-limit and rule-change rows: a rule holds them, and the card says which.
      const why = h.by_ask > 0 ? "Asked for through a tool" : h.by_rule > 0 ? "A rule changed under them" : h.by_off > 0 ? "Added by a rule or a journey while those are switched off" : h.by_changed > 0 ? "What goes to them changed since they were let in" : "Past its daily limit";
      out.push({
        kind: "sequence",
        id: `${h.id}:people`,
        title: h.name,
        detail: h.n === 1 ? "1 person waits to be let in" : `${h.n.toLocaleString("en-GB")} people wait to be let in`,
        href: `/outreach/${h.id}`,
        asks: ENROL_WORDS.letIn(h.n),
        askedBy: null,
        heldBy: h.by_ask > 0 && h.by_ask === h.n ? "a tool's ask" : h.by_rule > 0 && h.by_rule === h.n ? "a rule change" : h.by_off > 0 && h.by_off === h.n ? HELD_WORDS.entries_off! : h.by_changed > 0 && h.by_changed === h.n ? HELD_WORDS.changed! : ENROL_WORDS.dailyLimit,
        askedAt: new Date(h.first),
        askedFor: null,
        note: null,
        where: `${why}: a person lets them in, or sends them back, on the sequence's page`,
        // Letting people in is anyone's who can use Growth, never a tool's.
        decide: viewer.kind !== "agent",
        count: h.n,
      });
    }
    return out.sort((a, b) => a.askedAt.getTime() - b.askedAt.getTime());
  },

  // One item per sequence per day it has steps due, in the sequence's own zone, never movable.
  async between(dbx: DbOrTx, from: Date, to: Date) {
    const rows = (await dbx.execute(sql`
      WITH due AS (
        SELECT e.sequence_id, r.kind, r.due_at AS at
        FROM enrolment_steps r JOIN enrolments e ON e.id = r.enrolment_id
        WHERE r.state IN ('due', 'open', 'claimed') AND e.state = 'active' AND r.due_at >= ${from.toISOString()}::timestamptz AND r.due_at < ${to.toISOString()}::timestamptz
        UNION ALL
        SELECT e.sequence_id, st ->> 'kind', e.next_at
        FROM enrolments e JOIN sequence_versions v ON v.id = e.version_id
        CROSS JOIN LATERAL jsonb_array_elements(v.definition -> 'steps') st
        WHERE e.state = 'active' AND st ->> 'id' = e.step_id AND e.next_at >= ${from.toISOString()}::timestamptz AND e.next_at < ${to.toISOString()}::timestamptz
          AND NOT EXISTS (SELECT 1 FROM enrolment_steps r WHERE r.enrolment_id = e.id AND r.step_id = e.step_id)
      )
      SELECT s.id, s.name, to_char(d.at AT TIME ZONE s.time_zone, 'YYYY-MM-DD') AS day, d.kind, min(d.at) AS first, count(*)::int AS n
      FROM due d JOIN sequences s ON s.id = d.sequence_id
      WHERE s.state <> 'archived'
      GROUP BY s.id, s.name, day, d.kind
      ORDER BY day, s.name, s.id`)) as unknown as Array<{ id: string; name: string; day: string; kind: string; first: string; n: number }>;
    const items = new Map<string, CalendarItem & { counts: Array<[string, number]> }>();
    for (const r of rows) {
      const key = `${r.id}:${r.day}`;
      const at = new Date(r.first);
      const item = items.get(key) ?? { kind: "sequence" as const, id: key, title: r.name, at, state: "scheduled", words: "", tone: "info" as const, href: `/outreach/${r.id}`, where: "From the sequence's mailboxes, in each person's own window", movable: false, counts: [] };
      if (at.getTime() < item.at.getTime()) item.at = at;
      item.counts.push([r.kind, r.n]);
      items.set(key, item);
    }
    return [...items.values()].map(({ counts, ...item }) => ({ ...item, words: counts.map(([kind, n]) => STEPS_DUE[kind]?.(n) ?? `${n} ${n === 1 ? "step" : "steps"}`).join(", ") }));
  },

  async counts(dbx: DbOrTx, viewer) {
    const [row] = (await dbx.execute(sql`
      SELECT (SELECT count(*)::int FROM sequence_versions v JOIN sequences s ON s.id = v.sequence_id WHERE v.state = 'waiting' AND s.state <> 'archived') AS asks,
        (SELECT count(DISTINCT e.sequence_id)::int FROM enrolments e JOIN sequences s ON s.id = e.sequence_id WHERE e.state = 'waiting' AND s.state <> 'archived' AND e.held_by IS DISTINCT FROM 'handover') AS held`)) as unknown as Array<{ asks: number; held: number }>;
    const n = (row?.asks ?? 0) + (row?.held ?? 0);
    // A start or a publish is a manager's to let go.
    return { waiting: n, decide: viewer.kind === "agent" ? 0 : (canManage(viewer) ? (row?.asks ?? 0) : 0) + (row?.held ?? 0) };
  },
};
