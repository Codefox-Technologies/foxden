import { humanizeOption } from "./constants";
import { SHIPPED_STAGE_KEYS, STAGE_KEY } from "./stage-roles";

/**
 * Only the words are configurable: a slug is what is stored and must never be renamed, because audit rows
 * hold it in JSON no migration can reach and reports match on it.
 */
export const LEAD_STAGES = SHIPPED_STAGE_KEYS;

/**
 * The two meeting stages, whose slugs do not say their default word; the same words a fresh install writes
 * (scripts/bootstrap.mjs). A Map, not an object: a slug read from an audit row is any string, and
 * `{}["constructor"]` is a function.
 */
const DEFAULT_WORDS = new Map<string, string>([
  [STAGE_KEY.meeting_booked, "Meeting booked"],
  [STAGE_KEY.meeting_held, "Meeting held"],
]);

/** The one above, else the slug in words. */
export function defaultStageLabel(slug: string): string {
  return DEFAULT_WORDS.get(slug) ?? humanizeOption(slug);
}

/**
 * `["discovery_booked=Site survey booked"]`: a list of pairs, not a map, because that is the shape
 * `app_settings` stores and an agent sends.
 */
export type LeadStageLabels = readonly string[];

/** Pairs rather than a positional list, so renaming one stage does not re-label the others. */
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
    // Any key a stage can have, an admin's own included. The write checks the key against the list
    // (`setSetting`); a read must never drop every word for one.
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

/** What the workspace configured, else the message catalogue, else the slug humanised. */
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

/** "" when nothing was configured: a form field's default. */
export function configuredStageLabel(labels: LeadStageLabels, slug: string): string {
  const prefix = `${slug}=`;
  return labels.find((entry) => entry.startsWith(prefix))?.slice(prefix.length) ?? "";
}
