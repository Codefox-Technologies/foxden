import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { decideAutoShare, shouldNudgeShare } from "./auto-share";
import type { AutoShareRule, Meeting, MeetingVisibility } from "./types";
import { AUTO_SHARE_RULES } from "./types";

const RULES: readonly AutoShareRule[] = AUTO_SHARE_RULES;

/**
 * The spec's default matrix, rows 3–8 (rows 1–2 are the manual-dispatch path,
 * which never reaches this module). Each row is one event shape; the expected
 * answer is spelled out per rule so a precedence change can't quietly pass.
 */
const ROWS: {
  row: number;
  name: string;
  input: { orgPeers: number; externals: number; organizerSelf?: boolean; organizerPrivate?: boolean };
  expected: Record<AutoShareRule, MeetingVisibility>;
}[] = [
  {
    row: 3,
    name: "org peers, no externals (the internal team call)",
    input: { orgPeers: 3, externals: 0, organizerSelf: true },
    expected: { internal: "org", all: "org", none: "private" },
  },
  {
    row: 3,
    name: "org peers AND externals (the client call with colleagues)",
    input: { orgPeers: 2, externals: 4, organizerSelf: true },
    expected: { internal: "org", all: "org", none: "private" },
  },
  {
    row: 4,
    name: "no org peers, externals present, organized by me",
    input: { orgPeers: 0, externals: 2, organizerSelf: true },
    expected: { internal: "private", all: "org", none: "private" },
  },
  {
    row: 5,
    name: "no org peers, organizer outside the domain",
    input: { orgPeers: 0, externals: 1, organizerSelf: false },
    expected: { internal: "private", all: "org", none: "private" },
  },
  {
    row: 6,
    name: "solo block, no other attendees",
    input: { orgPeers: 0, externals: 0, organizerSelf: true },
    expected: { internal: "private", all: "org", none: "private" },
  },
  {
    row: 7,
    name: "organizer flagged the event private in their calendar",
    input: { orgPeers: 5, externals: 0, organizerSelf: false, organizerPrivate: true },
    expected: { internal: "private", all: "private", none: "private" },
  },
];

describe("decideAutoShare — the default matrix", () => {
  for (const { row, name, input, expected } of ROWS) {
    for (const rule of RULES) {
      it(`row ${row}: ${name} + rule "${rule}" → ${expected[rule]}`, () => {
        expect(decideAutoShare({ rule, ...input })).toBe(expected[rule]);
      });
    }
  }

  // Row 8 is the rule itself, asserted across every event shape above.
  it("row 8: rule \"none\" is private for every event shape", () => {
    for (const { input } of ROWS) {
      expect(decideAutoShare({ rule: "none", ...input })).toBe("private");
    }
  });

  it("a Google-private event stays private under EVERY rule, including \"all\"", () => {
    for (const rule of RULES) {
      expect(
        decideAutoShare({ rule, orgPeers: 9, externals: 0, organizerSelf: true, organizerPrivate: true })
      ).toBe("private");
    }
  });

  it("mixed attendees — org peers AND externals on the same call — is an org meeting", () => {
    expect(
      decideAutoShare({ rule: "internal", orgPeers: 1, externals: 7, organizerSelf: false })
    ).toBe("org");
  });

  it("externality never decides access: externals alone never promote a meeting", () => {
    for (const externals of [0, 1, 20]) {
      expect(
        decideAutoShare({ rule: "internal", orgPeers: 0, externals, organizerSelf: true })
      ).toBe("private");
    }
  });

  it("a solo event is private under every rule except \"all\"", () => {
    expect(decideAutoShare({ rule: "internal", orgPeers: 0, externals: 0 })).toBe("private");
    expect(decideAutoShare({ rule: "none", orgPeers: 0, externals: 0 })).toBe("private");
    expect(decideAutoShare({ rule: "all", orgPeers: 0, externals: 0 })).toBe("org");
  });

  it("organizerPrivate false/undefined does not suppress an otherwise org meeting", () => {
    expect(decideAutoShare({ rule: "internal", orgPeers: 1, externals: 0 })).toBe("org");
    expect(
      decideAutoShare({ rule: "internal", orgPeers: 1, externals: 0, organizerPrivate: false })
    ).toBe("org");
  });
});

type NudgeMeeting = Pick<
  Meeting,
  "visibility" | "status" | "organizerPrivate" | "shareNudgeDismissedAt"
>;

const nudgeable: NudgeMeeting = { visibility: "private", status: "done" };

describe("decideAutoShare — the org's default decides how widely, not whether", () => {
  // The matrix decides WHETHER to share. `sharedLevel` decides HOW WIDELY. The
  // two were one question while the ladder had two rungs, because "shared"
  // could only mean `org`; with a middle rung an organization can say
  // "auto-shared calls go to admins, not to everybody" without touching a
  // single row of the precedence table above.
  const peerCall = { rule: "internal" as const, orgPeers: 2, externals: 0 };

  it("defaults to org — every install that has never set one is unchanged", () => {
    expect(decideAutoShare(peerCall)).toBe("org");
    expect(decideAutoShare({ ...peerCall, sharedLevel: undefined })).toBe("org");
  });

  it("sends a shared meeting to the level the org chose", () => {
    expect(decideAutoShare({ ...peerCall, sharedLevel: "admins" })).toBe("admins");
    expect(decideAutoShare({ ...peerCall, sharedLevel: "org" })).toBe("org");
  });

  it("applies the level to rule \"all\" too, not only to the org-peer row", () => {
    const soloCall = { rule: "all" as const, orgPeers: 0, externals: 1 };
    expect(decideAutoShare({ ...soloCall, sharedLevel: "admins" })).toBe("admins");
  });

  it("still refuses to share what the matrix says is private, whatever the level", () => {
    // The precedence rules are unchanged and outrank the level entirely: an
    // organizer's private flag and a `none` rule both mean private, and an org
    // default of `org` must not be able to override either.
    expect(decideAutoShare({ ...peerCall, organizerPrivate: true, sharedLevel: "org" })).toBe(
      "private",
    );
    expect(
      decideAutoShare({ rule: "none", orgPeers: 5, externals: 0, sharedLevel: "org" }),
    ).toBe("private");
    expect(
      decideAutoShare({ rule: "internal", orgPeers: 0, externals: 3, sharedLevel: "org" }),
    ).toBe("private");
  });

  it("honours an org that set its default to private — that is a real answer", () => {
    // Not a refusal to be handled: an org that picks `private` as its default
    // has said it wants nothing auto-shared, and the honest reading of that is
    // a private meeting.
    expect(decideAutoShare({ ...peerCall, sharedLevel: "private" })).toBe("private");
  });
});

describe("decideAutoShare — a never-answered rule follows the org's chosen default", () => {
  const peerCall = { rule: null, orgPeers: 2, externals: 0 };

  it("stays private when the org never chose a default", () => {
    expect(decideAutoShare(peerCall)).toBe("private");
    expect(decideAutoShare({ ...peerCall, orgDefault: null })).toBe("private");
  });

  it("lands on the level the org's admin chose", () => {
    expect(decideAutoShare({ ...peerCall, orgDefault: "admins" })).toBe("admins");
    expect(decideAutoShare({ rule: null, orgPeers: 0, externals: 1, orgDefault: "admins" })).toBe("admins");
  });

  it("an explicit \"none\" and an organizer's private flag still outrank the org default", () => {
    expect(decideAutoShare({ ...peerCall, rule: "none", orgDefault: "admins" })).toBe("private");
    expect(decideAutoShare({ ...peerCall, organizerPrivate: true, orgDefault: "org" })).toBe("private");
  });
});

describe("shouldNudgeShare", () => {
  it("nudges a finalized private meeting that had org peers with accounts", () => {
    expect(shouldNudgeShare(nudgeable, 3)).toBe(true);
  });

  it("never nudges an org-visible meeting", () => {
    expect(shouldNudgeShare({ ...nudgeable, visibility: "org" }, 3)).toBe(false);
    // Legacy rows with no visibility read as org — nothing to nudge there either.
    expect(shouldNudgeShare({ ...nudgeable, visibility: undefined }, 3)).toBe(false);
  });

  it("never nudges before the meeting is finalized", () => {
    for (const status of ["upcoming", "scheduled", "in_call", "recording", "failed"] as const) {
      expect(shouldNudgeShare({ ...nudgeable, status }, 3)).toBe(false);
    }
  });

  it("never nudges when nobody on the call has an Arctic account", () => {
    expect(shouldNudgeShare(nudgeable, 0)).toBe(false);
  });

  it("never nudges again once dismissed", () => {
    expect(
      shouldNudgeShare({ ...nudgeable, shareNudgeDismissedAt: "2026-07-29T10:00:00.000Z" }, 3)
    ).toBe(false);
  });

  it("never nudges a Google-private meeting — row 7 is sticky, nudges suppressed", () => {
    expect(shouldNudgeShare({ ...nudgeable, organizerPrivate: true }, 3)).toBe(false);
  });
});

describe("lib/auto-share.ts stays pure and isomorphic", () => {
  it("imports nothing but types — no server-only, DB, calendar or env access", () => {
    // `@codefox/shared/access` joined the list when the two-value union became
    // the suite's three-rung ladder. It belongs here for the same reason
    // `./types` does: it is a TYPE-only edge, erased by `isolatedModules`
    // before anything runs, and the shared package is itself dependency-free by
    // its own test (`packages/shared/tests/access.test.ts`). What this
    // assertion is really guarding is that no VALUE import creeps in, so it
    // checks that too rather than only pinning the list.
    const src = readFileSync(new URL("./auto-share.ts", import.meta.url), "utf8");
    const imports = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
    expect(imports).toEqual(["@codefox/shared/access", "./types", "./types"]);
    // The only VALUE import allowed is `./types`, itself pure and isomorphic.
    // `visibilityOf` comes from there and is a plain function. Everything else —
    // notably the shared package — must be `import type`, or the module stops
    // being importable from a client component, which is the property the
    // describe() names.
    const valueImports = [...src.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)].map(
      (m) => m[1],
    );
    expect(valueImports).toEqual(["./types"]);
    expect(src).not.toContain("process.env");
  });
});
