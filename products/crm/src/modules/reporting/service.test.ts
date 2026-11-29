import { afterEach, describe, expect, it, vi } from "vitest";
import type { DbOrTx } from "@/db/client";
import { CALL_OUTCOMES } from "@/modules/leads/call-outcomes";

// The outcome split lists the instance's outcomes; `queuedDb` answers raw statements only, so the list is the shipped one.
vi.mock("@/modules/settings/option-lists", async (real) => ({
  ...(await real<typeof import("@/modules/settings/option-lists")>()),
  optionList: async () => CALL_OUTCOMES.map((key, i) => ({ key, label: key, position: i + 1, active: true, role: null })),
}));
import { SHIPPED_STAGE_KEYS } from "@/modules/leads/stage-roles";
import {
  callActivity,
  leadDecisions,
  leadSourceBreakdown,
  leadsFunnel,
  pipelineForecastComparison,
  reportWindow,
  riskiestDeals,
  targetProgress,
  topOfFunnel,
} from "./service";

// `topOfFunnel` asks `features.cloudtalk()`, which validates the whole
// environment the first time anything does. No CloudTalk: this file is an
// instance without telephony.
process.env.DATABASE_URL ??= "postgres://u:p@localhost:5432/test";
process.env.APP_SECRET ??= "test-secret-at-least-32-characters-long";
delete process.env.CLOUDTALK_WEBHOOK_TOKEN;
delete process.env.CLOUDTALK_API_KEY_ID;

/**
 * The reporting SQL itself needs Postgres (tests/integration), but the folding
 * from rows to the returned shape is where the money keeps its currency — and
 * that is plain TypeScript. `db.execute` is the only surface these two touch.
 */
const fakeDb = (rows: Array<Record<string, unknown>>) =>
  ({ execute: async () => rows }) as unknown as DbOrTx;

/**
 * `leadsFunnel` fires three queries in one `Promise.all`, so it needs a db that
 * answers them in order — `fakeDb` would hand the totals row to the by-source
 * and by-reason queries too.
 */
const queuedDb = (...results: Array<Array<Record<string, unknown>>>) => {
  const queue = [...results];
  return { execute: async () => queue.shift() ?? [] } as unknown as DbOrTx;
};

/**
 * Adds a query builder that finds nothing to a `queuedDb`: no settings rows, so
 * every setting is its code default (USD, AED; USD the default currency), and
 * no default pipeline.
 */
const unnamed = (db: DbOrTx): DbOrTx => {
  const none: object = {
    from: () => none,
    where: () => none,
    orderBy: () => none,
    limit: () => none,
    then: (found: (rows: never[]) => void) => found([]),
  };
  return Object.assign(db, { select: () => none });
};

describe("pipelineForecastComparison", () => {
  it("keeps USD and AED apart instead of summing them into one figure", async () => {
    const c = await pipelineForecastComparison(
      fakeDb([
        // one 40 000 USD deal at Claude 50%, one 100 000 AED deal at 60%
        {
          currency: "USD",
          open_count: 1,
          predicted_count: 1,
          open_value: "4000000",
          weighted_value: "1200000",
          claude_value: "2000000",
        },
        {
          currency: "AED",
          open_count: 1,
          predicted_count: 1,
          open_value: "10000000",
          weighted_value: "3000000",
          claude_value: "6000000",
        },
      ]),
      "codefox-services",
    );
    // Blended, this read "80 000 USD" on the dashboard — a number nobody forecast.
    expect(c.claudePredictedValues).toEqual([
      { currency: "AED", valueCentimes: "6000000" },
      { currency: "USD", valueCentimes: "2000000" },
    ]);
    expect(c.openValues).toEqual([
      { currency: "AED", valueCentimes: "10000000" },
      { currency: "USD", valueCentimes: "4000000" },
    ]);
    expect(c.standardWeightedValues).toEqual([
      { currency: "AED", valueCentimes: "3000000" },
      { currency: "USD", valueCentimes: "1200000" },
    ]);
  });

  it("measures coverage as a share of open deals, across currencies", async () => {
    const c = await pipelineForecastComparison(
      fakeDb([
        { currency: "USD", open_count: 3, predicted_count: 1, open_value: "4000000", weighted_value: "0", claude_value: "0" },
        { currency: "AED", open_count: 1, predicted_count: 0, open_value: "10000000", weighted_value: "0", claude_value: "0" },
      ]),
      "codefox-services",
    );
    expect(c.predictionCoveragePct).toBe(25);
  });

  it("returns empty totals for a pipeline with no open deals", async () => {
    // No open deals means no GROUP BY rows at all, not a row of zeros.
    const c = await pipelineForecastComparison(fakeDb([]), "codefox-services");
    expect(c).toEqual({
      openValues: [],
      standardWeightedValues: [],
      claudePredictedValues: [],
      predictionCoveragePct: 0,
    });
  });
});

describe("leadSourceBreakdown", () => {
  it("keeps each source's won value per currency, and none-set apart from a stored 'null'", async () => {
    const rows = await leadSourceBreakdown(
      queuedDb(
        [
          { lead_source: "lusha", as_typed: "Lusha", leads: 3, deals: 2, won: 2, lost: 0 },
          { lead_source: "-", as_typed: "---", leads: 2, deals: 1, won: 1, lost: 0 },
          // A CSV that wrote the word "null" into the column: its own source.
          { lead_source: "null", as_typed: "NULL", leads: 1, deals: 1, won: 1, lost: 0 },
        ],
        [
          { lead_source: "lusha", currency: "USD", won_value: "4000000" },
          { lead_source: "lusha", currency: "AED", won_value: "10000000" },
          { lead_source: "-", currency: "USD", won_value: "500000" },
          { lead_source: "null", currency: "USD", won_value: "700" },
        ],
      ),
    );
    expect(rows).toEqual([
      {
        leadSource: "lusha",
        asTyped: "Lusha",
        leads: 3,
        deals: 2,
        won: 2,
        lost: 0,
        wonValues: [
          { currency: "AED", valueCentimes: "10000000" },
          { currency: "USD", valueCentimes: "4000000" },
        ],
      },
      // No spelling to show for the leads with none, whatever punctuation stood in.
      { leadSource: "-", asTyped: null, leads: 2, deals: 1, won: 1, lost: 0, wonValues: [{ currency: "USD", valueCentimes: "500000" }] },
      { leadSource: "null", asTyped: "NULL", leads: 1, deals: 1, won: 1, lost: 0, wonValues: [{ currency: "USD", valueCentimes: "700" }] },
    ]);
  });
});

describe("riskiestDeals", () => {
  it("carries each deal's currency, so a 150 000 AED deal is not shown as USD", async () => {
    const rows = await riskiestDeals(
      fakeDb([
        {
          id: "deal_aed",
          title: "Dubai retainer",
          value: "15000000",
          currency: "AED",
          expected: null,
          predicted: null,
          close_probability: 20,
          risk_level: "high",
          top_risk_factors: null,
          recommended_action: null,
        },
      ]),
    );
    expect(rows[0]).toMatchObject({ valueCentimes: "15000000", currency: "AED" });
  });
});

describe("leadsFunnel", () => {
  it("opens the In-progress tile into stages that sum back to it", async () => {
    // The row production returned — the card Bastian
    // screenshotted, where 6 discovery-booked and 3 discovery-sat leads were
    // indistinguishable inside "In progress 361".
    const f = await leadsFunnel(
      queuedDb(
        [
          {
            total: 415,
            stage_new: 340,
            stage_contacted: 12,
            stage_discovery_booked: 6,
            stage_discovery_completed: 3,
            converted: 5,
            disqualified: 49,
          },
        ],
        [{ source: "import", total: 371, converted: 1 }],
        [{ reason: "other", count: 26 }],
      ),
    );
    expect(f.byStage).toEqual([
      { stage: "new", count: 340 },
      { stage: "outreach_attempted", count: 0 },
      { stage: "contacted", count: 12 },
      { stage: "discovery_booked", count: 6 },
      { stage: "discovery_completed", count: 3 },
      { stage: "nurture", count: 0 },
    ]);
    expect(f.byStage.reduce((n, s) => n + s.count, 0)).toBe(f.inProgress);
    expect(f.inProgress + f.converted + f.disqualified).toBe(f.total);
    expect(f.bySource[0]).toEqual({ source: "import", total: 371, converted: 1 });
  });

  it("reports an empty stage as 0 rather than dropping it from the row", async () => {
    // A stage that disappears when it is empty would make the chips stop summing
    // to the tile they sit under, which is the only thing making them checkable.
    const f = await leadsFunnel(queuedDb([{ total: 1, stage_new: 1 }], [], []));
    expect(f.byStage.map((s) => s.stage)).toEqual([
      "new",
      "outreach_attempted",
      "contacted",
      "discovery_booked",
      "discovery_completed",
      "nurture",
    ]);
    expect(f.byStage.filter((s) => s.count === 0)).toHaveLength(5);
    expect(f.convertRate).toBeNull();
  });
});

describe("leadDecisions", () => {
  const original = process.env.BUSINESS_TIMEZONE;
  afterEach(() => {
    if (original === undefined) delete process.env.BUSINESS_TIMEZONE;
    else process.env.BUSINESS_TIMEZONE = original;
  });

  it("maps the totals and reasons, and the rate is over decided leads only", async () => {
    const d = await leadDecisions(
      queuedDb(
        [{ converted: 4, disqualified: 12, captured_earlier: 3 }],
        [{ reason: "spam", count: 7 }, { reason: "unspecified", count: 5 }],
      ),
    );
    expect(d).toMatchObject({ converted: 4, disqualified: 12, capturedEarlier: 3, convertRate: 0.25 });
    expect(d.byDisqualifyReason).toEqual([
      { reason: "spam", count: 7 },
      { reason: "unspecified", count: 5 },
    ]);
    expect((await leadDecisions(queuedDb([{}], []))).convertRate).toBeNull();
  });

  it("starts the window at business midnight, not the server's", async () => {
    // 21:00 UTC on the 27th is already 01:00 on the 28th in Dubai, so thirty
    // days back is 29 August there, which starts at 20:00 UTC on the 28th. A
    // UTC-midnight window would open four hours late and print the wrong day.
    process.env.BUSINESS_TIMEZONE = "Asia/Dubai";
    const late = await leadDecisions(queuedDb([{}], []), 30, new Date("2026-09-27T21:00:00Z"));
    expect(late.since).toBe("2026-08-28T20:00:00.000Z");
    const morning = await leadDecisions(queuedDb([{}], []), 30, new Date("2026-09-27T06:00:00Z"));
    expect(morning.since).toBe("2026-08-27T20:00:00.000Z");
  });
});

/**
 * Bastian's PRD: every period starts at business midnight (section 8
 * item 13), and top_of_funnel and leads_funnel take calendar dates (section 6).
 */
describe("reportWindow", () => {
  const original = process.env.BUSINESS_TIMEZONE;
  afterEach(() => {
    if (original === undefined) delete process.env.BUSINESS_TIMEZONE;
    else process.env.BUSINESS_TIMEZONE = original;
  });
  const NOW = new Date("2026-10-05T21:00:00Z"); // 01:00 on 6 October in Dubai
  const iso = (w: { from: Date; to: Date }) => ({ from: w.from.toISOString(), to: w.to.toISOString() });

  it("runs periodDays from business midnight to now, defaulting to 90", () => {
    process.env.BUSINESS_TIMEZONE = "Asia/Dubai";
    expect(iso(reportWindow({ periodDays: 30 }, NOW))).toEqual({
      from: "2026-09-05T20:00:00.000Z",
      to: "2026-10-05T21:00:00.000Z",
    });
    expect(reportWindow({}, NOW).from.toISOString()).toBe("2026-07-07T20:00:00.000Z");
  });

  it("lets two business dates win, the last one inclusive", () => {
    process.env.BUSINESS_TIMEZONE = "Asia/Dubai";
    // "Last month": 00: 00:00 on the business clock.
    expect(iso(reportWindow({ periodDays: 7, from: "2026-09-01", to: "2026-09-30" }, NOW))).toEqual({
      from: "2026-08-31T20:00:00.000Z",
      to: "2026-09-30T20:00:00.000Z",
    });
    expect(iso(reportWindow({ from: "2026-10-01" }, NOW))).toEqual({
      from: "2026-09-30T20:00:00.000Z",
      to: "2026-10-05T21:00:00.000Z",
    });
    // `to` alone ends there and starts periodDays before that day.
    expect(iso(reportWindow({ periodDays: 1, to: "2026-09-30" }, NOW))).toEqual({
      from: "2026-09-28T20:00:00.000Z",
      to: "2026-09-30T20:00:00.000Z",
    });
  });

  it("refuses a date that does not exist, and a period that ends before it starts", () => {
    expect(() => reportWindow({ from: "2026-02-30" }, NOW)).toThrow("from must be a real date written YYYY-MM-DD");
    expect(() => reportWindow({ to: "2026-09-01T10:00" }, NOW)).toThrow("to must be a real date");
    expect(() => reportWindow({ from: "2026-09-10", to: "2026-09-01" }, NOW)).toThrow(
      "from (2026-09-10) must be on or before to (2026-09-01).",
    );
  });
});

describe("the leads funnel's stage list", () => {
  it("covers every lead_status, so no lead can land in no tile", async () => {
    // Bastian's two new stages of 5 October included: Outreach attempted on the
    // ladder, and Nurture as its own chip, since a parked lead is not decided.
    // `total = inProgress + converted + disqualified` is what the card's tiles
    // claim, and it holds only while the working stages plus the two terminal
    // ones exhaust the enum. Add a seventh status without deciding where it
    // belongs and the card prints a Captured larger than its own tiles.
    //
    // The stage list is read back out of the funnel itself rather than
    // duplicated here, so this pins the constant the SQL is generated from.
    const f = await leadsFunnel(queuedDb([{}], [], []));
    const covered = new Set([...f.byStage.map((s) => s.stage), "converted", "disqualified"]);
    expect(covered).toEqual(new Set(SHIPPED_STAGE_KEYS));
    expect(covered).toContain("outreach_attempted");
    expect(covered).toContain("nurture");
  });
});

/**
 * The three answers `leadsInPeriod` reads, its leads, their evidence and their
 * meetings: `booked` leads at Discovery booked on `at`, the first `sat` of them
 * sat instead, which implies the booking, as on the Overview; no meeting rows,
 * so each lead's step is a meeting of its own.
 */
const meetingRows = (booked: number, sat = 0, at = "2026-08-15T12:00:00Z") => {
  const ids = Array.from({ length: booked }, (_, i) => `lead_${i}`);
  return [
    ids.map((id) => ({ id, stage: "discovery_booked", source: "-", source_label: null, region: "-", name: id, deal_id: null })),
    ids.map((id, i) => ({ lead_id: id, step: i < sat ? "discovery_completed" : "discovery_booked", at, kind: 0 })),
    [],
  ];
};

/**
 * The two answers after those: `outboundCalls`' split of the window's outbound
 * dials (all of them outreach here), and the bookings `meetingBookings` found, all from outreach.
 */
const outreachRows = (dials: number, connected: number, booked: number) => [
  [{ total: dials, to_pipeline: 0, unattributed: 0, connected, talk_secs: 0 }],
  Array.from({ length: booked }, (_, i) => ({ id: `lead_${i}`, name: `lead_${i}`, at: "2026-08-15T12:00:00Z", side: "outreach" })),
];

/**
 * `callActivity` fires the tiles' statement, the outcome split, the two
 * `leadsInPeriod` reads behind meetings booked, the outreach dials the meeting
 * rates divide by, and the bookings from outreach they divide. `queuedDb`
 * answers them in the order `Promise.all` starts them.
 */
describe("callActivity", () => {
  const WINDOW = { from: new Date("2026-08-01"), to: new Date("2026-09-01") };

  it("divides meetings by the window's outbound dials, so a filter cannot print 233%", async () => {
    const a = await callActivity(
      queuedDb(
        [{ dials: 3, connected: 1, talk_secs: 600, connected_talk_secs: 600 }], // the searched rows
        [{ outcome: "call_connected", count: 1 }],
        ...meetingRows(7), // meetings booked: a lead fact, no call filter narrows it
        ...outreachRows(100, 40, 7), // the window's outreach dials, no call filter, and the bookings from outreach
      ),
      { ...WINDOW, query: "acme" },
    );
    // Tiles describe the searched set...
    expect(a.totalDials).toBe(3);
    expect(a.connected).toBe(1);
    // ...but the meeting rates divide like by like. Before this they were 7/3
    // and 7/1 — 233% and 700% on a tile labelled with a percent sign.
    expect(a.dialToMeeting).toBeCloseTo(0.07);
    expect(a.connectedToMeeting).toBeCloseTo(0.175);
  });

  it("clamps a rate at 100% rather than printing an impossible share", async () => {
    const a = await callActivity(
      queuedDb([{ dials: 2, connected: 1, talk_secs: 0 }], [], ...meetingRows(50), ...outreachRows(10, 4, 50)),
      { ...WINDOW, direction: "inbound" },
    );
    // A booking is not a call: the direction leaves it whole.
    expect(a.meetingsBooked).toBe(50);
    expect(a.dialToMeeting).toBe(1);
    expect(a.connectedToMeeting).toBe(1);
  });

  it("divides by the outbound dials with nothing filtered, and averages talk over connected calls only", async () => {
    const a = await callActivity(
      queuedDb(
        // 24 calls, 4 of them inbound; 100s of talk on calls that never connected.
        [{ dials: 24, connected: 10, talk_secs: 1100, connected_talk_secs: 1000 }],
        [],
        ...meetingRows(4),
        ...outreachRows(20, 8, 4),
      ),
      WINDOW,
    );
    expect(a.totalDials).toBe(24);
    expect(a.outreach).toMatchObject({ made: 20, connected: 8 });
    expect(a.outreachBookings).toBe(4);
    expect(a.dialToMeeting).toBeCloseTo(0.2);
    expect(a.connectedToMeeting).toBeCloseTo(0.5);
    expect(a.totalTalkSecs).toBe(1100);
    expect(a.avgTalkSecs).toBe(100);
  });

  it("counts a lead booked twice once, and a booking only a later stage implies", async () => {
    const at = (day: number) => `2026-08-${day}T10:00:00Z`;
    const a = await callActivity(
      queuedDb(
        [{ dials: 1, connected: 0, talk_secs: 0 }],
        [],
        ["lead_a", "lead_b"].map((id) => ({ id, stage: "discovery_completed", source: "-", source_label: null, region: "-", name: id, deal_id: null })),
        [
          { lead_id: "lead_a", step: "discovery_booked", at: at(10), kind: 0 },
          { lead_id: "lead_a", step: "discovery_booked", at: at(12), kind: 0 },
          { lead_id: "lead_b", step: "discovery_completed", at: at(14), kind: 0 },
        ],
        [],
        ...outreachRows(1, 0, 0),
      ),
      WINDOW,
    );
    expect(a.meetingsBooked).toBe(2);
  });

  it("gap-fills every outcome so a zero-count disposition still renders", async () => {
    const a = await callActivity(
      queuedDb([{ dials: 1, connected: 1, talk_secs: 10 }], [{ outcome: "busy", count: 1 }], ...meetingRows(0)),
      WINDOW,
    );
    expect(a.byOutcome.find((o) => o.outcome === "busy")?.count).toBe(1);
    expect(a.byOutcome.every((o) => typeof o.count === "number")).toBe(true);
    expect(a.byOutcome.length).toBeGreaterThan(1);
  });
});

/**
 * `topOfFunnel` runs `funnelCounts` twice — this window, then the equal-length
 * one before it — and each fires five statements in a fixed order: calls,
 * deals, proposals, then the two `leadsInPeriod` reads behind booked and sat
 * (with no cohort filter). `queuedDb` answers all ten in that order. The step names come from the settings and the
 * default pipeline, read through the query builder; `unnamed` finds neither, so
 * every step keeps the name it has always had.
 */
describe("topOfFunnel", () => {
  const window = (c: {
    made?: number;
    connected?: number;
    opportunities?: number;
    won?: number;
    proposals?: number;
    booked?: number;
    sat?: number;
  }) => [
    [{ made: c.made ?? 0, connected: c.connected ?? 0 }],
    [{ opportunities: c.opportunities ?? 0, won: c.won ?? 0 }],
    [{ proposals: c.proposals ?? 0 }],
    ...meetingRows(c.booked ?? 0, c.sat ?? 0),
  ];
  const august = { from: new Date("2026-08-01"), to: new Date("2026-09-01") };

  it("leaves conversion null where the previous stage counted nothing", async () => {
    // A rep who dialled last month and not this one, with real meetings and
    // opportunities behind them. Dividing by that zero printed a confident 0%,
    // which the dashboard's "largest funnel constraint" and the Claude
    // narrative both read as the team's worst step.
    const f = await topOfFunnel(
      unnamed(queuedDb(...window({ booked: 3, sat: 2, opportunities: 1, proposals: 1 }), ...window({ made: 4 }))),
      august,
    );
    const rate = (key: string) => f.stages.find((s) => s.key === key)!.fromPrevRate;
    expect(rate("callsMade")).toBeNull();
    expect(rate("callsConnected")).toBeNull();
    expect(rate("meetingsBooked")).toBeNull();
    expect(rate("meetingsSat")).toBeCloseTo(2 / 3);

    // The pick both readers make. It must land on a step that has a denominator:
    // 0 won out of 1 proposal, not "Calls Connected, 0% of nothing".
    const weakest = f.stages
      .filter((s) => s.fromPrevRate !== null)
      .sort((a, b) => (a.fromPrevRate ?? 1) - (b.fromPrevRate ?? 1))[0];
    expect(weakest?.label).toBe("Closed Won");
  });

  it("leaves the call steps out where nobody could have dialled, and starts overall at the first step with a count", async () => {
    // No CloudTalk and no call in either window. The funnel opened on two rows
    // of zeros, and "overall" was the one win over those zero calls: 0%.
    const f = await topOfFunnel(
      unnamed(queuedDb(...window({ booked: 4, sat: 2, opportunities: 2, proposals: 1, won: 1 }), ...window({}))),
      august,
    );
    expect(f.stages.map((s) => s.label)).toEqual([
      "Meetings Booked",
      "Meetings Sat",
      "Opportunities Created",
      "Proposals Sent",
      "Closed Won",
    ]);
    expect(f.stages[0]?.fromPrevRate).toBeNull();
    expect(f.overallConversion).toBeCloseTo(1 / 4);

    // Nothing counted anywhere: no top to measure from, so no overall at all.
    const quiet = await topOfFunnel(unnamed(queuedDb(...window({}), ...window({}))), august);
    expect(quiet.overallConversion).toBeNull();
  });

  it("counts booked and sat the Overview's way, and by the cohort queries only under a cohort", async () => {
    // Three leads booked, one of them sat: the sitting implies its booking.
    const plain = await topOfFunnel(unnamed(queuedDb(...window({ booked: 3, sat: 1 }), ...window({}))), august);
    const count = (f: typeof plain, key: string) => f.stages.find((s) => s.key === key)!.count;
    expect([count(plain, "meetingsBooked"), count(plain, "meetingsSat")]).toEqual([3, 1]);
    // `leadsInPeriod` reads no cohort, so a lead source keeps the audit-move and
    // discovery_completed_at counts, answered here as plain rows.
    const units = (n: number) => Array.from({ length: n }, (_, i) => ({ unit: `unit_${i}` }));
    const cohort = (booked: number, sat: number) => [[{ made: 0, connected: 0 }], [{}], [{}], units(booked), units(sat)];
    const bySource = await topOfFunnel(unnamed(queuedDb(...cohort(5, 2), ...cohort(0, 0))), { ...august, leadSource: "lusha" });
    expect([count(bySource, "meetingsBooked"), count(bySource, "meetingsSat")]).toEqual([5, 2]);
    // Two people booked into one calendar meeting, which sat: one meeting each way.
    const meeting = { google_event_id: "evt", company_id: null, scheduled_at: "2026-08-20T10:00:00Z" };
    const shared = [{ unit: "aud_a", meeting_id: "mtg_a", ...meeting }, { unit: "aud_b", meeting_id: "mtg_b", ...meeting }];
    const together = await topOfFunnel(unnamed(queuedDb([{ made: 0, connected: 0 }], [{}], [{}], shared, shared, ...cohort(0, 0))), { ...august, leadSource: "lusha" });
    expect([count(together, "meetingsBooked"), count(together, "meetingsSat")]).toEqual([1, 1]);
  });
});

/**
 * `set_target` stores a target under the period's first day; `target_progress`
 * looked it up under whatever date it was given. An agent asking about "this
 * quarter" with today's date counted wins from today onward and matched no
 * target at all.
 */
describe("targetProgress", () => {
  it("snaps the period start the way set_target stores it", async () => {
    const p = await targetProgress(unnamed(queuedDb([], [], [])), { period: "quarter", periodStart: "2026-08-15" });
    expect(p).toMatchObject({ periodStart: "2026-07-01", periodEnd: "2026-10-01" });
    const m = await targetProgress(unnamed(queuedDb([], [], [])), { period: "month", periodStart: "2026-09-30" });
    expect(m).toMatchObject({ periodStart: "2026-09-01", periodEnd: "2026-10-01" });
  });

  const team = (currency: string, target: string) => ({ owner_id: null, currency, target, name: null });
  const won = (currency: string, closed: string) => ({ owner_id: null, currency, closed });

  /**
   * A team selling in two currencies holds a target in each. They were folded
   * into ONE `team`, so whichever row the query returned last silently won.
   */
  it("keeps every team target, the default currency first, then by code", async () => {
    const p = await targetProgress(
      unnamed(
        queuedDb(
          [team("ZAR", "500000"), team("AED", "200000"), team("USD", "100000")],
          [won("AED", "50000"), won("USD", "80000")],
          [],
        ),
      ),
      { period: "month", periodStart: "2031-03-01" },
    );
    expect(p.teamByCurrency.map((t) => [t.currency, t.closedCentimes, t.attainmentPct])).toEqual([
      ["USD", "80000", 80],
      ["AED", "50000", 25],
      ["ZAR", "0", 0],
    ]);
    // The headline the tile, the gauge and the narrative read: the default currency's.
    expect(p.team).toBe(p.teamByCurrency[0]);
  });

  /**
   * A March financial year. The window is the one `setTarget` stored the target
   * under, or the dashboard finds no target; and the money counted is those
   * twelve months, not January to December. Its only query builder read is the
   * settings one, so a `.from()` that answers the rows is the whole fake.
   */
  it("windows a quarter and a year on the workspace's financial year", async () => {
    const march = () =>
      Object.assign(queuedDb([], [], []), {
        select: () => ({ from: () => Promise.resolve([{ key: "fiscal_year_start_month", value: "3" }]) }),
      }) as DbOrTx;
    const window = async (period: "month" | "quarter" | "year", periodStart: string) => {
      const p = await targetProgress(march(), { period, periodStart });
      return `${p.periodStart}..${p.periodEnd}`;
    };
    expect(await window("year", "2026-08-15")).toBe("2026-03-01..2027-03-01");
    expect(await window("quarter", "2026-01-10")).toBe("2025-12-01..2026-03-01");
    // The last day of February closes the year; 1 March opens the next one.
    expect(await window("year", "2026-02-28")).toBe("2025-03-01..2026-03-01");
    expect(await window("year", "2026-03-01")).toBe("2026-03-01..2027-03-01");
    expect(await window("month", "2026-08-15")).toBe("2026-08-01..2026-09-01");
  });

  it("leaves out a target set to 0, which is how a mistaken one is retired", async () => {
    const p = await targetProgress(
      unnamed(
        queuedDb(
          [
            team("USD", "0"),
            team("AED", "200000"),
            { owner_id: "usr_1", currency: "USD", target: "0", name: "Ann" },
            { owner_id: "usr_1", currency: "AED", target: "100000", name: "Ann" },
          ],
          [],
          [],
        ),
      ),
      { period: "month", periodStart: "2031-03-01" },
    );
    // With the default currency's target retired, the headline is the next one.
    expect(p.teamByCurrency.map((t) => t.currency)).toEqual(["AED"]);
    expect(p.team?.currency).toBe("AED");
    expect(p.reps.map((r) => r.currency)).toEqual(["AED"]);
  });
});
