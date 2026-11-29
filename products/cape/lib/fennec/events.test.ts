import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { analyzedEvent, completedFromRow, transcriptText, type CallRow } from "./events";

/**
 * Plan 06 §3: Cape's builder produces the golden fixtures both ends read (`packages/shared/src/contracts/fixtures`),
 * from a call's facts as the log holds them. Fennec's receiver test parses the same files.
 */
const fixture = (name: string) => JSON.parse(readFileSync(path.join(__dirname, "../../packages/shared/src/contracts/fixtures", name), "utf8"));
const completed = fixture("cape-call-completed.json");
const analyzed = fixture("cape-call-analyzed.json");
const link = { clientId: "cli_x", tenantId: "tnt_x", enabled: true, orgId: "org_codefox_ai", enabledAt: new Date("2026-10-01T00:00:00Z") };
const NO = { humanAnswered: false, contact: false, success: false, optOut: false, terminal: false, callback: false, machine: false };

const answeredRow: CallRow = {
  id: "int_9Kq2RmT4vXa1bC3d", tenant_id: "tnt_x", client_id: "cli_x", direction: "outbound", outcome: "handled",
  started_at: new Date("2026-10-15T09:01:02.000Z"), closed_at: new Date("2026-10-15T09:11:44.000Z"), number_id: "num_x",
  owner_email: "hugo@codefox.ai", caller_e164: "+27821234567", caller_class: "presented", line_e164: "+27105001234",
  att_source: "list", att_source_ref: "lea_x", att_answered_at: new Date("2026-10-15T09:01:14.000Z"), att_result: "answered",
  campaign_id: "cmp_7HnW2pQ9", campaign_name: "October renewals", worklist_kind: null,
  wr_outcome: "interested", wr_label: "Interested", wr_flags: { ...NO, humanAnswered: true, contact: true },
  wr_note: "Wants a quote for three sites; send by Friday.", seg_id: "rsg_4Tb8Lm2Qx9Wc", seg_key: "x.wav", seg_sha: "x",
};

describe("call.completed from a call's facts", () => {
  it("an answered, wrapped-up campaign call is the golden fixture", () => {
    expect(completedFromRow(answeredRow, { agents: [{ joinedAt: new Date("2026-10-15T09:01:10.000Z"), talkMs: 630_000, holdMs: 25_000 }],
      recording: completed.answered.recording, internal: false, fennecContactId: "ct_01JAB2C3D4" },
      { link, now: new Date("2026-10-15T09:12:40.000Z") })).toEqual(completed.answered);
  });

  it("a missed inbound call is the golden fixture: no agent, no answer, no disposition", () => {
    const row: CallRow = { ...answeredRow, id: "int_Missed0000000001", direction: "inbound", outcome: "unserved-unknown",
      started_at: new Date("2026-10-15T18:39:31.000Z"), closed_at: new Date("2026-10-15T18:39:58.000Z"), owner_email: null,
      caller_e164: "+14125550123", att_source: null, att_source_ref: null, att_answered_at: null, att_result: null, campaign_id: null, campaign_name: null,
      wr_outcome: null, wr_label: null, wr_flags: null, wr_note: null, seg_id: null, seg_key: null, seg_sha: null };
    expect(completedFromRow(row, { agents: [], recording: null, internal: false, fennecContactId: null },
      { link, now: new Date("2026-10-15T18:40:05.000Z") })).toEqual(completed.missed);
  });

  it("a voicemail and an outbound call nobody answered say how they ended", () => {
    const missed = { ...answeredRow, direction: "inbound" as const, wr_outcome: null, wr_flags: null, wr_label: null };
    expect(completedFromRow({ ...missed, worklist_kind: "voicemail" }, { agents: [], recording: null, internal: false, fennecContactId: null },
      { link, now: new Date() })).toMatchObject({ result: "voicemail", answeredAt: null, talkSec: 0 });
    for (const [result, expected] of [["busy", "busy"], ["no-answer", "no-answer"], ["cancelled-by-us", "cancelled"], ["invalid-number", "failed"]] as const)
      expect(completedFromRow({ ...answeredRow, wr_outcome: null, wr_flags: null, att_answered_at: null, att_result: result, outcome: result },
        { agents: [], recording: null, internal: false, fennecContactId: null }, { link, now: new Date() })).toMatchObject({ result: expected, answeredAt: null });
  });

  it("refuses an internal call and a client whose link is off — the builder is the last gate", () => {
    const args = { agents: [], recording: null, fennecContactId: null };
    expect(() => completedFromRow(answeredRow, { ...args, internal: true }, { link, now: new Date() })).toThrow(/internal_call/);
    expect(() => completedFromRow(answeredRow, { ...args, internal: false }, { link: { ...link, enabled: false }, now: new Date() })).toThrow(/fennec_link_off/);
  });
});

describe("call.analyzed", () => {
  it("is the golden fixture: the lanes read in time order, the summary's points and its follow-up", () => {
    const channels = [
      { channel: 1 as const, role: "customer" as const, utterances: [{ startMs: 0, endMs: 900, text: "Hello, this is Jane.", lang: "en", confidence: null },
        { startMs: 6000, endMs: 9000, text: "Yes, we'd like a quote for three sites.", lang: "en", confidence: null }] },
      { channel: 2 as const, role: "agent" as const, utterances: [{ startMs: 1200, endMs: 5000, text: "Hi Jane, it's Hugo from Codefox, calling about your renewal.",
        lang: "en", confidence: null }] },
    ];
    expect(analyzedEvent({ link, id: "ana_3Wd9Kx2Lp7Qa", interactionId: "int_9Kq2RmT4vXa1bC3d", channels,
      summary: ["Jane wants a quote for three sites.", "Hugo will send it by Friday."], followUp: "Send Jane a quote for three sites by Friday.",
      now: new Date("2026-10-15T09:14:02.000Z") })).toEqual(analyzed.event);
  });

  it("a transcript with nothing said is no transcript", () => {
    expect(transcriptText([])).toBeNull();
    expect(transcriptText([{ channel: 1, role: "customer", utterances: [{ startMs: 0, endMs: 1, text: "  ", lang: "en", confidence: null }] }])).toBeNull();
  });
});
