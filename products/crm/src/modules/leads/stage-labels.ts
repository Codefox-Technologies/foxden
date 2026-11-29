import { humanizeOption } from "./constants";
import { SHIPPED_STAGE_KEYS, STAGE_KEY } from "./stage-roles";

/**
 * What this instance calls each stage of its lead funnel.
 *
 * The funnel's SHAPE is still Codefox's (eight stages, in this order, with
 * discovery in the middle), and making that configurable is a different and
 * much larger change (a table, a foreign key, and a rule that a slug can never
 * be renamed, because `audit_events.after->>'status'` is JSON that no migration
 * can reach and three reports match on it). What is configurable here is the
 * WORDS, which is the half a client actually asks for first: a reseller whose
 * middle step is a site survey should not be reading "Discovery booked" on
 * every lead, in the filter, on the stepper, in the funnel chips, in their CSV
 * export and in their partner portal.
 *
 * Deliberately a label map rather than a rename: the slug is what is stored, so
 * every report, every historical audit row and every CSV a client has already
 * downloaded keeps meaning what it meant. Changing a label is a display
 * decision and can be undone; changing a slug would be retroactive data loss
 * with no error message.
 */
export const LEAD_STAGES = SHIPPED_STAGE_KEYS;

/**
 * The out-of-the-box word for a stage whose slug does not say it: the two
 * meeting stages keep `discovery_booked` and `discovery_completed`, because
 * the slug is what audit rows and reports match on, and read the neutral words
 * a fresh install writes (scripts/bootstrap.mjs;). Every instance holds
 * its own words as rows of the lead stage list (migration 0143, label NOT
 * NULL), so one that says "Discovery booked" keeps saying it. A Map, not an
 * object: a slug read back from an audit row is any string, and
 * `{}["constructor"]` is a function.
 */
const DEFAULT_WORDS = new Map<string, string>([
  [STAGE_KEY.meeting_booked, "Meeting booked"],
  [STAGE_KEY.meeting_held, "Meeting held"],
]);

/** A stage's default word: the one above, else the slug in words. */
export function defaultStageLabel(slug: string): string {
  return DEFAULT_WORDS.get(slug) ?? humanizeOption(slug);
}

/**
 * `["discovery_booked=Site survey booked"]` — a LIST of pairs, not a map.
 *
 * The shape is the wire shape on purpose. `app_settings` stores one text
 * column, `list_settings` reports a `type` an agent is meant to send, and the
 * registry's `default` is reported straight from the entry's fallback. A map
 * made those three disagree: the tool answered `type: "string"` with
 * `default: {}`, which is a shape nothing accepts. `hidden_columns` already had
 * this right — a flat `string[]` of `"<list>.<column>"` — and this is the same
 * problem with the same answer.
 */
export type LeadStageLabels = readonly string[];

/**
 * `"discovery_booked=Site survey booked, discovery_completed=Survey done"`.
 *
 * Pairs rather than a positional list, so a client who renames one stage is not
 * silently re-labelling the other five, and so the format survives a stage
 * being added to the enum later.
 */
export function parseStageLabels(raw: unknown, refuse: (message: string) => never): string[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const entry = part.trim();
    if (!entry) continue;
    const eq = entry.indexOf("=");
    if (eq < 0) {
      refuse(`“${entry}” is not a stage label; write it as stage=Label, e.g. discovery_booked=Site survey booked.`);
    }
    const slug = entry.slice(0, eq).trim();
    const label = entry.slice(eq + 1).trim();
    // Any key a stage can have: an admin's own stage is renamed under its key too. The
    // write checks the key against the list (`setSetting`); a read must never drop every word for one.
    if (!/^[a-z0-9][a-z0-9_]{0,39}$/.test(slug)) {
      refuse(`“${slug}” is not one of the lead stages: list_lead_stages names them, e.g. ${LEAD_STAGES.join(", ")}.`);
    }
    if (!label) refuse(`Give ${slug} a label, or leave it out to keep the default.`);
    if (label.length > 40) refuse(`“${label}” is too long for a stage label; keep it under 40 characters.`);
    if (seen.has(slug)) continue;
    seen.add(slug);
    labels.push(`${slug}=${label}`);
  }
  return labels;
}

export function serializeStageLabels(labels: LeadStageLabels): string {
  return labels.join(",");
}

/**
 * The word for a stage on this instance.
 *
 * The fallback chain is the same one the configurable dropdowns use: what the
 * workspace configured, else the message catalogue, else the slug humanised —
 * so an instance that has never opened the settings screen reads exactly as it
 * did before this file existed, and a stage with no catalogue entry never
 * renders `leads.statuses.site_survey` at a user.
 */
export function stageLabel(
  labels: LeadStageLabels,
  slug: string,
  fromCatalogue?: (slug: string) => string,
): string {
  const prefix = `${slug}=`;
  const configured = labels.find((entry) => entry.startsWith(prefix));
  if (configured) return configured.slice(prefix.length);
  const translated = fromCatalogue?.(slug);
  // next-intl renders a missing key as the key path; that is never a label.
  if (translated && !translated.includes(".")) return translated;
  return defaultStageLabel(slug);
}

/** What was configured for this stage, or "" — for a form field's default. */
export function configuredStageLabel(labels: LeadStageLabels, slug: string): string {
  const prefix = `${slug}=`;
  return labels.find((entry) => entry.startsWith(prefix))?.slice(prefix.length) ?? "";
}
