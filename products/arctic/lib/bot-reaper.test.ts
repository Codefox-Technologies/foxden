import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase } from "../tests/pg";
import type { BotLiveness, BotProbe } from "./bot";
import type { Meeting, TranscriptSegment } from "./types";

// lib/db.ts and the reaper start with `import "server-only"`; stub the guard.
vi.mock("server-only", () => ({}));

/**
 * What each bot's instance answers, by bot id (anything unlisted: "unknown"),
 * and spies on the webhook's "done" tail. The probe itself is probeBot's own
 * test (bot-probe.test.ts); here it is the input.
 */
type Answer = BotLiveness | BotProbe;
const state = vi.hoisted(() => ({
  answers: {} as Record<string, Answer | (() => Promise<Answer>)>,
  probed: [] as [string, string][],
}));
const tail = vi.hoisted(() => ({
  onMeetingFinished: vi.fn(async (_e: { botId: string }) => {}),
  autoTitleByBotId: vi.fn(async (_botId: string) => {}),
  enqueueEnhance: vi.fn(async (_id: string) => null),
}));

vi.mock("./bot", () => ({
  probeBot: async (botId: string, origin: string) => {
    state.probed.push([botId, origin]);
    const a = state.answers[botId] ?? "unknown";
    const answer = typeof a === "function" ? await a() : a;
    return typeof answer === "string" ? { answer } : answer;
  },
}));
vi.mock("@/features/server", () => ({ onMeetingFinished: tail.onMeetingFinished }));
// The real applyStatus: what the reaper writes from a bot's own end is the
// status webhook's write, and the row is what is under test.
vi.mock("./webhook-handlers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./webhook-handlers")>()),
  autoTitleByBotId: tail.autoTitleByBotId,
}));
vi.mock("./enhance-queue", () => ({ enqueueEnhance: tail.enqueueEnhance }));

const testDb = await createTestDatabase();
const db = await import("./db");
await db.applySchema();
const sql = db.getDb()!;
const { CAP_MARGIN_MS, reconcileLostBots } = await import("./bot-reaper");
afterAll(() => testDb.drop());

const T0 = Date.parse("2026-10-08T10:00:00.000Z");
const MIN = 60_000;
const ORIGIN = "http://bot-service-2:8787";

// Only Date is faked: postgres.js and vi.waitFor keep their real timers.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  state.probed = [];
});
afterEach(async () => {
  vi.useRealTimers();
  // A settled meeting's tail runs off the pass; let it finish before the spies
  // are cleared, or its calls land in the next test.
  await new Promise((r) => setTimeout(r, 0));
  vi.clearAllMocks();
});

/** One reaper pass, `atMs` after T0. */
async function passAt(atMs: number): Promise<number> {
  vi.setSystemTime(T0 + atMs);
  return reconcileLostBots();
}

function meeting(id: string, over: Partial<Meeting> = {}): Meeting {
  return {
    id,
    orgId: "org_1",
    createdBy: "u_1",
    title: "Google Meet meeting",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    botId: `bot_${id}`,
    botOrigin: ORIGIN,
    // Well past the 2-minute floor at every pass time used below.
    startedAt: new Date(T0 - 30 * MIN).toISOString(),
    durationSec: 0,
    status: "recording",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  };
}

function seg(i: number): TranscriptSegment {
  return { id: `s_${i}`, t: i, speaker: `Speaker ${i}`, text: `Utterance ${i}.` };
}

async function seed(m: Meeting, segments = 0): Promise<void> {
  await db.upsertMeeting(m);
  for (let i = 0; i < segments; i++) await db.appendTranscriptSegment(m.botId!, seg(i));
}

describe("reconcileLostBots", () => {
  it("does nothing on a single 404", async () => {
    await seed(meeting("m_once"), 2);
    state.answers.bot_m_once = "gone";

    expect(await passAt(0)).toBe(0);

    const after = await db.getMeetingById("m_once");
    expect(after?.status).toBe("recording");
    expect(after?.botId).toBe("bot_m_once");
    expect(state.probed).toContainEqual(["bot_m_once", ORIGIN]);
    delete state.answers.bot_m_once;
  });

  it("settles a meeting with transcript as done after two 404s a minute apart, then runs the done tail once", async () => {
    await seed(meeting("m_spoke"), 3);
    state.answers.bot_m_spoke = "gone";

    expect(await passAt(0)).toBe(0);
    // A second 404 that comes too soon confirms nothing yet.
    expect(await passAt(59_000)).toBe(0);
    expect((await db.getMeetingById("m_spoke"))?.status).toBe("recording");
    expect(await passAt(60_000)).toBe(1);

    const after = await db.getMeetingById("m_spoke");
    expect(after?.status).toBe("done");
    // Kept, as the bot's own "done" leaves it: playback and late appends
    // resolve by bot id.
    expect(after?.botId).toBe("bot_m_spoke");
    expect(after?.transcript).toHaveLength(3);
    expect(after?.failureCode ?? null).toBeNull();
    const [row] = await sql<{ status: string; ended: boolean; failure_code: string | null }[]>`
      select status, (data->>'endedUnreported')::boolean as ended, failure_code
        from meetings where id = 'm_spoke'`;
    expect(row).toEqual({ status: "done", ended: true, failure_code: null });

    await vi.waitFor(() => expect(tail.enqueueEnhance).toHaveBeenCalledWith("m_spoke"));
    expect(tail.onMeetingFinished).toHaveBeenCalledWith({ botId: "bot_m_spoke" });
    expect(tail.autoTitleByBotId).toHaveBeenCalledWith("bot_m_spoke");

    // Settled rows leave the candidate set: the next pass neither probes nor
    // re-runs anything.
    state.probed = [];
    expect(await passAt(3 * MIN)).toBe(0);
    expect(state.probed.map(([b]) => b)).not.toContain("bot_m_spoke");
    expect(tail.enqueueEnhance).toHaveBeenCalledTimes(1);
    delete state.answers.bot_m_spoke;
  });

  it("still queues notes when the title fails", async () => {
    await seed(meeting("m_titlefail"), 1);
    state.answers.bot_m_titlefail = "gone";
    tail.autoTitleByBotId.mockRejectedValueOnce(new Error("model down"));

    await passAt(0);
    expect(await passAt(MIN)).toBe(1);

    await vi.waitFor(() => expect(tail.enqueueEnhance).toHaveBeenCalledWith("m_titlefail"));
    delete state.answers.bot_m_titlefail;
  });

  it("settles a meeting that captured nothing as failed, capture_interrupted, with no notes", async () => {
    await seed(meeting("m_empty"));
    state.answers.bot_m_empty = "gone";

    await passAt(0);
    expect(await passAt(MIN)).toBe(1);

    const after = await db.getMeetingById("m_empty");
    expect(after?.status).toBe("failed");
    expect(after?.failureCode).toBe("capture_interrupted");
    expect(after?.failureReason).toBe(db.STUCK_REASON_EMPTY);
    // Nulled as markStuckMeetingsFailed does, so nothing appends under it.
    expect(after?.botId).toBeNull();
    const [row] = await sql<{ bot_id: string | null; failure_code: string; lost_via: string }[]>`
      select bot_id, failure_code, data->>'lostVia' as lost_via from meetings where id = 'm_empty'`;
    expect(row).toEqual({ bot_id: null, failure_code: "capture_interrupted", lost_via: "registry_404" });
    expect(tail.onMeetingFinished).not.toHaveBeenCalled();
    expect(tail.enqueueEnhance).not.toHaveBeenCalled();
    delete state.answers.bot_m_empty;
  });

  it("starts over when the bot answers between two 404s", async () => {
    await seed(meeting("m_flap"), 1);
    state.answers.bot_m_flap = "gone";
    await passAt(0);
    state.answers.bot_m_flap = "alive";
    await passAt(MIN);
    state.answers.bot_m_flap = "gone";
    // Two 404s a minute or more apart, but the first one was disproved.
    expect(await passAt(2 * MIN)).toBe(0);
    expect((await db.getMeetingById("m_flap"))?.status).toBe("recording");

    expect(await passAt(3 * MIN)).toBe(1);
    expect((await db.getMeetingById("m_flap"))?.status).toBe("done");
    delete state.answers.bot_m_flap;
  });

  it("never settles on unknown, which neither confirms nor clears a 404", async () => {
    await seed(meeting("m_dark"), 1);
    for (const t of [0, 1, 2, 3]) expect(await passAt(t * MIN)).toBe(0);
    expect((await db.getMeetingById("m_dark"))?.status).toBe("recording");

    // A timeout between two 404s is no information either way.
    state.answers.bot_m_dark = "gone";
    await passAt(4 * MIN);
    state.answers.bot_m_dark = "unknown";
    expect(await passAt(5 * MIN)).toBe(0);
    state.answers.bot_m_dark = "gone";
    expect(await passAt(6 * MIN)).toBe(1);
    delete state.answers.bot_m_dark;
  });

  it("measures the minute from the first 404's return to the second one's request", async () => {
    await seed(meeting("m_slow"), 1);
    // Every probe takes 5s to come back, so the first 404 is in hand at 5s.
    state.answers.bot_m_slow = async () => {
      vi.setSystemTime(Date.now() + 5_000);
      return "gone";
    };
    await passAt(0);
    // Asked 57s after it, answered 62s after: the ask is what counts.
    expect(await passAt(62_000)).toBe(0);
    expect(await passAt(65_000)).toBe(1);
    delete state.answers.bot_m_slow;
  });

  it("does not carry a sighting over to the meeting's next bot", async () => {
    await seed(meeting("m_rejoin"), 1);
    state.answers.bot_m_rejoin = "gone";
    await passAt(0);
    // A rejoin swaps the row's bot before the 404 is confirmed.
    await sql`update meetings
                 set bot_id = 'bot_m_rejoin_2', data = data || '{"botId":"bot_m_rejoin_2"}'::jsonb
               where id = 'm_rejoin'`;
    state.answers.bot_m_rejoin_2 = "gone";
    expect(await passAt(MIN)).toBe(0);
    expect(await passAt(2 * MIN)).toBe(1);
    expect((await db.getMeetingById("m_rejoin"))?.botId).toBe("bot_m_rejoin_2");
    delete state.answers.bot_m_rejoin;
    delete state.answers.bot_m_rejoin_2;
  });

  it("loses to a status that lands between the probe and the write", async () => {
    await seed(meeting("m_race"), 1);
    state.answers.bot_m_race = "gone";
    await passAt(0);
    // The bot's own "done" arrives while the confirming probe is in flight.
    state.answers.bot_m_race = async () => {
      await sql`update meetings set status = 'done', data = data || '{"status":"done"}'::jsonb where id = 'm_race'`;
      return "gone";
    };
    expect(await passAt(MIN)).toBe(0);
    const [row] = await sql<{ ended: string | null }[]>`
      select data->>'endedUnreported' as ended from meetings where id = 'm_race'`;
    expect(row.ended).toBeNull();
    expect(tail.enqueueEnhance).not.toHaveBeenCalled();
    delete state.answers.bot_m_race;
  });

  it("never probes terminal rows, rows with no recorded instance, pending claims or fresh dispatches", async () => {
    const recent = new Date(T0 + 10 * MIN - 60_000).toISOString();
    await seed(meeting("m_done", { status: "done" }), 1);
    await seed(meeting("m_failed", { status: "failed" }));
    await seed(meeting("m_noorigin", { botOrigin: null }), 1);
    await seed(meeting("m_legacy", { botOrigin: undefined }));
    await seed(meeting("m_claim", { status: "upcoming", botId: "pending:abc" }));
    await seed(meeting("m_fresh", { startedAt: recent }));
    for (const id of ["m_done", "m_failed", "m_noorigin", "m_legacy", "m_fresh"]) {
      state.answers[`bot_${id}`] = "gone";
    }

    await passAt(10 * MIN);
    expect(await passAt(11 * MIN)).toBe(0);

    const probed = new Set(state.probed.map(([b]) => b));
    for (const b of ["bot_m_done", "bot_m_failed", "bot_m_noorigin", "bot_m_legacy", "pending:abc", "bot_m_fresh"]) {
      expect(probed.has(b)).toBe(false);
    }
    const rows = await sql<{ id: string; status: string }[]>`
      select id, status from meetings
       where id in ('m_done', 'm_failed', 'm_noorigin', 'm_legacy', 'm_claim', 'm_fresh') order by id`;
    expect(rows).toEqual([
      { id: "m_claim", status: "upcoming" },
      { id: "m_done", status: "done" },
      { id: "m_failed", status: "failed" },
      { id: "m_fresh", status: "recording" },
      { id: "m_legacy", status: "recording" },
      { id: "m_noorigin", status: "recording" },
    ]);
  });

  it("leaves a bot near its hard cap to markStuckMeetingsFailed, timed from the current bot's dispatch", async () => {
    // At the cap bot-service drops the entry while the worker is still
    // draining, so a 404 from then on means "finishing", not "lost".
    const cap = db.BOT_MAX_MEETING_SEC * 1000;
    const ago = (ms: number) => new Date(T0 - ms).toISOString();
    // Just short of the margin: still asked.
    await seed(meeting("m_long", { startedAt: ago(cap), botDispatchedAt: ago(cap - CAP_MARGIN_MS - 2 * MIN) }), 1);
    // Inside it, or past the cap: never asked.
    await seed(meeting("m_capping", { botDispatchedAt: ago(cap - CAP_MARGIN_MS + MIN) }), 1);
    await seed(meeting("m_capped", { botDispatchedAt: ago(cap + MIN) }));
    // No dispatch stamp: its start stands in.
    await seed(meeting("m_capped_old", { startedAt: ago(cap - CAP_MARGIN_MS + MIN) }), 1);
    // A rejoin hours in: its new bot's own clock counts, not the meeting's start.
    await seed(meeting("m_rejoined", { startedAt: ago(cap + 30 * MIN), botDispatchedAt: ago(30 * MIN) }), 1);
    for (const id of ["m_long", "m_capping", "m_capped", "m_capped_old", "m_rejoined"]) {
      state.answers[`bot_${id}`] = "gone";
    }

    await passAt(0);
    expect(await passAt(MIN)).toBe(2);

    const probed = new Set(state.probed.map(([b]) => b));
    expect(probed).toContain("bot_m_long");
    expect(probed).toContain("bot_m_rejoined");
    for (const b of ["bot_m_capping", "bot_m_capped", "bot_m_capped_old"]) expect(probed.has(b)).toBe(false);
    const rows = await sql<{ id: string; status: string }[]>`
      select id, status from meetings
       where id in ('m_long', 'm_capping', 'm_capped', 'm_capped_old', 'm_rejoined') order by id`;
    expect(rows).toEqual([
      { id: "m_capped", status: "recording" },
      { id: "m_capped_old", status: "recording" },
      { id: "m_capping", status: "recording" },
      { id: "m_long", status: "done" },
      { id: "m_rejoined", status: "done" },
    ]);
    await vi.waitFor(() => expect(tail.enqueueEnhance).toHaveBeenCalledTimes(2));
    for (const id of ["m_long", "m_capping", "m_capped", "m_capped_old", "m_rejoined"]) delete state.answers[`bot_${id}`];
  });
});

/** What a row the reaper settled says about how, beyond its status. */
async function settledRow(id: string) {
  const [row] = await sql<
    {
      status: string;
      bot_id: string | null;
      failure_code: string | null;
      reason: string | null;
      lost_via: string | null;
      ended: string | null;
      stopped: string | null;
    }[]
  >`
    select status, bot_id, failure_code, data->>'failureReason' as reason, data->>'lostVia' as lost_via,
           data->>'endedUnreported' as ended, data->>'captureStoppedAt' as stopped
      from meetings where id = ${id}`;
  return row;
}

describe("reconcileLostBots with the bot's own end", () => {
  const blocked = "This meeting does not allow guests to join.";

  it("applies the failure code and reason the bot recorded, not capture_interrupted", async () => {
    await seed(meeting("m_blocked", { status: "waiting_admission" }));
    state.answers.bot_m_blocked = {
      answer: "gone",
      ended: { status: "failed", code: "join_blocked", reason: blocked },
    };

    await passAt(0);
    expect(await passAt(MIN)).toBe(1);

    expect(await settledRow("m_blocked")).toEqual({
      status: "failed",
      // Kept, as the status webhook's applyStatus leaves it.
      bot_id: "bot_m_blocked",
      failure_code: "join_blocked",
      reason: blocked,
      lost_via: "registry_ended",
      ended: null,
      stopped: null,
    });
    expect(tail.onMeetingFinished).not.toHaveBeenCalled();
    expect(tail.enqueueEnhance).not.toHaveBeenCalled();
    delete state.answers.bot_m_blocked;
  });

  it("files a failure that came with no code it knows as unknown, as the webhook would", async () => {
    await seed(meeting("m_nocode", { status: "joining" }));
    state.answers.bot_m_nocode = { answer: "gone", ended: { status: "failed" } };

    await passAt(0);
    expect(await passAt(MIN)).toBe(1);

    const row = await settledRow("m_nocode");
    expect(row.failure_code).toBe("unknown");
    expect(row.lost_via).toBe("registry_ended");
    delete state.answers.bot_m_nocode;
  });

  it("settles a clean end as done even when nobody spoke, records when capture stopped, and runs the done tail", async () => {
    const stoppedAt = T0 - 20 * MIN;
    await seed(meeting("m_quiet"));
    state.answers.bot_m_quiet = { answer: "gone", ended: { status: "done", captureStoppedAt: stoppedAt } };

    await passAt(0);
    expect(await passAt(MIN)).toBe(1);

    expect(await settledRow("m_quiet")).toEqual({
      status: "done",
      bot_id: "bot_m_quiet",
      failure_code: null,
      reason: null,
      lost_via: null,
      ended: "true",
      stopped: new Date(stoppedAt).toISOString(),
    });
    await vi.waitFor(() => expect(tail.enqueueEnhance).toHaveBeenCalledWith("m_quiet"));
    delete state.answers.bot_m_quiet;
  });

  it("keeps the first 404's record when the instance has forgotten it by the second", async () => {
    // A bot-service restart between the two probes empties its memory.
    await seed(meeting("m_forgot", { status: "waiting_admission" }));
    state.answers.bot_m_forgot = { answer: "gone", ended: { status: "failed", code: "admission_denied" } };
    await passAt(0);
    state.answers.bot_m_forgot = "gone";

    expect(await passAt(MIN)).toBe(1);
    expect((await settledRow("m_forgot")).failure_code).toBe("admission_denied");
    delete state.answers.bot_m_forgot;
  });

  it("loses to the bot's own failure landing between the probe and the write", async () => {
    await seed(meeting("m_late", { status: "joining" }));
    state.answers.bot_m_late = { answer: "gone", ended: { status: "failed", code: "bad_link" } };
    await passAt(0);
    state.answers.bot_m_late = async () => {
      await sql`update meetings
                   set status = 'failed', failure_code = 'bad_link',
                       data = data || '{"status":"failed","failureCode":"bad_link"}'::jsonb
                 where id = 'm_late'`;
      return { answer: "gone", ended: { status: "failed", code: "bad_link" } };
    };

    expect(await passAt(MIN)).toBe(0);
    expect((await settledRow("m_late")).lost_via).toBeNull();
    delete state.answers.bot_m_late;
  });

  it("still reads a bare 404 from an instance that predates the record as capture_interrupted", async () => {
    await seed(meeting("m_bare", { status: "joining" }));
    state.answers.bot_m_bare = "gone";

    await passAt(0);
    expect(await passAt(MIN)).toBe(1);

    const row = await settledRow("m_bare");
    expect(row).toMatchObject({ status: "failed", failure_code: "capture_interrupted", lost_via: "registry_404" });
    expect(row.stopped).toBeNull();
    delete state.answers.bot_m_bare;
  });
});
