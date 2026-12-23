import { describe, expect, it } from "vitest";
import { agreedSubject, dayIn, readAgreedSubject, readTodayAnswer, readTodayDoneAnswer, tickSchema, TODAY_MAX, todayAnswer, todayAskSchema, type TodayEntry } from "../src/contracts/today.ts";

/** 23:30 in UTC: already the 23rd in Dubai, still the 22nd in New York. */
const NOW = Date.parse("2026-12-22T23:30:00Z");
const task = (id: string, due: string): TodayEntry => ({ id, kind: "task", title: id, detail: null, at: null, due, href: `/tasks/${id}` });
const meeting = (id: string, at: string): TodayEntry => ({ id, kind: "meeting", title: id, detail: null, at, due: null, href: `/m/${id}` });

const read = async (items: TodayEntry[], o: { zone?: string; left?: number } = {}) =>
  readTodayAnswer(await todayAnswer({ user: "usr_1", zone: o.zone ?? "UTC" }, async () => ({ items, left: o.left }), NOW))!;

it("refuses a zone that is none, rather than use the server's day", () => {
  expect(todayAskSchema.safeParse({ user: "usr_1", zone: "Mars/Olympus" }).success).toBe(false);
});

describe("the day", () => {
  it("is the person's: the same moment is two days in two zones", async () => {
    const items = [task("22nd", "2026-12-22"), task("23rd", "2026-12-23"), meeting("early", "2026-12-23T05:00:00Z")];
    const of = async (zone: string) => (await read(items, { zone })).items.map((i) => [i.id, i.overdue]);
    expect(await of("Asia/Dubai")).toEqual([["22nd", true], ["early", false], ["23rd", false]]);
    expect(await of("America/New_York")).toEqual([["22nd", false]]);
  });

  it("is 23 hours long where the clocks go forward", () => {
    const day = dayIn("Europe/Paris", new Date("2026-03-29T12:00:00Z"));
    expect([day.date, (day.end.getTime() - day.start.getTime()) / 3_600_000]).toEqual(["2026-03-29", 23]);
  });

  it("counts a time that has passed today as overdue, and one still to come as not", async () => {
    const { items } = await read([task("past", "2026-12-22T09:00:00Z"), task("soon", "2026-12-22T23:45:00Z")]);
    expect(items.map((i) => i.overdue)).toEqual([true, false]);
  });
});

it("carries fifty, says how many are left, and never drops the day's meetings for old tasks", async () => {
  const old = Array.from({ length: 60 }, (_, i) => task(`t${i}`, "2026-12-01"));
  const { items, more } = await read([...old, meeting("standup", "2026-12-22T09:00:00Z")], { left: 5 });
  expect(items).toHaveLength(TODAY_MAX);
  expect(items.at(-1)!.id).toBe("standup");
  expect(more).toBe(16);
});

describe("what waits with no due date", () => {
  const waiting = (id: string, since: string): TodayEntry => ({ id, kind: "reply", title: id, detail: null, at: null, due: null, since, href: `/inbox/${id}` });

  it("stands after what is dated, the longest waiting first, and is never overdue", async () => {
    const { items, more } = await read([waiting("new", "2026-12-22T08:00:00Z"), waiting("old", "2026-11-01T08:00:00Z"), task("due", "2026-12-22")]);
    expect(items.map((i) => [i.id, i.overdue])).toEqual([["due", false], ["old", false], ["new", false]]);
    expect(more).toBe(0);
  });

  it("is the first left out of a full answer", async () => {
    const { items, more } = await read([waiting("reply", "2026-11-01T08:00:00Z"), ...Array.from({ length: TODAY_MAX }, (_, i) => task(`t${i}`, "2026-12-22"))]);
    expect(items.some((i) => i.id === "reply")).toBe(false);
    expect(more).toBe(1);
  });

  it("says when it is due or since when it waits, never both and never neither", () => {
    const good = { ...waiting("ok", "2026-12-22T08:00:00Z"), overdue: false };
    const { since: _, ...neither } = good;
    expect(readTodayAnswer({ items: [good, neither, { ...good, due: "2026-12-22" }], more: 0 })).toEqual({ items: [good], more: 2 });
  });
});

it("drops an item that does not parse and counts it, so it is not silently missing", () => {
  const good = { ...task("ok", "2026-12-22"), overdue: false };
  const bad = [{ ...good, href: "https://evil.test/" }, { ...good, href: "//evil.test" }, { ...good, at: "2026-12-22T09:00:00Z" }, { ...good, due: "soon" }, null];
  expect(readTodayAnswer({ items: [good, ...bad], more: 1 })).toEqual({ items: [good], more: 6 });
  expect(readTodayAnswer({ data: [] })).toBeNull();
});

describe("ticking an item off", () => {
  it("takes one item by its id, or a shared name to tick, never to take back", () => {
    for (const bad of [{ user: "u1", done: true }, { user: "u1", id: "t", of: "x", done: true }, { user: "u1", of: "x", done: false }]) {
      expect(tickSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("reads a refusal apart from a product that did not answer or is older", async () => {
    expect(await readTodayDoneAnswer(Response.json({ error: "gone" }, { status: 409 }))).toBe("gone");
    expect(await readTodayDoneAnswer(new Response("<html>", { status: 404 }))).toBeNull();
    expect(await readTodayDoneAnswer(Response.json({ error: "conflict" }, { status: 409 }))).toBeNull();
  });

  it("reads back the name of what a meeting agreed", () => {
    expect(readAgreedSubject(agreedSubject("m:1", `${"0123456789ab"}_2`))).toEqual({ meetingId: "m:1", key: `${"0123456789ab"}_2` });
    expect(readAgreedSubject("call:int_1")).toBeNull();
  });
});
