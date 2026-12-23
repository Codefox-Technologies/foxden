import { placeName } from "@codefox/shared/apps/places.ts";
import { SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { TODAY_DONE_PRODUCTS, todayOrder, type Today, type TodayItem, type TodayProduct, type TodayRow } from "@codefox/shared/contracts/today.ts";

/** A product that did not answer is named, so its silence is never read as an empty day. */

/** Null when it did not answer. */
export interface TodayRead {
  app: TodayProduct;
  origin: string;
  answer: { items: TodayItem[]; more: number } | null;
}

export const placeOfApp = (app: string) => placeName(app, SUITE_APPS.find((one) => one.id === app)?.name ?? app);

/** The page of a place that lists what a person has to do, where its front page is something else. */
const WORK_AT: Partial<Record<TodayProduct, string>> = { fennec: "/tasks", communications: "/inbox", cape: "/worklist", corsac: "/documents" };

export function gatherToday(reads: readonly TodayRead[], zone: string): Today {
  const all = reads
    .flatMap(({ app, origin, answer }) => (answer?.items ?? []).map((item) => ({ app, origin, item, order: todayOrder(item, zone) })))
    .sort((a, b) => a.order - b.order);
  // One thing two products both list is shown once, where it is due soonest.
  const listedIn = new Map<string, string>();
  const once = all.filter(({ app, item }) => {
    if (!item.of) return true;
    const first = listedIn.get(item.of) ?? app;
    listedIn.set(item.of, first);
    return first === app;
  });
  // Ticking one of two would leave the other for the next look, so a thing is ticked only where every place that
  // lists it can.
  const canTick = ({ app, item }: { app: string; item: TodayItem }) => !!item.can?.includes("done") && TODAY_DONE_PRODUCTS.some((one) => one === app);
  const held = new Set(all.flatMap((one) => (one.item.of && !canTick(one) ? [one.item.of] : [])));
  const rows = (keep: (item: TodayItem) => boolean): TodayRow[] =>
    once.filter(({ item }) => keep(item)).map(({ app, origin, item }) => ({
      id: `${app}:${item.id}`, title: item.title, detail: item.detail, at: item.at, due: item.due, since: item.since, overdue: item.overdue,
      place: placeOfApp(app), href: `${origin}${item.href}`,
      tick: canTick({ app, item }) && !(item.of && held.has(item.of)),
    }));
  return {
    meetings: rows((item) => item.at !== null),
    due: [...rows((item) => item.at === null && item.overdue), ...rows((item) => item.at === null && !item.overdue)],
    more: reads.flatMap(({ app, origin, answer }) => (answer?.more ? [{ place: placeOfApp(app), count: answer.more, href: `${origin}${WORK_AT[app as TodayProduct] ?? ""}` }] : [])),
    silent: reads.filter(({ answer }) => !answer).map(({ app }) => placeOfApp(app)),
  };
}
