import { describe, it, expect } from "vitest";
import {
  deletedInOrg,
  deletedJoinSlot,
  planEventSync,
  type DeletedCalEvent,
  type DeletedCalRow,
  type ExistingCalRow,
} from "./sync-plan";
import type { UpcomingEvent } from "./calendar";

// Pure module — no vi.mock("server-only"), no stubFetch, no DB. Every test
// below feeds plain objects straight into planEventSync and reads the plan
// back off the result (lib/join-slot.test.ts style).

function row(overrides: Partial<ExistingCalRow> = {}): ExistingCalRow {
  return {
    id: "m_1",
    calendarEventId: "evt_1:2026-07-18T09:00:00.000Z",
    status: "upcoming",
    botId: null,
    startedAt: "2026-07-18T09:00:00.000Z",
    title: "Weekly sync",
    selfResponseStatus: "accepted",
    ...overrides,
  };
}

function event(overrides: Partial<UpcomingEvent> = {}): UpcomingEvent {
  return {
    id: "evt_1",
    status: "confirmed",
    title: "Weekly sync",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    start: "2026-07-18T09:00:00.000Z",
    hasExternalGuest: false,
    organizerPrivate: false,
    attendees: [
      { email: "owner@codefox.ai", responseStatus: "accepted", self: true, isOrgMember: true },
    ],
    ...overrides,
  };
}

describe("planEventSync — create", () => {
  it("creates when a confirmed event has no matching row", () => {
    const plan = planEventSync([event()], [], { truncated: false });
    expect(plan.creates).toEqual([event()]);
    expect(plan.updates).toEqual([]);
    expect(plan.cancels).toEqual([]);
  });

  it("does not create when nothing changed and a row already matches", () => {
    const plan = planEventSync([event()], [row()], { truncated: false });
    expect(plan.creates).toEqual([]);
    expect(plan.updates).toEqual([]);
    expect(plan.cancels).toEqual([]);
  });
});

describe("planEventSync — reschedule", () => {
  it("updates when the row's upcoming and the event's start moved", () => {
    const existingRow = row();
    const movedEvent = event({ start: "2026-07-19T10:00:00.000Z" });

    const plan = planEventSync([movedEvent], [existingRow], { truncated: false });

    expect(plan.updates).toEqual([{ row: existingRow, ev: movedEvent }]);
    expect(plan.creates).toEqual([]);
    expect(plan.cancels).toEqual([]);
  });
});

describe("planEventSync — rename", () => {
  it("updates when the row's upcoming and the event's title changed", () => {
    const existingRow = row();
    const renamedEvent = event({ title: "Weekly sync (renamed)" });

    const plan = planEventSync([renamedEvent], [existingRow], { truncated: false });

    expect(plan.updates).toEqual([{ row: existingRow, ev: renamedEvent }]);
  });
});

describe("planEventSync — RSVP change", () => {
  it("updates when the owner's self-RSVP on the event differs from the row's snapshot", () => {
    const existingRow = row({ selfResponseStatus: "needsAction" });
    const rsvpedEvent = event({
      attendees: [
        { email: "owner@codefox.ai", responseStatus: "declined", self: true, isOrgMember: true },
      ],
    });

    const plan = planEventSync([rsvpedEvent], [existingRow], { truncated: false });

    expect(plan.updates).toEqual([{ row: existingRow, ev: rsvpedEvent }]);
  });

  it("does not update when the self-RSVP is unchanged (undefined on both sides)", () => {
    const existingRow = row({ selfResponseStatus: undefined });
    const noSelfEvent = event({ attendees: [] });

    const plan = planEventSync([noSelfEvent], [existingRow], { truncated: false });

    expect(plan.updates).toEqual([]);
  });
});

describe("planEventSync — restore from cancelled", () => {
  it("updates (restores) when a confirmed event matches a row that was cancelled", () => {
    const cancelledRow = row({ status: "cancelled" });
    const revivedEvent = event();

    const plan = planEventSync([revivedEvent], [cancelledRow], { truncated: false });

    expect(plan.updates).toEqual([{ row: cancelledRow, ev: revivedEvent }]);
    expect(plan.cancels).toEqual([]);
    expect(plan.creates).toEqual([]);
  });
});

describe("planEventSync — cancel by status", () => {
  it("cancels an upcoming row when the matching event comes back cancelled", () => {
    const existingRow = row({ status: "upcoming" });
    const cancelledEvent = event({
      status: "cancelled",
      title: "Meeting",
      meetingUrl: "",
      start: "",
      // Cancelled stubs may drop everything but id + status; other fields
      // are irrelevant to this rule.
    });

    const plan = planEventSync([cancelledEvent], [existingRow], { truncated: false });

    expect(plan.cancels).toEqual([existingRow]);
    expect(plan.updates).toEqual([]);
    expect(plan.creates).toEqual([]);
  });
});

describe("planEventSync — cancel by disappearance", () => {
  it("cancels an upcoming row that's absent from a non-truncated response", () => {
    const existingRow = row({ status: "upcoming" });

    const plan = planEventSync([], [existingRow], { truncated: false });

    expect(plan.cancels).toEqual([existingRow]);
  });

  it("does not cancel a row still present as a confirmed, unchanged event", () => {
    const existingRow = row();
    const plan = planEventSync([event()], [existingRow], { truncated: false });
    expect(plan.cancels).toEqual([]);
  });
});

describe("planEventSync — truncated suppresses ONLY disappearance-cancels", () => {
  it("suppresses the disappearance-cancel when truncated is true", () => {
    const existingRow = row({ status: "upcoming" });

    const plan = planEventSync([], [existingRow], { truncated: true });

    expect(plan.cancels).toEqual([]);
  });

  it("still applies cancel-by-status when truncated is true", () => {
    const existingRow = row({ status: "upcoming" });
    const cancelledEvent = event({ status: "cancelled" });

    const plan = planEventSync([cancelledEvent], [existingRow], { truncated: true });

    expect(plan.cancels).toEqual([existingRow]);
  });

  it("still applies creates and updates when truncated is true", () => {
    const newEvent = event({ id: "evt_new" });
    const existingRow = row();
    const movedEvent = event({ start: "2026-07-20T09:00:00.000Z" });

    const plan = planEventSync([newEvent, movedEvent], [existingRow], { truncated: true });

    expect(plan.creates).toEqual([newEvent]);
    expect(plan.updates).toEqual([{ row: existingRow, ev: movedEvent }]);
  });
});

describe("planEventSync — dispatched/live/done rows are never mutated", () => {
  const untouchableStatuses = [
    "scheduled",
    "joining",
    "waiting_admission",
    "in_call",
    "recording",
    "done",
    "failed",
  ] as const;

  it.each(untouchableStatuses)(
    "a %s row is left alone when its event reschedules, renames, or RSVP-changes",
    (status) => {
      const existingRow = row({ status, botId: status === "scheduled" ? "bot_123" : null });
      const changedEvent = event({
        start: "2026-07-25T09:00:00.000Z",
        title: "Renamed",
        attendees: [
          { email: "owner@codefox.ai", responseStatus: "declined", self: true, isOrgMember: true },
        ],
      });

      const plan = planEventSync([changedEvent], [existingRow], { truncated: false });

      expect(plan.updates).toEqual([]);
      expect(plan.creates).toEqual([]);
      expect(plan.cancels).toEqual([]);
    },
  );

  it.each(untouchableStatuses)("a %s row is left alone when its event cancels", (status) => {
    const existingRow = row({ status, botId: status === "scheduled" ? "bot_123" : null });
    const cancelledEvent = event({ status: "cancelled" });

    const plan = planEventSync([cancelledEvent], [existingRow], { truncated: false });

    expect(plan.cancels).toEqual([]);
    expect(plan.updates).toEqual([]);
  });

  it.each(untouchableStatuses)(
    "a %s row is left alone when its event disappears from a non-truncated response",
    (status) => {
      const existingRow = row({ status, botId: status === "scheduled" ? "bot_123" : null });

      const plan = planEventSync([], [existingRow], { truncated: false });

      expect(plan.cancels).toEqual([]);
    },
  );
});

describe("planEventSync — an instance moved after its old slot was over (rule 6)", () => {
  const NOW = Date.parse("2026-07-19T08:00:00.000Z");
  const tuesday = "2026-07-18T09:00:00.000Z";
  const wednesday = "2026-07-19T09:00:00.000Z";

  it.each(["done", "failed", "not_recorded"] as const)(
    "creates a row at the new time beside a %s row, which stays as it is",
    (status) => {
      const old = row({ status, startedAt: tuesday });
      const plan = planEventSync([event({ start: wednesday })], [old], { truncated: false, nowMs: NOW });
      expect(plan.creates.map((e) => e.start)).toEqual([wednesday]);
      expect(plan.updates).toEqual([]);
    },
  );

  it("matches the row already at the new time on the next tick, not the old one", () => {
    const old = row({ id: "m_tue", status: "failed", startedAt: tuesday });
    const moved = row({
      id: "m_wed",
      calendarEventId: `evt_1:${wednesday}`,
      startedAt: wednesday,
      title: "Old title",
    });
    const plan = planEventSync([event({ start: wednesday })], [old, moved], { truncated: false, nowMs: NOW });
    expect(plan.creates).toEqual([]);
    expect(plan.updates.map((u) => u.row.id)).toEqual(["m_wed"]);
  });

  it("does nothing when the new time is already past the join window", () => {
    const old = row({ status: "failed", startedAt: tuesday });
    const plan = planEventSync([event({ start: "2026-07-19T07:00:00.000Z" })], [old], {
      truncated: false,
      nowMs: NOW,
    });
    expect(plan.creates).toEqual([]);
  });

  it("creates one for a call moved onto a start already gone, while it still runs", () => {
    const old = row({ status: "failed", startedAt: tuesday });
    const plan = planEventSync(
      [event({ start: "2026-07-19T07:45:00.000Z", end: "2026-07-19T08:45:00.000Z" })],
      [old],
      { truncated: false, nowMs: NOW },
    );
    expect(plan.creates).toHaveLength(1);
  });

  it("never spawns a row beside a bot that is still in the call", () => {
    const live = row({ status: "in_call", botId: "bot_1", startedAt: tuesday });
    const plan = planEventSync([event({ start: wednesday })], [live], { truncated: false, nowMs: NOW });
    expect(plan.creates).toEqual([]);
  });
});

describe("planEventSync: a deleted meeting stays deleted (rule 7)", () => {
  const NOW = Date.parse("2026-07-19T08:00:00.000Z");
  const tuesday = "2026-07-18T09:00:00.000Z";
  const wednesday = "2026-07-19T09:00:00.000Z";
  /** The owner deleted Wednesday's meeting before it happened: "no bot for this". */
  const held = new Map([["evt_1", { startedAt: wednesday, finished: false }]]);
  /** The owner deleted Tuesday's not_recorded shell: the record of a slot that is over. */
  const record = new Map([["evt_1", { startedAt: tuesday, finished: true }]]);
  const plan = (start: string, deleted: ReadonlyMap<string, DeletedCalEvent>, existing: ExistingCalRow[] = []) =>
    planEventSync([event({ start })], existing, { truncated: false, nowMs: NOW, deleted });

  it("creates nothing for an event whose upcoming meeting the owner deleted", () => {
    expect(plan(wednesday, held)).toEqual({ creates: [], updates: [], cancels: [] });
  });

  it("keeps it deleted when the organiser moves that instance", () => {
    expect(plan("2026-07-20T09:00:00.000Z", held).creates).toEqual([]);
  });

  it("does not import a deleted finished meeting again at its own slot", () => {
    expect(plan(tuesday, record).creates).toEqual([]);
  });

  it("does not import it at another slot that is already missed", () => {
    expect(plan("2026-07-19T07:00:00.000Z", record).creates).toEqual([]);
  });

  it("gives a deleted finished meeting moved to a slot a bot can still join its row, as rule 6 would", () => {
    expect(plan(wednesday, record).creates.map((e) => e.start)).toEqual([wednesday]);
  });

  it("holds a finished delete everywhere when the planner has no clock", () => {
    const noClock = planEventSync([event({ start: wednesday })], [], { truncated: false, deleted: record });
    expect(noClock.creates).toEqual([]);
  });

  it("creates nothing beside a finished row once the row rule 6 made was deleted", () => {
    const old = row({ status: "not_recorded", startedAt: tuesday });
    expect(plan(wednesday, held, [old])).toEqual({ creates: [], updates: [], cancels: [] });
  });

  it("still diffs a row that remains for the event", () => {
    const existingRow = row();
    const renamed = event({ title: "Weekly sync (renamed)" });
    const diffed = planEventSync([renamed], [existingRow], { truncated: false, nowMs: NOW, deleted: held });
    expect(diffed.updates).toEqual([{ row: existingRow, ev: renamed }]);
  });

  it("changes nothing for an event without a tombstone", () => {
    const other = event({ id: "evt_2" });
    const withMap = planEventSync([event(), other], [], { truncated: false, nowMs: NOW, deleted: held });
    expect(withMap.creates).toEqual([other]);
    const none = planEventSync([event()], [], { truncated: false, nowMs: NOW, deleted: new Map() });
    expect(none).toEqual(planEventSync([event()], [], { truncated: false, nowMs: NOW }));
    expect(none.creates).toEqual([event()]);
  });
});

describe("deletedInOrg: a teammate's delete holds for the org", () => {
  const url = "https://meet.google.com/abc-defg-hij";
  const start = "2026-07-19T09:00:00.000Z";
  const tomb = (over: Partial<DeletedCalRow> = {}): DeletedCalRow => ({
    ownerUserId: "u_teammate",
    eventId: "evt_teammate",
    startedAt: start,
    finished: true,
    joinSlotHash: deletedJoinSlot("org_1", url, start),
    ...over,
  });

  it("matches the same call instance whatever the event id, as the org-wide dedupe does", () => {
    expect(deletedInOrg(event({ start }), "org_1", [tomb()])).toBe(true);
    expect(deletedInOrg(event({ start }), "org_1", [tomb({ finished: false })])).toBe(true);
  });

  it("does not match next week's instance on the same link, or another org", () => {
    expect(deletedInOrg(event({ start: "2026-07-26T09:00:00.000Z" }), "org_1", [tomb()])).toBe(false);
    expect(deletedInOrg(event({ start }), "org_2", [tomb()])).toBe(false);
    expect(deletedInOrg(event({ start }), "org_1", [])).toBe(false);
  });

  it("follows a moved instance by event id only when the deleted row had not finished", () => {
    const moved = event({ id: "evt_teammate", start: "2026-07-20T09:00:00.000Z" });
    expect(deletedInOrg(moved, "org_1", [tomb({ finished: false })])).toBe(true);
    expect(deletedInOrg(moved, "org_1", [tomb()])).toBe(false);
  });

  it("keeps no link in the hash", () => {
    expect(tomb().joinSlotHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("planEventSync — recurring sibling instances don't cross-match", () => {
  it("two instances of the same recurring series (distinct per-instance ids) never pair up", () => {
    // singleEvents=true gives each instance a unique per-instance Google id
    // (e.g. `<recurringEventId>_<RECURRENCE-ID>`), so the calendarEventId
    // (`${id}:${startISO}`) differs per instance even though the series and
    // title are the same.
    const instanceARow: ExistingCalRow = {
      id: "m_instanceA",
      calendarEventId: "abc123_20260718T090000Z:2026-07-18T09:00:00.000Z",
      status: "upcoming",
      botId: null,
      startedAt: "2026-07-18T09:00:00.000Z",
      title: "Weekly sync",
      selfResponseStatus: "accepted",
    };
    const instanceBEvent: UpcomingEvent = {
      id: "abc123_20260725T090000Z",
      status: "confirmed",
      title: "Weekly sync",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      start: "2026-07-25T09:00:00.000Z",
      hasExternalGuest: false,
      organizerPrivate: false,
    };

    const plan = planEventSync([instanceBEvent], [instanceARow], { truncated: false });

    // instance B has no matching row (different bare id) — a plain create,
    // never mistaken for an update to instance A's row.
    expect(plan.creates).toEqual([instanceBEvent]);
    expect(plan.updates).toEqual([]);
    // instance A's own occurrence is absent from this fetch (a different
    // instance was returned instead) — disappearance-cancels it, which is
    // correct and independent of the create above.
    expect(plan.cancels).toEqual([instanceARow]);
  });

  it("keeps updating the right instance when both siblings are present", () => {
    const instanceARow: ExistingCalRow = {
      id: "m_instanceA",
      calendarEventId: "abc123_20260718T090000Z:2026-07-18T09:00:00.000Z",
      status: "upcoming",
      botId: null,
      startedAt: "2026-07-18T09:00:00.000Z",
      title: "Weekly sync",
      selfResponseStatus: "accepted",
    };
    const instanceBRow: ExistingCalRow = {
      id: "m_instanceB",
      calendarEventId: "abc123_20260725T090000Z:2026-07-25T09:00:00.000Z",
      status: "upcoming",
      botId: null,
      startedAt: "2026-07-25T09:00:00.000Z",
      title: "Weekly sync",
      selfResponseStatus: "accepted",
    };
    const instanceAEventRescheduled: UpcomingEvent = {
      id: "abc123_20260718T090000Z",
      status: "confirmed",
      title: "Weekly sync",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      start: "2026-07-18T11:00:00.000Z", // moved 2h
      hasExternalGuest: false,
      organizerPrivate: false,
    };
    const instanceBEventUnchanged: UpcomingEvent = {
      id: "abc123_20260725T090000Z",
      status: "confirmed",
      title: "Weekly sync",
      meetingUrl: "https://meet.google.com/abc-defg-hij",
      start: "2026-07-25T09:00:00.000Z",
      hasExternalGuest: false,
      organizerPrivate: false,
      attendees: [
        { email: "owner@codefox.ai", responseStatus: "accepted", self: true, isOrgMember: true },
      ],
    };

    const plan = planEventSync(
      [instanceAEventRescheduled, instanceBEventUnchanged],
      [instanceARow, instanceBRow],
      { truncated: false },
    );

    expect(plan.updates).toEqual([{ row: instanceARow, ev: instanceAEventRescheduled }]);
    expect(plan.creates).toEqual([]);
    expect(plan.cancels).toEqual([]);
  });
});

describe("planEventSync — bare-id extraction splits on the FIRST colon", () => {
  it("matches correctly even though the ISO suffix contains multiple colons", () => {
    // "evt_1" is the bare id; "2026-07-18T09:00:00.000Z" (after the first ':')
    // contains two more colons of its own — a naive lastIndexOf/split(':')
    // would misparse this.
    const existingRow = row({
      calendarEventId: "evt_1:2026-07-18T09:00:00.000Z",
    });
    const sameEvent = event({ id: "evt_1" });

    const plan = planEventSync([sameEvent], [existingRow], { truncated: false });

    // Matched correctly (no change) — proves the id half of the key was
    // read as "evt_1", not "evt_1:2026-07-18T09" or similar.
    expect(plan.creates).toEqual([]);
    expect(plan.updates).toEqual([]);
    expect(plan.cancels).toEqual([]);
  });

  it("would misfire as a spurious create if the id were split on the wrong colon (regression guard)", () => {
    // A Google id genuinely never contains ':', so this test just pins the
    // documented contract: only text before the FIRST colon is the match key.
    const existingRow = row({ calendarEventId: "evt_42:2026-01-01T00:00:00.000Z" });
    const matchingEvent = event({ id: "evt_42", start: "2026-01-01T00:00:00.000Z" });

    const plan = planEventSync([matchingEvent], [existingRow], { truncated: false });

    expect(plan.creates).toEqual([]);
    expect(plan.cancels).toEqual([]);
  });
});
