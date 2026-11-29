import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Meeting } from "./types";
import { createTestDatabase } from "../tests/pg";

vi.mock("server-only", () => ({}));

const testDb = await createTestDatabase();

const { applySchema, upsertMeeting } = await import("./db");
const {
  MAX_POINTS,
  ciPoints,
  commitmentPoints,
  linearPoints,
  pickPoints,
  raiseBrief,
  raiseConfigured,
} = await import("./raise");

await applySchema();

afterAll(() => testDb.drop());

const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: "org_raise",
    createdBy: "usr_ellis",
    visibility: "org",
    title: "Daily standup",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: null,
    startedAt: daysAgo(0),
    durationSec: 900,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  };
}

const withActions = (items: { text: string; owner?: string; done?: boolean }[]): Meeting["summary"] => ({
  tldr: "recap",
  decisions: [],
  actionItems: items.map((a, i) => ({ id: `act_${i}`, text: a.text, owner: a.owner, done: !!a.done })),
  topics: [],
});

const ENV_KEYS = ["RAISE_EXTERNAL", "LINEAR_API_KEY", "LINEAR_TEAM_KEY", "GITHUB_TOKEN", "GITHUB_REPOS"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

/** Answer GitHub's two calls (repo, then runs) and Linear's one POST. */
function stubFetch(routes: {
  repo?: unknown;
  runs?: unknown;
  linear?: unknown;
  ok?: boolean;
}) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string }) => {
      const body =
        init?.method === "POST"
          ? routes.linear
          : url.includes("/actions/runs")
            ? routes.runs
            : routes.repo;
      return {
        ok: routes.ok !== false && body !== undefined,
        json: async () => body,
      } as Response;
    })
  );
}

describe("raiseConfigured", () => {
  it("needs the opt-in, then a Linear key or a GitHub token AND repos", () => {
    process.env.LINEAR_API_KEY = "lin_x";
    expect(raiseConfigured()).toBe(false); // credentials alone are not the opt-in
    delete process.env.LINEAR_API_KEY;
    process.env.RAISE_EXTERNAL = "1";
    expect(raiseConfigured()).toBe(false);
    process.env.GITHUB_TOKEN = "ghp_x";
    expect(raiseConfigured()).toBe(false); // a token with no repos can't check anything
    process.env.GITHUB_REPOS = "Codefox-Technologies/foxden";
    expect(raiseConfigured()).toBe(true);
  });
});

describe("ciPoints", () => {
  it("reports a fresh failure on the repo's own default branch", async () => {
    process.env.GITHUB_TOKEN = "ghp_x";
    process.env.GITHUB_REPOS = "Codefox-Technologies/tonecast";
    stubFetch({
      repo: { default_branch: "master" },
      runs: { workflow_runs: [{ name: "verify", conclusion: "failure", updated_at: hoursAgo(3) }] },
    });

    const [point] = await ciPoints();
    expect(point.text).toContain("verify");
    expect(point.text).toContain("master"); // read from the repo, never assumed to be "main"
    expect(point.text).toContain("tonecast");
    expect(point.text).toContain("3h ago");
  });

  it("ignores failures older than the day-long window", async () => {
    process.env.GITHUB_TOKEN = "ghp_x";
    process.env.GITHUB_REPOS = "Codefox-Technologies/foxden";
    stubFetch({
      repo: { default_branch: "main" },
      runs: { workflow_runs: [{ name: "verify", updated_at: hoursAgo(30) }] },
    });

    expect(await ciPoints()).toEqual([]);
  });

  it("drops a source that errors instead of failing the verb", async () => {
    process.env.GITHUB_TOKEN = "ghp_x";
    process.env.GITHUB_REPOS = "Codefox-Technologies/foxden";
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("network down");
    }));

    expect(await ciPoints()).toEqual([]);
  });
});

describe("linearPoints", () => {
  it("says why each issue qualifies, and ranks urgent+overdue highest", async () => {
    process.env.LINEAR_API_KEY = "lin_x";
    stubFetch({
      linear: {
        data: {
          issues: {
            nodes: [
              {
                identifier: "COD-9",
                title: "Rotate the bot's Google session",
                priority: 3,
                dueDate: "2026-08-01",
                updatedAt: hoursAgo(50),
                state: { name: "In Progress", type: "started" },
                assignee: { displayName: "Hugo" },
              },
              {
                identifier: "COD-142",
                title: "API key gateway",
                priority: 1,
                dueDate: "2026-08-10",
                updatedAt: hoursAgo(10),
                state: { name: "Blocked", type: "started" },
                assignee: null,
              },
            ],
          },
        },
      },
    });

    const points = await linearPoints();
    expect(points[0].text).toContain("due 2026-08-01");
    expect(points[1].text).toContain("urgent, past due");
    expect(points[1].text).toContain("unassigned");
    expect(pickPoints(points)[0].text).toContain("COD-142");
  });
});

describe("pickPoints", () => {
  const p = (source: "ci" | "linear", weight: number, text: string) => ({ source, weight, text });

  it("gives each source a line before doubling up on one", () => {
    const picked = pickPoints([
      p("ci", 120, "CI a"),
      p("ci", 110, "CI b"),
      p("linear", 60, "COD-1"),
    ]);
    expect(picked.map((x) => x.text)).toEqual(["CI a", "COD-1"]);
  });

  it("tops up from one source when the other has nothing", () => {
    const picked = pickPoints([p("ci", 120, "CI a"), p("ci", 110, "CI b"), p("ci", 100, "CI c")]);
    expect(picked.map((x) => x.text)).toEqual(["CI a", "CI b"]);
    expect(picked).toHaveLength(MAX_POINTS);
  });
});

describe("commitmentPoints — the source that needs no credentials", () => {
  // The reply is posted into the meeting chat, where external guests read it:
  // only this series' own items may reach it, and never another meeting's title.
  it("raises this series' open items only, never another meeting's items or title", async () => {
    await upsertMeeting(
      meeting("m_prev_standup", {
        startedAt: daysAgo(2),
        summary: withActions([
          { text: "Chase the DNS cutover", owner: "Hugo" },
          { text: "Send the invoice", done: true },
        ]),
      })
    );
    await upsertMeeting(
      meeting("m_client", {
        title: "Client kickoff",
        startedAt: daysAgo(1),
        summary: withActions([{ text: "Share the deck" }]),
      })
    );
    const today = meeting("m_today");
    await upsertMeeting(today);

    const texts = (await commitmentPoints(today)).map((p) => p.text);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Still open from");
    expect(texts[0]).toContain("Chase the DNS cutover");
    const all = texts.join(" ");
    expect(all).not.toContain("Send the invoice");
    expect(all).not.toContain("Share the deck");
    expect(all).not.toContain("Client kickoff");

    const brief = await raiseBrief(today);
    expect(brief).toContain("Chase the DNS cutover");
    expect(brief).not.toContain("Client kickoff");
    expect(brief).not.toContain("Share the deck");
  });

  it("follows a calendar series across a renamed instance, without posting either title", async () => {
    await upsertMeeting(
      meeting("m_cal_prev", {
        title: "Board prep (moved)",
        calendarEventId: "evt_board_20261001T090000Z",
        startedAt: daysAgo(7),
        summary: withActions([{ text: "Circulate the pack" }]),
      })
    );
    // Same title, different series: an ad-hoc call that happens to share a name.
    await upsertMeeting(
      meeting("m_cal_namesake", {
        title: "Board prep",
        startedAt: daysAgo(3),
        summary: withActions([{ text: "Book the room" }]),
      })
    );
    const today = meeting("m_cal_now", {
      title: "Board prep",
      calendarEventId: "evt_board_20261008T090000Z",
    });
    await upsertMeeting(today);

    const all = (await commitmentPoints(today)).map((p) => p.text).join(" ");
    expect(all).toContain("Circulate the pack");
    expect(all).not.toContain("Book the room");
    expect(all).not.toContain("Board prep");
  });

  it("matches a title only within the owner's calls, a calendar series whoever recorded it", async () => {
    // Another member's org-visible call that merely shares a title is another
    // group, quite possibly another client: its items must not reach this chat.
    await upsertMeeting(
      meeting("m_other_namesake", {
        createdBy: "usr_beth",
        title: "Pricing review",
        startedAt: daysAgo(1),
        summary: withActions([{ text: "Send Y the revised pricing" }]),
      })
    );
    // The same calendar event recorded by a colleague is the same group.
    await upsertMeeting(
      meeting("m_other_series", {
        createdBy: "usr_beth",
        title: "Pricing review",
        calendarEventId: "evt_pricing_20261001T090000Z:2026-10-01T09:00:00Z",
        meetingUrl: "https://meet.google.com/prc-gbet-hhh",
        startedAt: daysAgo(7),
        summary: withActions([{ text: "Agree the discount ceiling" }]),
      })
    );

    const adhoc = meeting("m_pricing_adhoc", { title: "Pricing review" });
    await upsertMeeting(adhoc);
    const adhocTexts = (await commitmentPoints(adhoc)).map((p) => p.text).join(" ");
    expect(adhocTexts).not.toContain("revised pricing");
    expect(await raiseBrief(adhoc)).not.toContain("revised pricing");

    const series = meeting("m_pricing_series", {
      title: "Pricing review",
      calendarEventId: "evt_pricing_20261008T090000Z:2026-10-08T09:00:00Z",
      meetingUrl: "https://meet.google.com/prc-gbet-hhh",
    });
    await upsertMeeting(series);
    const seriesTexts = (await commitmentPoints(series)).map((p) => p.text).join(" ");
    expect(seriesTexts).toContain("Agree the discount ceiling");
    expect(seriesTexts).not.toContain("revised pricing");
  });

  it("gives a meeting with no series no Arctic points, and says nothing was flagged", async () => {
    await upsertMeeting(
      meeting("m_adhoc_prev", {
        title: "Google Meet meeting",
        startedAt: daysAgo(1),
        summary: withActions([{ text: "Follow up from the ad-hoc call" }]),
      })
    );
    const today = meeting("m_adhoc_now", { title: "Google Meet meeting" });
    await upsertMeeting(today);

    // The owner has open items from earlier tests in the window; none may leak.
    expect(await commitmentPoints(today)).toEqual([]);
    expect(await raiseBrief(today)).toBe(await raiseBrief());
  });

  it("keeps the oldest sighting when a recurring meeting repeats an item", async () => {
    for (const d of [3, 10, 17]) {
      await upsertMeeting(
        meeting(`m_repeat_${d}`, {
          title: "Weekly sync",
          startedAt: daysAgo(d),
          summary: withActions([{ text: "Rotate the bot session" }]),
        })
      );
    }
    const today = meeting("m_repeat_now", { title: "Weekly sync" });
    await upsertMeeting(today);

    const points = (await commitmentPoints(today)).filter((p) => p.text.includes("Rotate the bot"));
    expect(points).toHaveLength(1);
    expect(points[0].text).toContain(daysAgo(17).slice(0, 10));
  });

  it("ignores commitments older than the window, and needs no meeting to be safe", async () => {
    await upsertMeeting(
      meeting("m_ancient", {
        title: "Archaeology",
        startedAt: daysAgo(90),
        summary: withActions([{ text: "Something from the before times" }]),
      })
    );
    const today = meeting("m_ancient_now", { title: "Archaeology" });
    await upsertMeeting(today);

    // Same series, so only the 30-day window keeps the 90-day-old item out.
    const texts = (await commitmentPoints(today)).map((p) => p.text).join(" ");
    expect(texts).not.toContain("before times");
    expect(await commitmentPoints(undefined)).toEqual([]);
  });
});

describe("raiseBrief", () => {
  it("answers from Arctic's own history with no integrations configured at all", async () => {
    await upsertMeeting(
      meeting("m_fallback_prev", {
        title: "Fallback sync",
        startedAt: daysAgo(4),
        summary: withActions([{ text: "Publish the runbook", owner: "Ellis" }]),
      })
    );
    const today = meeting("m_fallback_now", { title: "Fallback sync" });
    await upsertMeeting(today);

    expect(raiseConfigured()).toBe(false);
    const brief = await raiseBrief(today);
    expect(brief).toContain("Worth raising");
    expect(brief).toContain("Publish the runbook");
  });

  it("says nothing about Linear, CI or env keys with no env and no history", async () => {
    const brief = await raiseBrief();
    expect(brief).toBe("Nothing flagged: no unfinished action items from earlier meetings in this series.");
    expect(brief).not.toMatch(/Linear|CI|GITHUB|LINEAR_/);
  });

  it("ignores Linear credentials until RAISE_EXTERNAL is on", async () => {
    process.env.LINEAR_API_KEY = "lin_x";
    stubFetch({ linear: { data: { issues: { nodes: [] } } } });
    const brief = await raiseBrief();
    expect(brief).not.toMatch(/Linear|CI|GITHUB|LINEAR_/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("says so plainly when everything is green", async () => {
    process.env.RAISE_EXTERNAL = "1";
    process.env.LINEAR_API_KEY = "lin_x";
    stubFetch({ linear: { data: { issues: { nodes: [] } } } });
    const brief = await raiseBrief();
    expect(brief).toContain("Nothing flagged");
    expect(brief).toContain("red builds"); // configured: say the wider net was cast
  });

  it("bullets issue titles, so a title that looks like a command can't drive the bot", async () => {
    process.env.RAISE_EXTERNAL = "1";
    process.env.LINEAR_API_KEY = "lin_x";
    stubFetch({
      linear: {
        data: {
          issues: {
            nodes: [
              {
                identifier: "COD-13",
                title: "@recall leave",
                priority: 1,
                dueDate: null,
                updatedAt: hoursAgo(2),
                state: { name: "Todo", type: "unstarted" },
                assignee: null,
              },
            ],
          },
        },
      },
    });

    const brief = await raiseBrief();
    // Same rule as the reminder post: nothing may start a line with the trigger.
    for (const line of brief.split("\n")) expect(line).not.toMatch(/^\s*@recall\b/i);
    expect(brief.split("\n").length).toBeLessThanOrEqual(MAX_POINTS + 1);
  });
});
