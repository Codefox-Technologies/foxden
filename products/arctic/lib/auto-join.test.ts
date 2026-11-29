import { describe, it, expect } from "vitest";
import {
  decideAutoJoin,
  dispatchTiming,
  shouldDispatch,
  DISPATCH_LEAD_MS,
  DISPATCH_GRACE_MS,
} from "./auto-join";
import type { AutoJoinRule, Meeting } from "./types";

const RULES: AutoJoinRule[] = ["all", "organizer_only", "none"];
const INTERNALS = [false, true];

function expectedJoin(rule: AutoJoinRule, internal: boolean, organizerSelf: boolean): boolean {
  // An internal call is its organizer's to record, whatever the invitee's rule.
  if (internal && !organizerSelf) return false;
  switch (rule) {
    case "all":
      return true;
    case "none":
      return false;
    case "organizer_only":
      return organizerSelf === true;
  }
}

const EXPECTED_REASON: Record<AutoJoinRule, string> = {
  all: "rule_all",
  none: "rule_none",
  organizer_only: "rule_organizer_only",
};

describe("decideAutoJoin — full rule x internal x organizerSelf matrix", () => {
  for (const rule of RULES) {
    for (const internal of INTERNALS) {
      for (const organizerSelf of [true, false]) {
        it(`rule=${rule} internal=${internal} organizerSelf=${organizerSelf}`, () => {
          const result = decideAutoJoin({ rule, internal, organizerSelf });
          expect(result.join).toBe(expectedJoin(rule, internal, organizerSelf));
          expect(result.reason).toBe(
            internal && !organizerSelf ? "internal_not_organizer" : EXPECTED_REASON[rule],
          );
        });
      }
    }
  }
});

describe("decideAutoJoin — override precedence (absolute, trumps declined and the rule)", () => {
  for (const rule of RULES) {
    it(`override "join" wins over a declined RSVP under rule=${rule}`, () => {
      const result = decideAutoJoin({
        rule,
        override: "join",
        organizerSelf: false,
        selfResponseStatus: "declined",
      });
      expect(result).toEqual({ join: true, reason: "override_join" });
    });

    it(`override "skip" wins over rule=${rule} even when accepted/organizer`, () => {
      const result = decideAutoJoin({
        rule,
        override: "skip",
        organizerSelf: true,
        selfResponseStatus: "accepted",
      });
      expect(result).toEqual({ join: false, reason: "override_skip" });
    });
  }
});

describe("decideAutoJoin: internal calls belong to their organizer", () => {
  for (const rule of RULES) {
    it(`an invitee's rule=${rule} never brings the bot into an internal call`, () => {
      expect(decideAutoJoin({ rule, internal: true, organizerSelf: false })).toEqual({
        join: false,
        reason: "internal_not_organizer",
      });
    });
    it(`an unknown organizer counts as not agreeing under rule=${rule}`, () => {
      expect(decideAutoJoin({ rule, internal: true }).join).toBe(false);
    });
  }

  it("an invitee's own join override does not bring it in either", () => {
    expect(
      decideAutoJoin({ rule: "all", override: "join", internal: true, organizerSelf: false }),
    ).toEqual({ join: false, reason: "internal_not_organizer" });
  });

  it("the organizer's own rule still decides", () => {
    expect(decideAutoJoin({ rule: "all", internal: true, organizerSelf: true }).join).toBe(true);
    expect(decideAutoJoin({ rule: "none", internal: true, organizerSelf: true }).join).toBe(false);
  });

  it("an external call is unaffected by who organizes it", () => {
    expect(decideAutoJoin({ rule: "all", internal: false, organizerSelf: false }).join).toBe(true);
  });
});

describe("decideAutoJoin — declined skip (no override)", () => {
  for (const rule of RULES) {
    it(`a declined RSVP skips regardless of rule=${rule}`, () => {
      const result = decideAutoJoin({
        rule,
        organizerSelf: true,
        selfResponseStatus: "declined",
      });
      expect(result).toEqual({ join: false, reason: "declined" });
    });
  }
});

describe("dispatchTiming boundaries", () => {
  const START = "2026-07-17T12:00:00.000Z";
  const startMs = Date.parse(START);

  it("is early 1ms outside the lead window", () => {
    expect(dispatchTiming(START, startMs - DISPATCH_LEAD_MS - 1)).toBe("early");
  });

  it("is due exactly at the lead boundary", () => {
    expect(dispatchTiming(START, startMs - DISPATCH_LEAD_MS)).toBe("due");
  });

  it("is due 1ms inside the lead window", () => {
    expect(dispatchTiming(START, startMs - DISPATCH_LEAD_MS + 1)).toBe("due");
  });

  it("is due 1ms inside the grace window", () => {
    expect(dispatchTiming(START, startMs + DISPATCH_GRACE_MS - 1)).toBe("due");
  });

  it("is due exactly at the grace boundary", () => {
    expect(dispatchTiming(START, startMs + DISPATCH_GRACE_MS)).toBe("due");
  });

  it("is missed 1ms outside the grace window", () => {
    expect(dispatchTiming(START, startMs + DISPATCH_GRACE_MS + 1)).toBe("missed");
  });
});

describe("shouldDispatch", () => {
  const NOW = Date.parse("2026-07-17T12:00:00.000Z");
  const DUE_START = new Date(NOW).toISOString(); // delta 0 -> "due"

  type MeetingInput = Pick<
    Meeting,
    | "status"
    | "botId"
    | "startedAt"
    | "durationSec"
    | "invitedAttendees"
    | "autoJoinOverride"
    | "organizerSelf"
    | "selfResponseStatus"
  >;

  function baseMeeting(overrides: Partial<MeetingInput> = {}): MeetingInput {
    return {
      status: "upcoming",
      botId: null,
      startedAt: DUE_START,
      durationSec: 3600,
      autoJoinOverride: undefined,
      organizerSelf: true,
      selfResponseStatus: undefined,
      ...overrides,
    };
  }

  it("true for a due, undispatched upcoming meeting the rule allows", () => {
    expect(shouldDispatch(baseMeeting(), "all", NOW)).toBe(true);
  });

  it("false when status is not \"upcoming\"", () => {
    expect(shouldDispatch(baseMeeting({ status: "scheduled" }), "all", NOW)).toBe(false);
  });

  it("false when botId is already set", () => {
    expect(shouldDispatch(baseMeeting({ botId: "bot_123" }), "all", NOW)).toBe(false);
  });

  it("false when timing is early", () => {
    const earlyStart = new Date(NOW + DISPATCH_LEAD_MS + 60_000).toISOString();
    expect(shouldDispatch(baseMeeting({ startedAt: earlyStart }), "all", NOW)).toBe(false);
  });

  it("false when timing is missed", () => {
    const missedStart = new Date(NOW - DISPATCH_GRACE_MS - 60_000).toISOString();
    expect(shouldDispatch(baseMeeting({ startedAt: missedStart }), "all", NOW)).toBe(false);
  });

  it("false when the rule decides skip", () => {
    expect(shouldDispatch(baseMeeting(), "none", NOW)).toBe(false);
  });

  // ARC-76: auto-join is the default and a single meeting is the opt-out.
  it("false for a due meeting the owner opted out of, under the default rule", () => {
    expect(shouldDispatch(baseMeeting({ autoJoinOverride: "skip" }), "all", NOW)).toBe(false);
  });

  it("true for a due meeting the owner opted in to, under rule none", () => {
    expect(shouldDispatch(baseMeeting({ autoJoinOverride: "join" }), "none", NOW)).toBe(true);
  });

  describe("a calendar change that lands mid-call", () => {
    const tenMinutesGone = new Date(NOW - DISPATCH_GRACE_MS - 20_000).toISOString();

    it("goes late when the sync only just learned of it", () => {
      const m = baseMeeting({ startedAt: tenMinutesGone });
      expect(shouldDispatch(m, "all", NOW)).toBe(false);
      expect(shouldDispatch(m, "all", NOW, { calendarJustChanged: true })).toBe(true);
    });

    it("not with under five minutes of the call left", () => {
      const m = baseMeeting({ startedAt: tenMinutesGone, durationSec: 14 * 60 });
      expect(shouldDispatch(m, "all", NOW, { calendarJustChanged: true })).toBe(false);
    });

    it("still answers to the owner's rule", () => {
      const m = baseMeeting({ startedAt: tenMinutesGone, autoJoinOverride: "skip" });
      expect(shouldDispatch(m, "all", NOW, { calendarJustChanged: true })).toBe(false);
    });
  });
});
