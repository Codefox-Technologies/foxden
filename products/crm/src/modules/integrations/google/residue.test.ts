import { describe, expect, it } from "vitest";
import { isResidue, type SyncedEmailRow } from "./residue";

describe("isResidue", () => {
  // A row the sync wrote, outbound, from a connected mailbox: the shape that is
  // undecided by the keep-rules and therefore decided by Gmail's verdict alone.
  const outbound = (over: Partial<SyncedEmailRow> = {}): SyncedEmailRow => ({
    ledgerId: "gsi_1",
    userId: "usr_1",
    activityId: "act_1",
    gmailId: "1a0388a4f254ef5a",
    provider: "google",
    outlookId: null,
    contactId: "cnt_1",
    contactName: "Cole Whitfield",
    mailbox: "hugo@codefox.ai",
    title: "Email — Where the five days actually go",
    occurredAt: new Date("2026-08-25T10:49:43Z"),
    source: "gmail-sync",
    participants: ["hugo@codefox.ai", "cole@northwindcapital.example"],
    ...over,
  });

  it("counts a row Gmail no longer resolves", () => {
    expect(isResidue(outbound(), "missing")).toBe(true);
  });

  it("counts a row Gmail still calls a draft", () => {
    expect(isResidue(outbound(), "draft")).toBe(true);
  });

  it("leaves a real message alone", () => {
    // The exact pair on Cole Whitfield's timeline: two rows, one subject, five
    // minutes apart. The 10:54 send is real and must survive the same press
    // that takes the 10:49 draft off.
    expect(isResidue(outbound(), "real")).toBe(false);
  });

  it("never widens a bulk delete when the mailbox could not be asked", () => {
    // A disconnected mailbox answers `error` for every one of its rows. If that
    // counted, one press would delete a whole mailbox's history at the exact
    // moment nobody can verify any of it.
    expect(isResidue(outbound(), "error")).toBe(false);
    expect(isResidue(outbound(), "unknown")).toBe(false);
    expect(isResidue(outbound(), undefined)).toBe(false);
  });

  it("respects the keep-rules even when Gmail has lost the id", () => {
    // Inbound: the sender is not the synced mailbox, so it was never our draft.
    expect(isResidue(outbound({ participants: ["cole@northwindcapital.example", "hugo@codefox.ai"] }), "missing"))
      .toBe(false);
    // Hand-imported: a rep put this on the timeline by pressing a button.
    expect(isResidue(outbound({ source: "gmail-import" }), "missing")).toBe(false);
  });

  // An Outlook row the sync wrote is decided the same way, by what Outlook says.
  it("reads an Outlook sync row like a Gmail one", () => {
    const row = outbound({ provider: "microsoft", gmailId: null, outlookId: "AAkALg", source: "outlook-sync" });
    expect(isResidue(row, "missing")).toBe(true);
    expect(isResidue({ ...row, source: "outlook-import" }, "missing")).toBe(false);
  });
});
