import { expect, it } from "vitest";
import type { MonthFigures } from "@codefox/shared/contracts/month.ts";
import type { AppMirror } from "@/modules/mirror/service";
import { companyMonth, monthValue, monthWords, tallyWords } from "./month";

const NOW = new Date("2026-12-23T09:00:00Z");
const mirror = (app: string, figures: MonthFigures | null, over: Partial<AppMirror> = {}) =>
  ({ id: app, mirror: { app, status: "ok", month: figures && { month: "2026-12", figures }, ...over } }) as unknown as Parameters<typeof companyMonth>[0][number];
const won = { now: { count: 3, worth: [{ currency: "USD", value: 3_040_000 }, { currency: "EUR", value: 200_000 }] }, last: { sameDay: { count: 1, worth: [{ currency: "USD", value: 90_000 }] }, whole: { count: 2 } } };

it("never adds two currencies, and says a tally with no amount as a count", () => {
  expect(tallyWords("deals_won", won.now)).toBe("US$30,400 and €2,000 from 3 deals");
  expect(tallyWords("deals_won", { count: 1 })).toBe("1 deal");
  expect(monthValue("deals_won", won.last.sameDay)).toEqual({ value: "US$900", unit: "from 1 deal" });
});

it("shows the amounts to an Owner alone", () => {
  const products = [mirror("fennec", { deals_won: won, pipeline_open: { now: won.now } })];
  expect(companyMonth(products, { money: true, now: NOW }).soFar[0]!.now).toEqual(won.now);
  const read = companyMonth(products, { money: false, now: NOW });
  expect(JSON.stringify(read)).not.toMatch(/worth|USD|EUR/);
  expect([read.soFar[0]!.now, read.soFar[0]!.last, read.open[0]!.now]).toEqual([{ count: 3 }, { sameDay: { count: 1 }, whole: { count: 2 } }, { count: 3 }]);
});

it("says unknown, never nought, for a product that is down, says nothing or is still in another month, and leaves out one not installed", () => {
  const unknown = [
    mirror("corsac", { out_for_signature: { now: { count: 4 } } }, { status: "unreachable" }),
    mirror("corsac", null),
    mirror("corsac", null, { month: { month: "2026-11", figures: { out_for_signature: { now: { count: 4 } } } } }),
  ];
  for (const product of unknown) expect(companyMonth([product], { money: true, now: NOW })).toMatchObject({ soFar: [], open: [{ id: "out_for_signature", now: null }] });
});

it("names the same day of last month, or its end when it had fewer days", () => {
  expect(monthWords("2026-12", NOW)).toEqual({ name: "December", sameDay: "by 23 November", whole: "all of November" });
  expect(monthWords("2026-03", new Date("2026-03-31T12:00:00Z")).sameDay).toBe("by 28 February");
  expect(monthWords("2027-01", new Date("2027-01-02T12:00:00Z")).sameDay).toBe("by 2 December");
});
