/**
 * Client-safe: no database here. These three carry a role (the start and the two ends, which only Convert
 * and Disqualify write) and are never moved or archived, so this is a lookup: migration 0175 wrote these
 * pairs. Every other status is a working one that an admin renames, orders, archives or adds.
 */
export const PARTNER_LEAD_STATUS_KEY = { start: "new", converted: "converted", disqualified: "disqualified" } as const;

const ENDS: ReadonlySet<string> = new Set([PARTNER_LEAD_STATUS_KEY.converted, PARTNER_LEAD_STATUS_KEY.disqualified]);

export const isPartnerLeadWorkingStage = (status: string) => !ENDS.has(status);

/** Active ones only, in the list's order. */
export const workingStatuses = <T extends { key: string; active: boolean }>(items: readonly T[]): T[] =>
  items.filter((i) => i.active && isPartnerLeadWorkingStage(i.key));

export const partnerLeadStageTone = (s: string) =>
  s === PARTNER_LEAD_STATUS_KEY.converted ? "green" : s === PARTNER_LEAD_STATUS_KEY.disqualified ? "gray" : s === PARTNER_LEAD_STATUS_KEY.start ? "blue" : "teal";
