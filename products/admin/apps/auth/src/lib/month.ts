import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { MonthFigureId, MonthTally, Worth } from "@codefox/shared/contracts/month.ts";
import { monthSpans } from "@codefox/shared/contracts/month.ts";
import { productName, type WorkspaceProduct } from "./workspace-products";

/**
 * The company's month on Home: what each product's mirror counts (`contracts/month.ts`), this month beside last, and
 * what stands open now. Nothing is kept here. A product that did not answer, or answered without its figure, is
 * unknown and said to be: never nought.
 */

const FIGURES: readonly { id: MonthFigureId; app: AppId; label: string; one: string; many: string; when: "month" | "now" }[] = [
  { id: "deals_won", app: "fennec", label: "Deals won", one: "deal", many: "deals", when: "month" },
  { id: "conversations_opened", app: "communications", label: "Conversations opened", one: "conversation", many: "conversations", when: "month" },
  { id: "sign_ups", app: "growth", label: "Confirmed sign-ups", one: "sign-up", many: "sign-ups", when: "month" },
  { id: "pipeline_open", app: "fennec", label: "Open pipeline", one: "deal", many: "deals", when: "now" },
  { id: "conversations_waiting", app: "communications", label: "Waiting for a reply", one: "conversation", many: "conversations", when: "now" },
  { id: "out_for_signature", app: "corsac", label: "Out for signature", one: "document", many: "documents", when: "now" },
  { id: "work_late", app: "sechura", label: "Past their deadline", one: "item", many: "items", when: "now" },
];

export interface CompanyFigure {
  id: MonthFigureId;
  label: string;
  /** The product it comes from, by its full name. */
  product: string;
  /** Null when the product did not say. */
  now: MonthTally | null;
  last: { sameDay: MonthTally; whole: MonthTally } | null;
}

export interface CompanyMonth {
  /** "2026-12", a UTC month. */
  month: string;
  /** What happened this month, beside last month. */
  soFar: CompanyFigure[];
  /** What stands open now. */
  open: CompanyFigure[];
}

/**
 * The figures of the installed products. `money` is whether the reader may see amounts: Fennec shows the whole
 * company's only to people who see the team, so in Admin they are the Owners', and anybody else reads the counts.
 */
export function companyMonth(products: readonly Pick<WorkspaceProduct, "id" | "mirror">[], opts: { money: boolean; now?: Date }): CompanyMonth {
  const { month } = monthSpans(opts.now ?? new Date());
  const shown = (tally: MonthTally): MonthTally => (opts.money ? tally : { count: tally.count });
  const rows = FIGURES.flatMap((row) => {
    const product = products.find(({ id }) => id === row.app);
    if (!product) return [];
    const block = product.mirror?.status === "ok" ? product.mirror.month : null;
    // Around midnight on the first, a product may still be in the other month: that is no figure for this one.
    const figure = block?.month === month ? block.figures[row.id] : undefined;
    const complete = figure && (row.when === "now" || figure.last) ? figure : null;
    return [{
      when: row.when,
      figure: {
        id: row.id, label: row.label, product: productName(row.app),
        now: complete ? shown(complete.now) : null,
        last: complete?.last ? { sameDay: shown(complete.last.sameDay), whole: shown(complete.last.whole) } : null,
      },
    }];
  });
  const of = (when: "month" | "now") => rows.filter((row) => row.when === when).map((row) => row.figure);
  return { month, soFar: of("month"), open: of("now") };
}

/** "deals", in the figure's own words. */
function monthUnit(id: MonthFigureId, count: number): string {
  const row = FIGURES.find((figure) => figure.id === id)!;
  return count === 1 ? row.one : row.many;
}

/** "US$30,400 and €2,000", in whole units: two currencies are named side by side, never added. */
function amounts(worth: readonly Worth[]): string {
  const amount = ({ currency, value }: Worth) => new Intl.NumberFormat("en-GB", { style: "currency", currency, maximumFractionDigits: 0 }).format(value / 100);
  return new Intl.ListFormat("en-GB").format(worth.map(amount));
}

/** A tally as a figure draws it: the amounts where there are any, else the count. */
export function monthValue(id: MonthFigureId, tally: MonthTally): { value: string; unit: string } {
  const [count, unit] = [tally.count.toLocaleString("en-GB"), monthUnit(id, tally.count)];
  return tally.worth?.length ? { value: amounts(tally.worth), unit: `from ${count} ${unit}` } : { value: count, unit };
}

/** The month's name, and what last month's two figures are called beside it: "by 23 November", "all of November". */
export function monthWords(month: string, now: Date = new Date()): { name: string; sameDay: string; whole: string } {
  const [year, index] = month.split("-").map(Number) as [number, number];
  const nameOf = (date: Date) => new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(date);
  const last = nameOf(new Date(Date.UTC(year, index - 2, 1)));
  const day = Math.min(now.getUTCDate(), new Date(Date.UTC(year, index - 1, 0)).getUTCDate());
  return { name: nameOf(new Date(Date.UTC(year, index - 1, 1))), sameDay: `by ${day} ${last}`, whole: `all of ${last}` };
}

/** A tally in words: "US$30,400 and €2,000 from 3 deals", or "3 deals" where nothing carries an amount. */
export function tallyWords(id: MonthFigureId, tally: MonthTally): string {
  const { value, unit } = monthValue(id, tally);
  return `${value} ${unit}`;
}
