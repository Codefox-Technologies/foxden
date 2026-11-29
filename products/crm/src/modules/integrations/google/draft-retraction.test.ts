import { describe, expect, it } from "vitest";
import {
  direction,
  keepReason,
  mailDirection,
  oneLine,
  parseOnlyIds,
  planMissingRetraction,
  type MissingRow,
} from "./draft-retraction";

const row = (over: Partial<MissingRow> = {}): MissingRow => ({
  ledgerId: "gsi_1",
  userId: "usr_rep",
  contactId: "cnt_1",
  contactName: "Ada Lovelace",
  mailbox: "rep@codefox.ai",
  title: "Email — Ahead of the 2nd",
  occurredAt: new Date("2026-08-25T09:00:00Z"),
  source: "gmail-sync",
  participants: ["rep@codefox.ai", "ada@acme.com"],
  body: "Hi Ada,",
  ...over,
});

describe("direction", () => {
  it("outbound when the sender is the mailbox it synced from", () => {
    expect(direction(row())).toBe("out");
  });

  it("inbound when it is anyone else", () => {
    expect(direction(row({ participants: ["ada@acme.com", "rep@codefox.ai"] }))).toBe("in");
  });

  it("ignores case and stray whitespace on both sides", () => {
    expect(direction(row({ participants: [" REP@Codefox.ai "], mailbox: "rep@codefox.ai" }))).toBe(
      "out",
    );
  });

  it("unknown when the mailbox is gone or the row has no sender", () => {
    // A disconnected connection has no account_email, and an activity written
    // before participants were populated has no sender.
    expect(direction(row({ mailbox: null }))).toBeNull();
    expect(direction(row({ participants: [] }))).toBeNull();
    expect(direction(row({ participants: [""] }))).toBeNull();
  });
});

describe("keepReason", () => {
  it("keeps inbound mail — a draft is something we wrote", () => {
    expect(keepReason(row({ participants: ["ada@acme.com"] }))).toBe("inbound");
  });

  it("keeps a hand-import — the bug being cleaned up is the sync's", () => {
    expect(keepReason(row({ source: "gmail-import" }))).toBe("hand-imported");
  });

  it("an outbound sync row is for a person to decide, not a rule", () => {
    expect(keepReason(row())).toBeNull();
  });

  it("does not keep a row just because the direction is unknown", () => {
    // Unknown must not become a silent KEEP: a kept row is a row nobody looks
    // at again, and these are exactly the rows Bastian is still seeing.
    expect(keepReason(row({ mailbox: null }))).toBeNull();
  });
});

describe("planMissingRetraction", () => {
  it("clusters by contact and mailbox, oldest first", () => {
    // The shape production actually has: one draft re-saved four times, each
    // save minting a new message id and a new subject.
    const titles = ["Ahead of the 2nd", "Ahead of our next session", "Globex scoping", ""];
    const rows = titles.map((title, i) =>
      row({
        ledgerId: `gsi_${i}`,
        title,
        occurredAt: new Date(Date.UTC(2026, 7, 25, 12 - i)), // deliberately reversed
      }),
    );

    const plan = planMissingRetraction(rows);
    expect(plan.clusters).toHaveLength(1);
    expect(plan.clusters[0]?.rows.map((r) => r.ledgerId)).toEqual([
      "gsi_3",
      "gsi_2",
      "gsi_1",
      "gsi_0",
    ]);
    expect(plan.decide).toHaveLength(4);
    expect(plan.keep).toHaveLength(0);
  });

  it("separates the same contact seen from two mailboxes", () => {
    // The ledger key has no user in it, but the ledger ROW does — two reps on
    // one thread are two rows, and only one of them owns each mail.
    const plan = planMissingRetraction([
      row({ ledgerId: "a", userId: "usr_1", mailbox: "one@codefox.ai", participants: ["one@codefox.ai"] }),
      row({ ledgerId: "b", userId: "usr_2", mailbox: "two@codefox.ai", participants: ["two@codefox.ai"] }),
    ]);
    expect(plan.clusters).toHaveLength(2);
  });

  it("splits keep from decide, and every row lands in exactly one", () => {
    const rows = [
      row({ ledgerId: "out" }),
      row({ ledgerId: "in", participants: ["ada@acme.com"] }),
      row({ ledgerId: "imported", source: "gmail-import" }),
    ];
    const plan = planMissingRetraction(rows);
    expect(plan.keep.map((k) => [k.row.ledgerId, k.reason])).toEqual([
      ["in", "inbound"],
      ["imported", "hand-imported"],
    ]);
    expect(plan.decide.map((r) => r.ledgerId)).toEqual(["out"]);
    expect(plan.keep.length + plan.decide.length).toBe(rows.length);
  });

  it("returns nothing for nothing", () => {
    expect(planMissingRetraction([])).toEqual({ clusters: [], keep: [], decide: [] });
  });
});

describe("oneLine", () => {
  it("flattens newlines so one body cannot break the report's shape", () => {
    expect(oneLine("Hi Ada,\n\nAhead of\tthe 2nd.\n", 100)).toBe("Hi Ada, Ahead of the 2nd.");
  });

  it("caps with an ellipsis", () => {
    expect(oneLine("x".repeat(50), 10)).toBe(`${"x".repeat(10)}…`);
  });

  it("leaves a short body alone", () => {
    expect(oneLine("short", 10)).toBe("short");
  });
});

describe("parseOnlyIds", () => {
  it("reads a comma list", () => {
    expect(parseOnlyIds(["--apply", "--only", "gsi_a,gsi_b"])).toEqual(
      new Set(["gsi_a", "gsi_b"]),
    );
  });

  it("null when the flag is absent", () => {
    expect(parseOnlyIds(["--apply"])).toBeNull();
  });

  it("does not eat the next flag when the value is missing", () => {
    // `--only --apply` must not read "--apply" as a ledger id and then retract
    // nothing while claiming a narrowed run.
    expect(parseOnlyIds(["--only", "--apply"])).toBeNull();
    expect(parseOnlyIds(["--apply", "--only"])).toBeNull();
  });

  it("tolerates spacing and trailing commas without minting empty ids", () => {
    expect(parseOnlyIds(["--only", " gsi_a , gsi_b , "])).toEqual(new Set(["gsi_a", "gsi_b"]));
    expect(parseOnlyIds(["--only", ",,,"])).toBeNull();
  });
});

describe("mailDirection", () => {
  it("is outbound from the synced mailbox, inbound from anyone else, and unknown without both", () => {
    expect(mailDirection(" Rep@Team.test ", "rep@team.test")).toBe("outbound");
    expect(mailDirection("buyer@acme.test", "rep@team.test")).toBe("inbound");
    expect(mailDirection(null, "rep@team.test")).toBeNull();
    expect(mailDirection("buyer@acme.test", null)).toBeNull();
  });

  it("counts a message any teammate sent as outbound, in whichever mailbox reads it", () => {
    const team = new Map([["bastian@team.test", "usr_a"], ["rep@team.test", "usr_b"]]);
    expect(mailDirection("Bastian@team.test", "rep@team.test", team)).toBe("outbound");
    expect(mailDirection("bastian@team.test", null, team)).toBe("outbound");
    expect(mailDirection("buyer@acme.test", null, team)).toBe("inbound");
  });
});
