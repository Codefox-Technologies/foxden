import { arcticDataForDisplay } from "@/lib/arctic-display";
import { clip } from "@/lib/clip";
import { z } from "zod/v3";

/**
 * The pieces the MCP tool files share: the JSON result, the clipping of long
 * timeline text, and the zod fragments several tools describe the same way.
 * Lifted out of server.ts with the tools so no tool file imports server.ts for a value.
 */

/**
 * A list tool's date range (Corwin): the records whose date falls on
 * these days, as the list's calendar lays them out. `dates` names the list's
 * date fields, its default first.
 */
export const dateRangeInput = (dates: string) => ({
  dateField: z
    .string()
    .optional()
    .describe(`Which date dateFrom and dateTo bound, as list_fields keys it: ${dates}, or a custom date field's key`),
  dateFrom: z.string().optional().describe("First day, YYYY-MM-DD, included; days are the business clock's"),
  dateTo: z.string().optional().describe("Last day, YYYY-MM-DD, included"),
});

export const DATE_RANGE_NOTE =
  " dateField with dateFrom and dateTo keeps the ones whose date falls on those days (a whole month for a calendar), " +
  "every filter still applying.";

/** A result object that reports its own refusal (`{ ok: false, error }`). */
function isRefusal(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { ok?: unknown }).ok === false;
}

/**
 * Uniform wrapper: hand structured data back as compact JSON text content.
 *
 * Compact, not pretty-printed: indentation is a third of the bytes of a nested
 * result, and a client truncates a tool result past a token budget — whitespace
 * was rows that never reached the model.
 *
 * A result shaped `{ ok: false, … }` is a refusal the tool reported rather than
 * threw (move_deal_stage, delete_lead, the paper tools, the Lusha tools…), so it
 * is flagged `isError` here, once, instead of at each of those call sites.
 */
export function jsonContent(data: unknown) {
  // Deal rows carry money as raw bigint (value_centimes). JSON.stringify throws
  // on a bigint, which broke every deal-returning tool (list_deals / get_deal /
  // deals_for_contact) with "Do not know how to serialize a BigInt". Stringify
  // bigints at the boundary, matching how the rest of the CRM serializes money.
  //
  // The `?? "ok"` is the other end of the same class of bug. `JSON.stringify`
  // returns `undefined` — not the string "undefined" — for `undefined` input,
  // and the SDK's `TextContentSchema` requires a string, so a tool wrapping a
  // `Promise<void>` service call answered `{"content":[{"type":"text"}]}` and
  // the client raised `MCP error -32602: Invalid tools/call result` AFTER the
  // write had already committed. Eight write tools did exactly that — an agent
  // updating a site, a quote line, a product or a price saw a protocol error
  // and could reasonably retry a write that had in fact succeeded. "ok" rather
  // than "null" because that is what the caller needs to know.
  const text =
    JSON.stringify(arcticDataForDisplay(data), (_k, v) => (typeof v === "bigint" ? v.toString() : v)) ?? '"ok"';
  return isRefusal(data)
    ? { content: [{ type: "text" as const, text }], isError: true as const }
    : { content: [{ type: "text" as const, text }] };
}

/** How much of a timeline entry's body and transcript a row carries. */
const TIMELINE_BODY_MAX = 1_000;

const TIMELINE_TRANSCRIPT_MAX = 300;

export function clipTimelineRow(row: unknown): unknown {
  if (typeof row !== "object" || row === null) return row;
  const r = row as Record<string, unknown>;
  return { ...r, body: clip(r.body, TIMELINE_BODY_MAX), transcript: clip(r.transcript, TIMELINE_TRANSCRIPT_MAX) };
}

/**
 * A meeting or call list without each row's `transcript` and `notes` — the two
 * fields that are most of its bytes, and that a model choosing a row does not
 * need. `hasTranscript` keeps the one fact worth knowing about the dropped text.
 * Accepts `{ rows, … }` (what the services return) or a bare array.
 */
export function withoutLongText(result: unknown): unknown {
  const strip = (row: unknown) => {
    if (typeof row !== "object" || row === null) return row;
    const { transcript, notes: _notes, ...rest } = row as Record<string, unknown>;
    return { ...rest, hasTranscript: transcript != null && transcript !== "" };
  };
  if (Array.isArray(result)) return result.map(strip);
  if (typeof result === "object" && result !== null && Array.isArray((result as { rows?: unknown }).rows)) {
    const r = result as { rows: unknown[] };
    return { ...r, rows: r.rows.map(strip) };
  }
  return result;
}

/** How a touch's side is decided (`touchSide`), said once for every tool that splits by it. */
export const OUTREACH_SIDE_RULE =
  "Each outbound call, sent email and logged LinkedIn message is counted on the side its person stood on WHEN IT WAS MADE: pipeline if they were on an opportunity then (open, won or lost: its primary contact, attached to it, converted into it, or the touch is filed on it), or one of their leads was at a stage on the pipeline side (list_lead_stages' pipeline; out of the box the meeting-booked, meeting-held and converted stages), or had a meeting booked, or was parked after a no-show; outreach if they had a lead at any other stage; unattributed with nobody matched (a call is matched on the person's mobile, direct line, HQ line or company number, as relink_calls says), or a person with no lead and no opportunity yet (in totals only). A lead's stage then comes from its audited moves (a move marked a mistake, or undone within a minute, does not count).";

/** What every connected count, connect rate and talk time means (`connectedCallSql`), said once for every tool that reports one. */
export const CONNECTED_CALL_RULE =
  "A connected (answered) call is a conversation, the rule that moves a lead to Contacted: an outcome whose role is connected or meeting (list_picklists call_outcome; out of the box call_connected, meeting_booked and the Discovery outcomes qualified_opportunity, disqualified, nurture and no_next_step_ghosted), or connected_call_seconds (list_settings; default 30) or more of talk where no outcome, or only the phone system's pickup (call_connected nobody chose: the dialler's pickup, or a disposition such as Answered), decided it. A shorter pickup is not one. An outcome a person set (update_call, a call logged by hand) wins both ways: No answer takes back the Contacted move that call's pickup made when nothing else is a conversation.";

/**
 * A call outcome and a partner kind are keys of the instance's option lists
 * since migration 0175 (Decision 5): an admin adds them, so a tool takes
 * any key and the service refuses one the list does not offer. A new schema per
 * use, as `customFields` below, so none is written out as a $ref.
 */
export const CALL_OUTCOME_KEY = () => z.string().min(1).max(40).describe("A call outcome key, from list_picklists call_outcome");

export const PARTNER_KIND_KEY = () =>
  z.string().min(1).max(40).describe("A partner kind key, from list_picklists partner_kind (a kind whose role is earns introduces business and earns referrals)");

/** A list's own-field filter (K2): what its address takes as cf.<key>, by the field's key. */
export const CUSTOM_FIELD_FILTER = () =>
  z
    .record(z.string().max(80), z.string().max(200))
    .optional()
    .describe(
      "Their own fields, as the list filters by them: {key: value}, keys from list_fields. A dropdown option (its value or label), " +
        "true or false, a linked record's id, a currency (USD), USD:1000 (that many whole units or more) or USD:1000..5000, " +
        "a number or a range such as 10..20, a day or a range such as 2026-01-01..2026-03-31 (either end may be blank), " +
        "text a text field contains, or - for not set. A key or value the field cannot take is refused",
    );

/**
 * `customFields` on the record writes (Corwin): values for the record
 * type's own fields, by key, checked by the one rule the record page uses
 * (modules/custom-fields/values.ts). A new schema per tool, since a shared
 * instance can be written out as a $ref to the first.
 */
export const customFieldsInput = () =>
  z
    .record(
      z.string().max(40),
      z.union([
        z.string().max(5000),
        z.number(),
        z.boolean(),
        z.array(z.string().max(60)).max(20),
        // A money field's amount and currency (Corwin); amountCentimes is what a read returns.
        z
          .object({ amount: z.string().max(40).optional(), amountCentimes: z.string().max(20).optional(), currency: z.string().length(3).optional() })
          .strict(),
        z.null(),
      ]),
    )
    .optional()
    .describe(
      "Values for this record type's own fields, by key: list_fields lists them (builtin false) with each type and a " +
        "dropdown's options. Send text, a number, a date as YYYY-MM-DD, true or false, an option's value or label (a " +
        "list of them for a multiselect). Money is { amount: \"12 500.50\", currency: \"USD\" } or \"12 500.50 USD\", " +
        "in one of the field's currencies (no currency is the workspace default); reads return { amountCentimes, currency }. " +
        "A relation (a link to a record) takes the id of one record of its target type, or its exact name. " +
        'null or "" clears one. A value that does not fit is refused and nothing is saved',
    );

// The reporting tools' look-back window and calendar period.
export const periodDays = z
  .number()
  .int()
  .min(1)
  .max(365)
  .optional()
  .describe("Look-back window in days (default 90), from midnight on the business clock that many days ago to now");
// Calendar periods (Bastian's PRD, section 6): two business dates
// that win over periodDays. `to` is inclusive, so a month is its first and
// last day.
export const periodFrom = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .describe("First day of the period, YYYY-MM-DD on the business clock, from its midnight; wins over periodDays");
export const periodTo = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .describe(
    "Last day of the period, YYYY-MM-DD on the business clock, INCLUSIVE (the period runs to the midnight after it); omit to run to now",
  );
