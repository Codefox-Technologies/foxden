import { describe, expect, it } from "vitest";
import { buildAgentPlan } from "@/lib/engine/plan/agent";
import { buildInboundPlan, openInboundPlan, sealInboundPlan } from "@/lib/engine/plan/inbound";
import { buildMenuPlan, parseNumberRouting } from "@/lib/engine/plan/menu";
import { buildVoicemailPlan, sayBoundSeconds, type VoicemailReason } from "@/lib/engine/plan/voicemail";
import { DEFAULT_NOTICE_TEXT } from "@/lib/recording/notice";
import { fallbackBinDocument, hangupBinDocument } from "./fallback-bin";
import { document, twiml } from "./twiml";
import { renderAgentDocument, renderInboundDocument, renderMenuDocument, renderVoicemailDocument } from "./render";

/**
 * Driver slice 0 golden: every document Cape hands Twilio, rendered from a
 * committed-plan fixture, byte for byte. Written against the pre-driver code
 * and kept unchanged through the move behind `VoiceDriver` — a diff here is a
 * behaviour change, not a refactor.
 */
const BASE = "https://calls.test.invalid";
const ids = { interactionId: "int_aaaaaaaaaaaaaaaa", mediaSessionId: "med_aaaaaaaaaaaaaaaa", legId: "leg_aaaaaaaaaaaaaaaa",
  admissionId: "adm_aaaaaaaaaaaaaaaa", operationId: "opr_aaaaaaaaaaaaaaaa", commandId: "cmd_aaaaaaaaaaaaaaaa", routingGeneration: 1 };
const golden = (name: string) => `./__golden__/${name}.xml`;

describe("driver slice 0 golden: rendered TwiML", () => {
  it("inbound join, plain", async () => {
    const plan = buildInboundPlan({ ...ids, planRevision: 1, baseUrl: BASE, maxLegSeconds: 14400, actionToken: "A".repeat(43) });
    await expect(renderInboundDocument(plan)).toMatchFileSnapshot(golden("inbound"));
  });
  it("inbound join, with a region, a trailing-slash base, a greeting and a pause", async () => {
    const plan = buildInboundPlan({ ...ids, planRevision: 2, baseUrl: `${BASE}/`, region: "ie1", maxLegSeconds: 600, actionToken: "b-_".repeat(14) + "c",
      prejoin: [{ kind: "say", text: "We're open & glad <you> called.", seconds: 6 }, { kind: "pause", seconds: 2 }] });
    await expect(renderInboundDocument(plan)).toMatchFileSnapshot(golden("inbound-region-prejoin"));
  });
  it("inbound join with the welcome and then the recording notice (0079): the caller hears both before the conference", async () => {
    const plan = buildInboundPlan({ ...ids, planRevision: 1, baseUrl: BASE, maxLegSeconds: 14400, actionToken: "A".repeat(43),
      prejoin: [{ kind: "say", text: "Thanks for calling Codefox.", seconds: sayBoundSeconds("Thanks for calling Codefox.") },
        { kind: "say", text: DEFAULT_NOTICE_TEXT, seconds: sayBoundSeconds(DEFAULT_NOTICE_TEXT) }] });
    await expect(renderInboundDocument(plan)).toMatchFileSnapshot(golden("inbound-recording-notice"));
  });
  it("an inbound plan sealed before the seam (v1, TwiML-spelled member) opens to the neutral plan and renders the same bytes", async () => {
    const plan = buildInboundPlan({ ...ids, planRevision: 2, baseUrl: `${BASE}/`, region: "ie1", maxLegSeconds: 600, actionToken: "b-_".repeat(14) + "c",
      prejoin: [{ kind: "say", text: "We're open & glad <you> called.", seconds: 6 }, { kind: "pause", seconds: 2 }] });
    // Exactly what the v1 builder stored in `dial.conference` (conferenceVerbAttributes).
    const v1Conference = { statusCallback: `${BASE}/api/voice/conference-status`, statusCallbackEvent: "start end join leave mute hold speaker",
      statusCallbackMethod: "POST", endConferenceOnExit: "true", startConferenceOnEnter: "true", muted: "false",
      participantLabel: ids.legId, beep: "false", region: "ie1" };
    const v1 = { ...plan, version: 1, dial: { ...plan.dial, conference: v1Conference } };
    const secret = "test-only-plan-key".repeat(3);
    const opened = openInboundPlan(sealInboundPlan(v1 as never, secret), secret);
    expect(opened).toEqual(plan);
    await expect(renderInboundDocument(opened)).toMatchFileSnapshot(golden("inbound-region-prejoin"));
    // Anything the v1 builder could not have written is refused, not reinterpreted.
    for (const odd of [{ beep: "true" }, { statusCallback: `${BASE}/elsewhere` }, { statusCallbackEvent: "start end" }, { record: "record-from-start" }])
      expect(() => openInboundPlan(sealInboundPlan({ ...v1, dial: { ...v1.dial, conference: { ...v1Conference, ...odd } } } as never, secret), secret)).toThrow();
  });
  it("agent join", async () => {
    const plan = buildAgentPlan({ ...ids, agentSessionGeneration: 3, baseUrl: BASE, maxLegSeconds: 14400 });
    await expect(renderAgentDocument(plan)).toMatchFileSnapshot(golden("agent"));
  });
  it("agent join, with a region", async () => {
    const plan = buildAgentPlan({ ...ids, agentSessionGeneration: 1, baseUrl: `${BASE}/`, region: "de1", maxLegSeconds: 7200 });
    await expect(renderAgentDocument(plan)).toMatchFileSnapshot(golden("agent-region"));
  });
  it("agent join, in her own outbound room: the ringback is the wait audio until the answer starts the room (5 Nov 2026)", async () => {
    const plan = buildAgentPlan({ ...ids, agentSessionGeneration: 1, baseUrl: `${BASE}/`, region: "ie1", maxLegSeconds: 7200, purpose: "outbound-prejoin" });
    await expect(renderAgentDocument(plan)).toMatchFileSnapshot(golden("agent-outbound"));
  });
  it("menu", async () => {
    const routing = parseNumberRouting("menu", { prompt: "For sales press 1. To leave a message press 2.", timeoutSeconds: 7,
      options: [{ digit: "1", target: { kind: "queue" } }, { digit: "2", target: { kind: "voicemail" } }] });
    const plan = buildMenuPlan({ ...ids, planRevision: 1, baseUrl: BASE, routing: routing as never });
    await expect(renderMenuDocument(plan)).toMatchFileSnapshot(golden("menu"));
  });
  it.each(["closed-hours", "no-agents", "timed-out", "menu"] as VoicemailReason[])("voicemail (%s) — also the max-wait redirect document", async reason => {
    const plan = buildVoicemailPlan({ ...ids, reason, recordingId: "rec_aaaaaaaaaaaaaaaa", segmentId: "rsg_aaaaaaaaaaaaaaaa", planRevision: 1,
      baseUrl: BASE, message: null });
    await expect(renderVoicemailDocument(plan)).toMatchFileSnapshot(golden(`voicemail-${reason}`));
  });
  it("voicemail with a client message", async () => {
    const plan = buildVoicemailPlan({ ...ids, reason: "closed-hours", recordingId: "rec_aaaaaaaaaaaaaaaa", segmentId: "rsg_aaaaaaaaaaaaaaaa", planRevision: 3,
      baseUrl: `${BASE}/`, message: "  Codefox is closed \"today\" — leave a message.  " });
    await expect(renderVoicemailDocument(plan)).toMatchFileSnapshot(golden("voicemail-message"));
  });
  it("hangup (dial-action, voicemail-done)", async () => {
    await expect(document([twiml.hangup()])).toMatchFileSnapshot(golden("hangup"));
  });
  it("fallback and hangup Bins", async () => {
    await expect(fallbackBinDocument({ baseUrl: `${BASE}/`, hangupBinUrl: "https://handler.twilio.com/twiml/EH" + "4ea1a5".padEnd(32, "0") }))
      .toMatchFileSnapshot(golden("fallback-bin"));
    await expect(hangupBinDocument()).toMatchFileSnapshot(golden("hangup-bin"));
  });
});
