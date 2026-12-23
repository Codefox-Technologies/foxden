import type { SUITE_EVENT_SUBSCRIBERS } from "@codefox/shared/contracts/suite-event-subscribers.ts";

/**
 * One row per event of the suite's catalogue that a board has a moment for. `<source>.<event>` is also the
 * channel the event is kept under (lib/inbound/receive.ts). The rows must be the types Sechura's entry in
 * `SUITE_EVENT_SUBSCRIBERS` lists. Pure data: nothing here reaches the database or the network.
 */

export const SUITE_SOURCES = ["fennec", "corsac", "arctic", "pampas", "culpeo", "cape"] as const;
export type SuiteSource = (typeof SUITE_SOURCES)[number];

export const SOURCE_NAMES: Record<SuiteSource, string> = {
  fennec: "Customers", corsac: "Signatures", arctic: "Meetings", pampas: "Forms", culpeo: "Support", cape: "Phone",
};

/** By the key a run reads. */
export interface MomentFilter {
  key: string;
  label: string;
  /** Free text when absent. */
  choices?: Array<{ value: string | boolean; label: string }>;
  /** As the list's first choice: "any stage". */
  any: string;
}

export interface SuiteMoment {
  /** The catalogue type it is heard from, one Sechura may ask Admin for. */
  type: (typeof SUITE_EVENT_SUBSCRIBERS)["sechura"]["types"][number];
  source: SuiteSource;
  /** The trigger's `event`: the type without its product. */
  event: string;
  label: string;
  /** A run reads it as `{{trigger.id}}` too. */
  about: string;
  /** What a record made from the event links back to. Absent for a record with no page the suite graph names. */
  record?: { app: "fennec" | "recall" | "corsac"; type: string; what: string };
  filters?: MomentFilter[];
}

export const SUITE_MOMENTS: readonly SuiteMoment[] = [
  {
    type: "fennec.deal.stage_changed", source: "fennec", event: "deal.stage_changed", label: "a deal moves stage in Customers", about: "dealId",
    record: { app: "fennec", type: "deal", what: "a deal in Customers" },
    // Named by ID: the event carries ids only.
    filters: [{ key: "to_stage_id", label: "to the stage with ID", any: "any stage" }],
  },
  {
    // The deal's client, value and owner are read from Fennec as the event arrives (./receive.ts).
    type: "fennec.deal.won", source: "fennec", event: "deal.won", label: "a deal is won in Customers", about: "dealId",
    record: { app: "fennec", type: "deal", what: "a deal in Customers" },
  },
  { type: "fennec.lead.created", source: "fennec", event: "lead.created", label: "a lead is created in Customers", about: "leadId" },
  {
    type: "arctic.meeting.ended", source: "arctic", event: "meeting.ended", label: "a meeting ends", about: "meetingId",
    record: { app: "recall", type: "meeting", what: "a meeting" },
    filters: [{ key: "notes_ready", label: "with its notes", any: "ready or not", choices: [{ value: true, label: "ready" }] }],
  },
  {
    type: "arctic.meeting.booked", source: "arctic", event: "meeting.booked", label: "a meeting is booked", about: "meetingId",
    record: { app: "recall", type: "meeting", what: "a meeting" },
  },
  {
    type: "arctic.meeting.moved", source: "arctic", event: "meeting.moved", label: "a booked meeting moves", about: "meetingId",
    record: { app: "recall", type: "meeting", what: "a meeting" },
  },
  {
    type: "arctic.meeting.cancelled", source: "arctic", event: "meeting.cancelled", label: "a booked meeting is cancelled", about: "meetingId",
    record: { app: "recall", type: "meeting", what: "a meeting" },
  },
  {
    type: "corsac.document.completed", source: "corsac", event: "document.completed", label: "a document is signed by everyone", about: "documentId",
    record: { app: "corsac", type: "document", what: "a document in Signatures" },
  },
  { type: "cape.call.ended", source: "cape", event: "call.ended", label: "a customer call ends", about: "callId" },
  { type: "cape.call.wrapped", source: "cape", event: "call.wrapped", label: "a call is wrapped up", about: "callId" },
];

/** Undefined for an event no app sends yet: such a trigger never starts a run. */
export function momentFor(source: unknown, event: unknown): SuiteMoment | undefined {
  return SUITE_MOMENTS.find((m) => m.source === source && m.event === event);
}

/** Undefined for a type Sechura has no moment for. */
export function momentOfType(type: string): SuiteMoment | undefined {
  return SUITE_MOMENTS.find((m) => m.type === type);
}

/** What an event's `only` filter says, after the moment's words: " to the stage with ID stg_won". */
export function onlyWords(moment: SuiteMoment | undefined, only: Record<string, unknown> | undefined): string {
  return Object.entries(only ?? {}).map(([key, value]) => {
    const f = moment?.filters?.find((x) => x.key === key);
    const choice = f?.choices?.find((c) => c.value === value);
    return f ? ` ${f.label} ${choice ? choice.label : String(value)}` : `, only when ${key.replace(/_/g, " ")} is ${String(value)}`;
  }).join("");
}
