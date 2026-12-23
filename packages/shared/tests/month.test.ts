import { expect, it } from "vitest";
import { mirrorAnswer, mirrorOf } from "../src/contracts/mirror.ts";
import { monthBlock, monthFigure, monthSpans, parseMonthBlock, sharedCount, type MonthFigures, type MonthSpans } from "../src/contracts/month.ts";

const SECRET = "feed-secret-0123456789abcdef-0123456789";
const NOW = Date.parse("2026-12-23T09:00:00Z");
const mirror = (month?: (spans: MonthSpans) => Promise<MonthFigures>) =>
  mirrorAnswer(mirrorOf({ app: "corsac", feedSecret: SECRET, env: {}, cursor: () => null, enforcement: () => null, now: () => NOW, users: async () => [{ id: "usr_1", role: "admin" }], month }));

it("compares the same stretch of last month, across a year and out of a longer month", () => {
  expect(monthSpans(new Date(NOW))).toEqual({ month: "2026-12", start: "2026-12-01T00:00:00.000Z", lastStart: "2026-11-01T00:00:00.000Z", lastSameDay: "2026-11-23T09:00:00.000Z" });
  expect(monthSpans(new Date("2027-01-02T00:00:00Z"))).toMatchObject({ lastStart: "2026-12-01T00:00:00.000Z", lastSameDay: "2026-12-02T00:00:00.000Z" });
  expect(monthSpans(new Date("2026-03-31T12:00:00Z")).lastSameDay).toBe("2026-03-01T00:00:00.000Z");
});

it("rides in the mirror, and a count that fails never costs the rest of the answer", async () => {
  const body = await mirror(async ({ month }) => ({ out_for_signature: { now: { count: Number(month.slice(5)) } } }));
  expect(parseMonthBlock(body.month)).toEqual({ month: "2026-12", figures: { out_for_signature: { now: { count: 12 } } } });
  for (const broken of [undefined, () => Promise.reject(new Error("down")), () => { throw new Error("down"); }]) {
    const answer = await mirror(broken);
    expect(answer).toMatchObject({ users: 1 });
    expect(answer).not.toHaveProperty("month");
  }
});

it("gives up on a slow count instead of making Admin wait", async () => {
  expect(await monthBlock(() => new Promise(() => {}), new Date(NOW), 10)).toBeUndefined();
});

it("counts once however many ask, even past the one that gave up, and again after a minute or a failure", async () => {
  let [asked, at] = [0, NOW];
  let finish: (figures: MonthFigures) => void = () => {};
  const slow = sharedCount(() => { asked += 1; return new Promise((resolve) => { finish = resolve; }); }, () => at);
  expect(await Promise.all([monthBlock(slow, new Date(NOW), 10), monthBlock(slow, new Date(NOW), 10)])).toEqual([undefined, undefined]);
  expect(asked).toBe(1);
  finish({ work_late: { now: { count: 3 } } });
  expect(await monthBlock(slow, new Date(NOW))).toEqual({ month: "2026-12", figures: { work_late: { now: { count: 3 } } } });
  expect(asked).toBe(1);
  at += 61_000;
  void slow(monthSpans(new Date(at)));
  await Promise.resolve();
  expect(asked).toBe(2);

  let tries = 0;
  const failing = sharedCount(() => { tries += 1; return Promise.reject(new Error("down")); });
  await monthBlock(failing, new Date(NOW));
  await monthBlock(failing, new Date(NOW));
  expect(tries).toBe(2);
});

it("keeps currencies apart, largest first, and adds the counts", () => {
  const none = { sameDay: 0, whole: 0, sameDayValue: null, wholeValue: null };
  expect(monthFigure([{ currency: "EUR", now: 1, nowValue: "200000", ...none }, { currency: "USD", now: 2, nowValue: "3040000", ...none }]).now)
    .toEqual({ count: 3, worth: [{ currency: "USD", value: 3_040_000 }, { currency: "EUR", value: 200_000 }] });
});

it("leaves out what does not read, never as nought", () => {
  const good = { now: { count: 1 }, last: { sameDay: { count: 0 }, whole: { count: 2 } } };
  const read = parseMonthBlock({ month: "2026-12", figures: {
    deals_won: good,
    pipeline_open: { now: { count: 1, worth: [{ currency: "<b>", value: 1 }] } },
    conversations_opened: { now: { count: 1 }, last: { sameDay: { count: 1 } } },
    work_late: { now: { count: -1 } },
    sign_ups: { now: { count: "4" } },
    made_up: good,
  } });
  expect(read).toEqual({ month: "2026-12", figures: { deals_won: good } });
  for (const bad of [null, [], { month: "2026-13", figures: {} }, { month: "2026-12" }]) expect(parseMonthBlock(bad)).toBeNull();
});
