import { describe, expect, it } from "vitest";
import { eligibility, type EligibilityFacts } from "./eligibility";
import { EXCLUDED_REASONS, EXCLUDED_WORDS, FAILURE_CODES, FAILURE_WORDS, aiChipText, modelWords } from "./words";

// A two-channel call that may go: every test changes one fact and names the reason it gives.
const call = (over: Partial<EligibilityFacts> = {}): EligibilityFacts => ({
  policy: { transcribe: true }, backupsSafe: true, audioDeleted: false, numberAiEnabled: true, queueAiEnabled: [true],
  importState: "imported", recordingState: "imported", profile: { declaredChannels: 2, channelIdentity: "guaranteed", topologies: ["inbound-main-customer"] },
  pauses: { placed: 0, unverified: 0, notPlaced: 0 }, releasedFromReview: false, cardDetails: false, neverSend: false, speechMs: 42_000, ...over });

describe("AI eligibility (plan 05 A1): every reason, decided at import", () => {
  it("an eligible call goes — to Foxden Admin's gateway, the one way Cape transcribes (no route to pin, no budget of Cape's own)", () => {
    expect(eligibility(call())).toEqual({ eligible: true });
  });
  it("a voicemail (one channel, the caller alone) goes too", () => {
    expect(eligibility(call({ profile: { declaredChannels: 1, channelIdentity: "none", topologies: ["inbound-voicemail"] } })).eligible).toBe(true);
  });
  it.each<[string, Partial<EligibilityFacts>]>([
    ["ai_off", { policy: null }],
    ["ai_off", { policy: { transcribe: false } }],
    // A5, continuous (review 7b): while recordings are not backed up and the provider deletes its copies.
    ["backups_not_safe", { backupsSafe: false }],
    // Review 7b I1: retention took the audio.
    ["audio_deleted", { audioDeleted: true }],
    ["number_off", { numberAiEnabled: false }],
    ["queue_off", { queueAiEnabled: [true, false] }],
    ["refusal_unverified", { recordingState: "capture-refused-unverified" }],
    ["recording_failed", { importState: "failed", recordingState: "failed" }],
    ["recording_failed", { importState: "quarantined" }],
    // Stage 5d: a pause never proven keeps the whole segment away; so does one the import could not place (quarantined).
    ["pause_unverified", { pauses: { placed: 1, unverified: 1, notPlaced: 0 } }],
    ["pause_not_found", { pauses: { placed: 0, unverified: 0, notPlaced: 1 }, importState: "quarantined" }],
    ["pause_unverified", { pauses: { placed: 0, unverified: 1, notPlaced: 1 }, importState: "quarantined" }],
    ["recording_failed", { pauses: { placed: 0, unverified: 1, notPlaced: 1 }, importState: "failed", recordingState: "failed" }],
    // Review 7c M-5: released from review, whatever its pauses say.
    ["held_for_review", { releasedFromReview: true }],
    ["held_for_review", { releasedFromReview: true, pauses: { placed: 0, unverified: 0, notPlaced: 1 } }],
    ["attribution_suspect", { importState: "attribution_suspect" }],
    ["no_channel_identity", { profile: { declaredChannels: 2, channelIdentity: "join-order-derived", topologies: [] } }],
    ["no_channel_identity", { profile: { declaredChannels: 1, channelIdentity: "none", topologies: ["outbound"] } }],
    ["card_details", { cardDetails: true }],
    ["never_send", { neverSend: true }],
    ["too_little_speech", { speechMs: 2_900 }],
    ["card_details", { cardDetails: true, pauses: { placed: 1, unverified: 0, notPlaced: 0 } }],
  ])("%s", (reason, over) => {
    expect(eligibility(call(over))).toEqual({ eligible: false, reason });
  });
  it("stage 5d: verified pauses the import placed do not keep a call away — their spans are cut from what is sent", () => {
    expect(eligibility(call({ pauses: { placed: 2, unverified: 0, notPlaced: 0 } }))).toEqual({ eligible: true });
  });
  it("AI off is the reason whatever else is true — nothing else is weighed", () => {
    expect(eligibility(call({ policy: null, neverSend: true, speechMs: 0, numberAiEnabled: false }))).toEqual({ eligible: false, reason: "ai_off" });
  });
  it("speech not yet measured (the import) is not too little speech — the job measures it before it sends", () => {
    expect(eligibility(call({ speechMs: null })).eligible).toBe(true);
  });
  it("a missing number record is not a switched-off number", () => {
    expect(eligibility(call({ numberAiEnabled: null, queueAiEnabled: [] })).eligible).toBe(true);
  });
  it("every reason is worded on the call", () => {
    for (const reason of EXCLUDED_REASONS) expect(EXCLUDED_WORDS[reason]).toMatch(/\w/);
    expect(aiChipText({ state: "excluded", excludedReason: "ai_off", failureCode: null })).toBe("Not sent to AI · AI is off");
    expect(aiChipText({ state: "failed", excludedReason: null, failureCode: "route_down" })).toBe("AI failed · Transcription was unavailable");
    expect(aiChipText({ state: "failed", excludedReason: null, failureCode: "route_unconfigured" })).toBe("AI failed · Transcripts aren't set up: connect Foxden Admin, or give Cape its own transcription key");
    expect(aiChipText({ state: "ready", excludedReason: null, failureCode: null })).toBe("Transcript ready");
  });
});

describe("0083: what Foxden Admin decides, in words", () => {
  it("a calls' older exclusions and failures (a budget, a pinned route or model) still read in words, though nothing gives them now", () => {
    for (const code of FAILURE_CODES) expect(FAILURE_WORDS[code]).toMatch(/\w/);
    expect(aiChipText({ state: "excluded", excludedReason: "budget_exhausted", failureCode: null })).toBe("Not sent to AI · This month's AI budget is spent");
    expect(aiChipText({ state: "failed", excludedReason: null, failureCode: "llm_model_mismatch" })).toMatch(/^AI failed · The summary came from a model/);
  });
  it("a model id reads as its name, and any other vendor's id as itself — no list of models here", () => {
    expect(modelWords("claude-sonnet-5")).toBe("Claude Sonnet 5");
    expect(modelWords("claude-haiku-4-5")).toBe("Claude Haiku 4.5");
    expect(modelWords("claude-opus-5-5")).toBe("Claude Opus 5.5");
    expect(modelWords("whisper-large-v3-turbo")).toBe("whisper-large-v3-turbo");
    expect(modelWords("gemini-2.5-pro")).toBe("gemini-2.5-pro");
  });
});
