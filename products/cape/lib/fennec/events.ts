import {
  buildCallAnalyzed,
  buildCallCompleted,
  buildCallDeleted,
  type CallAnalyzed,
  type CallCompleted,
  type CallDeleted,
  type CapeCallResult,
  type RefusedClient,
  type FileRef,
} from "@codefox/shared/contracts/events.ts";
import type { OutcomeFlags } from "@/lib/campaigns/types";
import { OUTCOME_LABELS, type Outcome } from "@/lib/outbound/outcomes";
import type { TranscriptChannel } from "@/lib/db/schema/ai";
import { categoryOf } from "./category";
import type { FennecLink } from "./settings-types";

/**
 * Plan 06 §3: the three events, from a call's facts (`./facts.ts` reads them) — pure, so the golden fixtures both
 * products read pin exactly what Cape builds (`events.test.ts`). Only `@codefox/shared`'s builders make the bytes (one
 * zod definition at both ends), and they refuse while the link is off.
 */
export type CallRow = {
  id: string; tenant_id: string; client_id: string; direction: "inbound" | "outbound"; outcome: string | null; started_at: Date; closed_at: Date | null;
  number_id: string | null; owner_email: string | null; caller_e164: string | null; caller_class: string | null; line_e164: string | null;
  att_source: string | null; att_source_ref: string | null; att_answered_at: Date | null; att_result: string | null; campaign_id: string | null;
  campaign_name: string | null; worklist_kind: "voicemail" | "missed" | null;
  wr_outcome: string | null; wr_label: string | null; wr_flags: OutcomeFlags | null; wr_note: string | null;
  /** The call's client, when a no said on the call is that client's alone (`./refusals.ts`). */
  refused_client?: RefusedClient | null;
  seg_id: string | null; seg_key: string | null; seg_sha: string | null;
};

const seconds = (ms: number) => Math.max(0, Math.round(ms / 1000));
const iso = (d: Date | string) => new Date(d).toISOString();

/** How an outbound call ended, in the contract's words. */
function outboundResult(row: CallRow): CapeCallResult {
  if (row.att_result === "answered" || row.att_answered_at) return "answered";
  switch (row.att_result ?? row.outcome) {
    case "busy": return "busy";
    case "no-answer": return "no-answer";
    case "cancelled-by-us": return "cancelled";
    default: return "failed";
  }
}

/** The event from the call's facts — pure, so the golden fixture pins it (`events.test.ts`). */
export function completedFromRow(row: CallRow, f: { agents: { joinedAt: Date | null; talkMs: number | null; holdMs: number | null }[];
  recording: FileRef | null; internal: boolean; fennecContactId: string | null }, input: { link: FennecLink; now: Date }): CallCompleted {
  const closed = row.closed_at!;
  const joins = f.agents.map(a => a.joinedAt).filter((d): d is Date => d !== null).map(d => new Date(d).getTime());
  const result: CapeCallResult = row.direction === "outbound" ? outboundResult(row)
    : joins.length ? "answered" : row.worklist_kind === "voicemail" ? "voicemail" : "missed";
  const answered = result !== "answered" ? null
    : row.direction === "outbound" ? (row.att_answered_at ? new Date(row.att_answered_at).getTime() : null) : Math.min(...joins);
  const started = new Date(row.started_at).getTime(), ended = new Date(closed).getTime();
  const talkMs = f.agents.reduce((n, a) => n + (a.talkMs ?? 0), 0);
  const holdMs = f.agents.reduce((n, a) => n + (a.holdMs ?? 0), 0);
  const flags = row.wr_flags;
  return buildCallCompleted({
    linkEnabled: input.link.enabled,
    internal: f.internal,
    orgId: input.link.orgId,
    interactionId: row.id,
    direction: row.direction,
    externalNumber: row.caller_class === "presented" ? row.caller_e164 : null,
    line: row.line_e164,
    agentEmail: row.owner_email,
    fennecContactId: f.fennecContactId,
    startedAt: iso(row.started_at),
    answeredAt: answered === null ? null : iso(new Date(answered)),
    endedAt: iso(closed),
    ringSec: seconds((answered ?? ended) - started),
    talkSec: seconds(talkMs),
    holdSec: seconds(holdMs),
    result,
    disposition: row.wr_outcome && flags ? { code: row.wr_outcome, label: row.wr_label ?? OUTCOME_LABELS[row.wr_outcome as Outcome] ?? row.wr_outcome,
      category: categoryOf(flags) } : null,
    refusedClient: row.refused_client ?? null,
    note: row.wr_note,
    campaign: row.campaign_id && row.campaign_name ? { id: row.campaign_id, name: row.campaign_name } : null,
    recording: f.recording,
    emittedAt: input.now.toISOString(),
  });
}

/** The transcript as lanes a person reads: each utterance in time order, said by Customer or Agent. */
export function transcriptText(channels: TranscriptChannel[] | null): string | null {
  if (!channels?.length) return null;
  const lines = channels.flatMap(c => c.utterances.map(u => ({ at: u.startMs, who: c.role === "customer" ? "Customer" : "Agent", text: u.text.trim() })))
    .filter(u => u.text).sort((a, b) => a.at - b.at);
  return lines.length ? lines.map(u => `${u.who}: ${u.text}`).join("\n") : null;
}

/** `call.analyzed` for one transcript revision: its text and, when summaries ran, the summary and follow-up. */
export function analyzedEvent(input: { link: FennecLink; id: string; interactionId: string; channels: TranscriptChannel[] | null;
  summary: string[] | null; followUp: string | null; now: Date }): CallAnalyzed {
  return buildCallAnalyzed({
    linkEnabled: input.link.enabled,
    orgId: input.link.orgId,
    analysisId: input.id,
    interactionId: input.interactionId,
    transcript: transcriptText(input.channels),
    summary: input.summary ? { tldr: input.summary.join("\n"), actionItems: input.followUp ? [input.followUp] : [], topics: [] } : null,
    emittedAt: input.now.toISOString(),
  });
}

export function deletedEvent(input: { orgId: string; interactionId: string; now: Date }): CallDeleted {
  return buildCallDeleted({ orgId: input.orgId, interactionId: input.interactionId, reason: "retention", emittedAt: input.now.toISOString() });
}
