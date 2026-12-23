import { createHash } from "node:crypto";
import { GROWTH_TIMELINE_MAX_EVENTS, type GrowthOutreachEvent } from "@codefox/shared/contracts/growth-fennec.ts";
import { sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { askFennec, tellFennec, type FennecTrouble } from "@/lib/fennec/client";
import { contactsChanged } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { linked } from "@/lib/fennec/state";
import { STOP_REASON_WORDS } from "./words";

/**
 * Each is read from the row that already says it happened and sent once by its ref; `outreach_fennec_told` keeps what
 * Fennec took. Only to a Fennec whose contacts answer lists the kinds: an older one would refuse the batch whole.
 * Nothing is written into a send, a reply's read or a stop, so the timeline never holds them up.
 */

/** Housekeeping must keep the ledger past this. */
export const TIMELINE_LOOK_BACK_DAYS = 30;
const LOOK_BACK = `${TIMELINE_LOOK_BACK_DAYS} days`;
const MAX_BATCHES = 10;

/** Null while it cannot be asked. Kept ten minutes. */
let takes: { at: number; yes: boolean } | null = null;
async function fennecTakesOutreach(): Promise<boolean | null> {
  if (takes && Date.now() - takes.at < 10 * 60_000) return takes.yes;
  const asked = await askFennec(contactsChanged, { ids: ["timeline-kinds-check"] });
  if (!asked.ok) return null;
  takes = { at: Date.now(), yes: (asked.data.timelineKinds ?? []).includes("outreach_sent") };
  return takes.yes;
}

interface Row {
  kind: GrowthOutreachEvent["kind"];
  ref: string;
  contact_id: string;
  at: string;
  sequence_id: string | null;
  name: string;
  sender: string | null;
  words: string | null;
  channel: "email" | "whatsapp" | null;
  /** So Fennec never writes twice an email its mailbox sync reads too. */
  message_id: string | null;
}

async function waiting(db: Db, limit: number): Promise<Row[]> {
  return (await db.execute(sql`
    WITH c AS (
      SELECT es.enrolment_id || ':' || es.step_id || ':outreach_sent' AS ref, 'outreach_sent' AS kind, ct.fennec_contact_id AS contact_id,
        coalesce(es.done_at, es.due_at) AS at, e.sequence_id, s.name, u.email AS sender, NULL::text AS words, es.kind AS channel, es.message_id
      FROM enrolment_steps es JOIN enrolments e ON e.id = es.enrolment_id JOIN sequences s ON s.id = e.sequence_id
      JOIN contacts ct ON ct.id = e.contact_id
      LEFT JOIN outreach_mailboxes m ON m.id = e.mailbox_id LEFT JOIN users u ON u.id = m.owner_id
      WHERE es.state = 'sent' AND es.kind IN ('email', 'whatsapp') AND coalesce(es.done_at, es.due_at) > now() - ${LOOK_BACK}::interval
      UNION ALL
      SELECT om.enrolment_id || ':' || om.id || ':outreach_replied', 'outreach_replied', ct.fennec_contact_id,
        om.at, e.sequence_id, s.name, u.email, NULL, 'email', om.message_id
      FROM outreach_messages om JOIN enrolments e ON e.id = om.enrolment_id JOIN sequences s ON s.id = e.sequence_id
      JOIN contacts ct ON ct.id = e.contact_id
      LEFT JOIN outreach_mailboxes m ON m.id = om.mailbox_id LEFT JOIN users u ON u.id = m.owner_id
      WHERE om.direction = 'in' AND om.kind = 'reply' AND om.at > now() - ${LOOK_BACK}::interval
      UNION ALL
      SELECT es.enrolment_id || ':' || es.step_id || ':outreach_linkedin', 'outreach_linkedin', ct.fennec_contact_id,
        es.done_at, e.sequence_id, s.name, u.email, CASE WHEN (es.outcome ->> 'connected') = 'true' THEN 'Connected' END, NULL, NULL
      FROM enrolment_steps es JOIN enrolments e ON e.id = es.enrolment_id JOIN sequences s ON s.id = e.sequence_id
      JOIN contacts ct ON ct.id = e.contact_id LEFT JOIN users u ON u.id = es.done_by
      WHERE es.kind = 'linkedin' AND es.state = 'done' AND es.done_at > now() - ${LOOK_BACK}::interval
      UNION ALL
      SELECT e.id || ':stop:outreach_stopped', 'outreach_stopped', ct.fennec_contact_id,
        e.stopped_at, e.sequence_id, s.name, NULL, e.stop_reason, NULL, NULL
      FROM enrolments e JOIN sequences s ON s.id = e.sequence_id JOIN contacts ct ON ct.id = e.contact_id
      WHERE e.state = 'stopped' AND e.stopped_at > now() - ${LOOK_BACK}::interval
      UNION ALL
      SELECT 'reason:' || r.id, 'outreach_reason', ct.fennec_contact_id,
        r.seen_at, NULL, left(r.words, 300), NULL, r.source_url, NULL, NULL
      FROM prospect_reasons r JOIN prospects p ON p.id = r.prospect_id JOIN contacts ct ON ct.id = p.contact_id
      WHERE r.created_at > now() - ${LOOK_BACK}::interval
    )
    SELECT c.* FROM c
    WHERE c.contact_id IS NOT NULL AND c.at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM outreach_fennec_told t WHERE t.ref = c.ref)
    ORDER BY c.at, c.ref
    LIMIT ${limit}`)) as unknown as Row[];
}

const STOP_WORDS = STOP_REASON_WORDS as Readonly<Record<string, string>>;

function eventOf(r: Row, base: string): GrowthOutreachEvent {
  const common = {
    contactId: r.contact_id,
    ref: r.ref,
    at: new Date(r.at).toISOString(),
    sequenceName: r.name.trim().slice(0, 300) || "A sequence",
    url: r.sequence_id ? `${base}/outreach/${encodeURIComponent(r.sequence_id)}` : `${base}/outreach`,
    senderEmail: r.sender ? r.sender.toLowerCase() : null,
  };
  switch (r.kind) {
    case "outreach_sent":
    case "outreach_replied":
      return { kind: r.kind, ...common, words: null, ...(r.channel === "whatsapp" ? { channel: "whatsapp" as const } : { channel: "email" as const, ...(r.message_id ? { messageId: r.message_id } : {}) }) };
    case "outreach_stopped":
      return { kind: r.kind, ...common, words: r.words ? (STOP_WORDS[r.words] ?? null) : null };
    case "outreach_reason":
      return { kind: r.kind, ...common, words: r.words && /^https?:\/\//i.test(r.words) ? r.words.slice(0, 500) : null };
    default:
      return { kind: r.kind, ...common, words: r.words };
  }
}

export const outreachBatchId = (refs: readonly string[]): string => `otb_${createHash("sha256").update([...refs].sort().join("\n")).digest("hex").slice(0, 40)}`;

export interface OutreachTimelineDelivered {
  state: "done" | "off" | "older_fennec" | "trouble" | "more";
  told: number;
  why?: FennecTrouble;
}

/** A refused batch is tried again the next minute. */
export async function deliverOutreachTimeline(db: Db): Promise<OutreachTimelineDelivered> {
  if (!linked()) return { state: "off", told: 0 };
  let told = 0;
  let asked: boolean | null | undefined;
  const base = env().BASE_URL.replace(/\/+$/, "");
  for (let i = 0; i < MAX_BATCHES; i++) {
    const rows = await waiting(db, GROWTH_TIMELINE_MAX_EVENTS);
    if (!rows.length) return { state: "done", told };
    asked ??= await fennecTakesOutreach();
    if (asked === false) return { state: "older_fennec", told };
    if (asked === null) return { state: "trouble", told, why: "unreachable" };
    const events = rows.map((r) => eventOf(r, base));
    const refs = events.map((e) => e.ref);
    const answer = await tellFennec({ batchId: outreachBatchId(refs), events });
    if (!answer.ok) return { state: "trouble", told, why: answer.why };
    for (const e of events) await db.execute(sql`INSERT INTO outreach_fennec_told (ref, kind) VALUES (${e.ref}, ${e.kind}) ON CONFLICT (ref) DO NOTHING`);
    told += events.length;
    if (rows.length < GROWTH_TIMELINE_MAX_EVENTS) return { state: "done", told };
  }
  return { state: "more", told };
}
