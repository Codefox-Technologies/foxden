import { describe, expect, it } from "vitest";
import { mentionsAnyone } from "@/lib/slack/text";
import { planSlackReply, SLACK_REPLY_MAX_CHARACTERS } from "@/lib/slack/reply";

/**
 * Slice 3's two pure pieces: the text a staff reply becomes on its way to a visitor, and whether it goes to the
 * visitor at all.
 *
 * The case that matters most in the whole file is the mention one. A staff member typing "@ana can you check this"
 * into a thread is talking to Ana; relaying that to a paying customer is the one mistake here that cannot be taken
 * back, so it is asserted in both modes and with a `reply:` prefix trying to force it.
 */

describe("mentionsAnyone", () => {
  it.each([
    ["a user", "<@U024BE7LH> look", true],
    ["a labelled user", "<@U024BE7LH|ana> look", true],
    ["here", "<!here> look", true],
    ["channel", "<!channel> look", true],
    ["everyone", "<!everyone> look", true],
    ["a user group", "<!subteam^S123|@support> look", true],
    ["an email address is not a mention", "write to ana@acme.test", false],
    ["a plain at-sign is not a mention", "ask @ana yourself", false],
    ["a link is not a mention", "<https://acme.test>", false],
  ])("%s", (_name, raw, expected) => {
    expect(mentionsAnyone(raw)).toBe(expected);
  });
});

describe("planSlackReply", () => {
  const base = { mode: "visitor" as const, hasFiles: false, late: false };

  it("sends an unprefixed message to the visitor in visitor mode", () => {
    expect(planSlackReply({ ...base, raw: "Monday, promise." })).toEqual({ outcome: "reply", body: "Monday, promise." });
  });

  it("keeps a note: prefixed message in, and strips the prefix", () => {
    expect(planSlackReply({ ...base, raw: "note: chased the warehouse" }))
      .toEqual({ outcome: "note", body: "chased the warehouse", reason: "prefixed" });
  });

  it("accepts the prefix in any case and with odd spacing", () => {
    expect(planSlackReply({ ...base, raw: "  NOTE :  internal" }))
      .toEqual({ outcome: "note", body: "internal", reason: "prefixed" });
  });

  it("keeps everything in by default in note mode", () => {
    expect(planSlackReply({ ...base, mode: "note", raw: "just context" }))
      .toEqual({ outcome: "note", body: "just context", reason: "mode" });
  });

  it("sends only a reply: prefixed message in note mode", () => {
    expect(planSlackReply({ ...base, mode: "note", raw: "reply: Monday, promise." }))
      .toEqual({ outcome: "reply", body: "Monday, promise." });
  });

  // The one that cannot be taken back.
  it("makes a mention a note in visitor mode", () => {
    expect(planSlackReply({ ...base, raw: "<@U024BE7LH> can you check this?" }))
      .toMatchObject({ outcome: "note", reason: "mention" });
  });

  it("makes a mention a note even when reply: tries to force it", () => {
    expect(planSlackReply({ ...base, raw: "reply: <@U024BE7LH> can you check this?" }))
      .toMatchObject({ outcome: "note", reason: "mention" });
  });

  it("makes an @here a note", () => {
    expect(planSlackReply({ ...base, raw: "<!here> anyone know?" })).toMatchObject({ outcome: "note", reason: "mention" });
  });

  it("keeps a late message as a note rather than losing it", () => {
    expect(planSlackReply({ ...base, raw: "Monday, promise.", late: true }))
      .toEqual({ outcome: "note", body: "Monday, promise.", reason: "late" });
  });

  it("refuses a message carrying files, text included", () => {
    expect(planSlackReply({ ...base, raw: "here is the invoice", hasFiles: true }))
      .toMatchObject({ outcome: "refused", reason: "has_files" });
  });

  it("refuses when replying from Slack is off for the inbox", () => {
    expect(planSlackReply({ ...base, mode: "off", raw: "Monday, promise." }))
      .toMatchObject({ outcome: "refused", reason: "replies_off" });
  });

  it("refuses a message that is empty once Slack's formatting is removed", () => {
    expect(planSlackReply({ ...base, raw: "note:   " })).toMatchObject({ outcome: "refused", reason: "empty" });
  });

  it("refuses a reply over the inbox's own length rule, measured on the visitor's copy", () => {
    // Bold markers grow by two characters in conversion, so the raw text is under the limit and the result is not:
    // measuring the raw text here would let a message through that the inbox itself would refuse.
    const inner = "a".repeat(SLACK_REPLY_MAX_CHARACTERS - 1);
    expect(planSlackReply({ ...base, raw: `*${inner}*` })).toMatchObject({ outcome: "refused", reason: "too_long" });
  });

  it("refuses files before it would refuse length, so the words name the real problem", () => {
    expect(planSlackReply({ ...base, raw: "x".repeat(SLACK_REPLY_MAX_CHARACTERS + 1), hasFiles: true }))
      .toMatchObject({ outcome: "refused", reason: "has_files" });
  });
});
