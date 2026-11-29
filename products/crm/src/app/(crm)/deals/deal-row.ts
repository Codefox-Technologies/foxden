import type { ReactNode } from "react";
import { formatCentimes, sumByCurrency } from "@/common/money";
import { byCurrency, weightedCentimes, DEAL_GROUPS, type AttentionReason, type DealGroupBy } from "@/modules/deals/board-focus";

/** One opportunity as the board, the table and the cards receive it from the page. */
export interface SerializedDeal {
  id: string;
  title: string;
  valueCentimes: string | null;
  currency: string;
  status: "open" | "won" | "lost";
  stageId: string;
  stageName: string;
  stageSlug: string;
  stagePosition: number;
  stageIsWon: boolean;
  stageIsLost: boolean;
  /** The stage's weight, 0 to 100; null where nobody set one. */
  stageProbability: number | null;
  /** The stage's own days before a deal in it is stuck; null is the team's `deal_stuck_days`. */
  stageRottingDays: number | null;
  stageEnteredAt: string;
  /** Whole days since it entered its stage; for a closed deal, since it closed. */
  stageAgeDays: number;
  pipelineId: string;
  pipelineName: string;
  pipelineSlug: string;
  brandId: string;
  brandName: string;
  contactId: string;
  contactName: string;
  contactLanguage: string;
  contactSource: string;
  contactPhoto: string | null;
  companyId: string | null;
  companyName: string | null;
  companyLogo: string | null;
  ownerId: string | null;
  ownerName: string | null;
  ownerPhoto: string | null;
  idleDays: number;
  warmthScore: number;
  /** Its warmth band is cold, by the team's `deal_warmth_bands`. */
  cold: boolean;
  /** Its warmth band is warm, by the same. */
  warm: boolean;
  /** Its days in stage reach the team's `deal_stage_age_shown_days`, so a card shows them. */
  ageShown: boolean;
  lastActivityAt: string | null;
  expectedClose: string | null;
  createdAt: string;
  updatedAt: string;
  lostReason: string | null;
  /** The stage a lost deal was in when it was lost, where the history has it. */
  lostFrom: string | null;
  /** Why an open deal needs someone (`attentionReasons`); empty when nothing does. */
  attention: AttentionReason[];
  /** Listed with a badge and counted in the list's own totals; the summary above leaves it out. */
  testRecord: boolean;
  /** Its own fields marked "on the list" that hold a value, as a card shows them (Corwin). */
  custom: { label: string; value: string; /** `cf.<key>`, so the board's Card fields can pick it (Corwin). */ key?: string }[];
  /** Its own fields shown as table columns, by `cf.<key>`: each cell as the page drew it, editable where it fits. */
  cells?: Record<string, ReactNode>;
  /** What each of those columns sorts by: money as [currency, cents], a number, else text (a date as YYYY-MM-DD). */
  sorts?: Record<string, string | number | [string, number] | null>;
  /** Its value of the own field the board groups by, as stored ("true"/"false" on a yes/no); "" when none. */
  group?: string;
}

export type View = "board" | "table" | "cards" | "calendar";
export type GroupBy = DealGroupBy;
export const VIEWS: readonly View[] = ["board", "table", "cards", "calendar"];
export const GROUPS: readonly GroupBy[] = DEAL_GROUPS;
/** What the board groups by: a built-in grouping, or the opportunity's own dropdown or yes/no field. */
export type BoardGroup = GroupBy | `cf.${string}`;
/** A stored value as its board column's key: a yes/no box never ticked is no value, as on the other boards. */
export const groupValue = (value: unknown): string => (value === null || value === undefined || value === "" ? "" : String(value));


/**
 * The part of a title that is not the company's name: "Glenholm Controls:
 * delivery sprint" under the Glenholm Controls logo reads "Delivery sprint".
 * A title that does not start with the name, or is nothing but the name, stays whole.
 */
export function titleAfterCompany(title: string, company: string | null): string {
  if (!company || !title.toLowerCase().startsWith(company.toLowerCase())) return title;
  const rest = title.slice(company.length).replace(/^\s*[:—–|-]\s*/, "").trim();
  if (!rest || rest === title.slice(company.length).trim()) return title;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/*
 * A column's and a stage strip's money: the list's own totals, so they describe
 * the rows it shows, test records included (CLAUDE.md, test records). Only the
 * summary above the board is a report and leaves them out.
 */

/** Value per currency of the deals given. */
export const totalsOf = (rows: SerializedDeal[]): string[] =>
  sumByCurrency(rows).map(({ currency, total }) => formatCentimes(total, currency));

/** Weighted value per currency of the open deals given. */
export function weightedOf(rows: SerializedDeal[]): string[] {
  return byCurrency(
    rows
      .filter((d) => d.status === "open" && d.valueCentimes && d.stageProbability !== null)
      .map((d) => ({ currency: d.currency, value: weightedCentimes(BigInt(d.valueCentimes!), d.stageProbability!) })),
  )
    .filter((w) => w.total > 0n)
    .map(({ currency, total }) => formatCentimes(total, currency));
}
