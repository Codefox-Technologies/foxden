/**
 * A partnership lead's statuses (the configuration plan's Day 4 PR 3, PART-08):
 * an ordered option list (`option_list_items`, list `partner_lead_status`,
 * migration 0175) that an admin renames, orders, archives and adds to, beside
 * the status strip on Partnership Leads or with `set_picklist_option`.
 *
 * Three statuses carry a role: where a lead starts and its two ends, which
 * only Convert and Disqualify write. A role never moves and those three are
 * never archived, so, as `STAGE_KEY` does for lead stages, this is a lookup
 * rather than a query: migration 0175 wrote these pairs. Every other status is
 * a working one, between the start and the ends, in the list's order.
 *
 * Client-safe: no database here, so a form can import it.
 */
export const PARTNER_LEAD_STATUS_KEY = { start: "new", converted: "converted", disqualified: "disqualified" } as const;

const ENDS: ReadonlySet<string> = new Set([PARTNER_LEAD_STATUS_KEY.converted, PARTNER_LEAD_STATUS_KEY.disqualified]);

/** A lead still being worked: at the start or a status an admin added, not converted or disqualified. */
export const isPartnerLeadWorkingStage = (status: string) => !ENDS.has(status);

/** The working statuses in the list's order (active ones only): the steps of a lead's journey. */
export const workingStatuses = <T extends { key: string; active: boolean }>(items: readonly T[]): T[] =>
  items.filter((i) => i.active && isPartnerLeadWorkingStage(i.key));

/** A status's badge hue, the same on the list, the cards and the page: start blue, converted green, disqualified grey, a working one teal. */
export const partnerLeadStageTone = (s: string) =>
  s === PARTNER_LEAD_STATUS_KEY.converted ? "green" : s === PARTNER_LEAD_STATUS_KEY.disqualified ? "gray" : s === PARTNER_LEAD_STATUS_KEY.start ? "blue" : "teal";
