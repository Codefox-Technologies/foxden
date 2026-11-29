import { describe, expect, it } from "vitest";
import { buildAgentPlan } from "@/lib/engine/plan/agent";
import { buildSupervisorPlan } from "@/lib/engine/plan/supervisor";
import { buildInboundPlan } from "@/lib/engine/plan/inbound";
import { buildMenuPlan, parseNumberRouting } from "@/lib/engine/plan/menu";
import { buildVoicemailPlan, sayBoundSeconds, type VoicemailReason } from "@/lib/engine/plan/voicemail";
import { DEFAULT_NOTICE_TEXT } from "@/lib/recording/notice";
import { fallbackDocument, hangupDocument } from "./fallback";
import { telnyxRenderer } from "./render";

/**
 * Telnyx slice 2 golden: every TeXML document Cape hands Telnyx, rendered from
 * a committed-plan fixture built for the telnyx driver, byte for byte. The
 * Twilio goldens (`lib/driver/twilio/golden-twiml.test.ts`) are untouched.
 *
 * TeXML facts the spelling rests on (developers.telnyx.com):
 *  - `<Record>`: `channels` defaults to `dual` and `format` to `mp3`, so profile
 *    V says `channels="single" format="wav"`; `recordingStatusCallbackEvent`
 *    accepts only `in-progress` and `completed` (no `absent`);
 *  - `<Conference statusCallbackEvent>`: start, end, join, leave, speaker —
 *    there are no hold/mute events (G2), and no `region` attribute.
 */
const BASE = "https://calls.test.invalid";
const ids = { interactionId: "int_aaaaaaaaaaaaaaaa", mediaSessionId: "med_aaaaaaaaaaaaaaaa", legId: "leg_aaaaaaaaaaaaaaaa",
  admissionId: "adm_aaaaaaaaaaaaaaaa", operationId: "opr_aaaaaaaaaaaaaaaa", commandId: "cmd_aaaaaaaaaaaaaaaa", routingGeneration: 1 };
const golden = (name: string) => `./__golden__/${name}.xml`;
const driver = "telnyx" as const;

describe("Telnyx slice 2 golden: rendered TeXML", () => {
  it.each(["closed-hours", "no-agents", "timed-out", "menu"] as VoicemailReason[])("voicemail (%s): mono WAV, callbacks on /api/voice/telnyx/*", async reason => {
    const plan = buildVoicemailPlan({ ...ids, reason, recordingId: "rec_aaaaaaaaaaaaaaaa", segmentId: "rsg_aaaaaaaaaaaaaaaa", planRevision: 1,
      baseUrl: BASE, message: null, driver });
    const doc = telnyxRenderer.voicemail(plan);
    await expect(doc).toMatchFileSnapshot(golden(`voicemail-${reason}`));
    expect(doc).toContain(`channels="single"`);
    expect(doc).toContain(`format="wav"`);
    expect(doc).not.toContain("absent");
    expect(doc).not.toMatch(/\/api\/voice\/(?!telnyx\/)/);
  });
  it("voicemail with a client message that needs escaping", async () => {
    const plan = buildVoicemailPlan({ ...ids, reason: "closed-hours", recordingId: "rec_aaaaaaaaaaaaaaaa", segmentId: "rsg_aaaaaaaaaaaaaaaa", planRevision: 3,
      baseUrl: `${BASE}/`, message: "  Codefox is closed \"today\" — leave a message.  ", driver });
    await expect(telnyxRenderer.voicemail(plan)).toMatchFileSnapshot(golden("voicemail-message"));
  });
  it("inbound join: the conference callbacks name the Telnyx routes; no mute/hold events; no dial action (review E0 B4)", async () => {
    const plan = buildInboundPlan({ ...ids, planRevision: 1, baseUrl: BASE, maxLegSeconds: 14400, actionToken: "A".repeat(43), driver });
    const doc = telnyxRenderer.inbound(plan);
    await expect(doc).toMatchFileSnapshot(golden("inbound"));
    expect(doc).toContain(`statusCallbackEvent="start end join leave speaker"`);
    expect(doc).not.toMatch(/\/api\/voice\/(?!telnyx\/)/);
    expect(doc).not.toContain("action=");
  });
  it("inbound join with a greeting and a pause", async () => {
    const plan = buildInboundPlan({ ...ids, planRevision: 2, baseUrl: `${BASE}/`, maxLegSeconds: 600, actionToken: "b-_".repeat(14) + "c",
      prejoin: [{ kind: "say", text: "We're open & glad <you> called.", seconds: 6 }, { kind: "pause", seconds: 2 }], driver });
    await expect(telnyxRenderer.inbound(plan)).toMatchFileSnapshot(golden("inbound-prejoin"));
  });
  it("inbound join with the welcome and then the recording notice (0079): the caller hears both before the conference", async () => {
    const plan = buildInboundPlan({ ...ids, planRevision: 1, baseUrl: BASE, maxLegSeconds: 14400, actionToken: "A".repeat(43), driver,
      prejoin: [{ kind: "say", text: "Thanks for calling Codefox.", seconds: sayBoundSeconds("Thanks for calling Codefox.") },
        { kind: "say", text: DEFAULT_NOTICE_TEXT, seconds: sayBoundSeconds(DEFAULT_NOTICE_TEXT) }] });
    await expect(telnyxRenderer.inbound(plan)).toMatchFileSnapshot(golden("inbound-recording-notice"));
  });
  it("refuses what TeXML cannot say rather than dropping it: a conference region, a Dial time limit under 60 s", () => {
    const regional = buildInboundPlan({ ...ids, planRevision: 1, baseUrl: BASE, region: "ie1", maxLegSeconds: 14400, actionToken: "A".repeat(43), driver });
    expect(() => telnyxRenderer.inbound(regional)).toThrow(/telnyx_conference_region_unsupported/);
    const short = buildInboundPlan({ ...ids, planRevision: 1, baseUrl: BASE, maxLegSeconds: 59, actionToken: "A".repeat(43), driver });
    expect(() => telnyxRenderer.inbound(short)).toThrow(/telnyx_dial_time_limit/);
  });
  it("agent leg (slice 3): joins the customer's conference, neither starting nor ending it, callbacks on /api/voice/telnyx/*", async () => {
    const doc = telnyxRenderer.agent(buildAgentPlan({ ...ids, agentSessionGeneration: 1, baseUrl: BASE, maxLegSeconds: 14400 }));
    await expect(doc).toMatchFileSnapshot(golden("agent"));
    expect(doc).toContain(`startConferenceOnEnter="false"`);
    expect(doc).toContain(`endConferenceOnExit="false"`);
    expect(doc).toContain(`participantLabel="leg_aaaaaaaaaaaaaaaa"`);
    expect(doc).not.toContain("action=");
    expect(doc).not.toMatch(/\/api\/voice\/(?!telnyx\/)/);
    const regional = buildAgentPlan({ ...ids, agentSessionGeneration: 1, baseUrl: BASE, region: "de1", maxLegSeconds: 7200 });
    expect(() => telnyxRenderer.agent(regional)).toThrow(/telnyx_conference_region_unsupported/);
  });
  it("supervisor leg (stage 5e): the lead joins the caller's conference MUTED — listen — neither starting nor ending it", async () => {
    const doc = telnyxRenderer.supervisor(buildSupervisorPlan({ ...ids, supervisionId: "spv_aaaaaaaaaaaaaaaa", monitorSessionGeneration: 1,
      baseUrl: BASE, maxLegSeconds: 14400 }));
    await expect(doc).toMatchFileSnapshot(golden("supervisor"));
    expect(doc).toContain(`muted="true"`);
    expect(doc).toContain(`startConferenceOnEnter="false"`);
    expect(doc).toContain(`endConferenceOnExit="false"`);
    expect(doc).not.toMatch(/coach/i); // TeXML's <Conference> has no coach attribute: whisper is a participant update [T4]
    expect(doc).not.toMatch(/\/api\/voice\/(?!telnyx\/)/);
  });
  it("menu (slice 4): Gather posting to /api/voice/telnyx/menu, then the same action as the no-input Redirect", async () => {
    const routing = parseNumberRouting("menu", { prompt: "For sales press 1. To leave a message press 2.", timeoutSeconds: 7,
      options: [{ digit: "1", target: { kind: "queue" } }, { digit: "2", target: { kind: "voicemail" } }] });
    const doc = telnyxRenderer.menu(buildMenuPlan({ ...ids, planRevision: 1, baseUrl: `${BASE}/`, routing: routing as never, driver }));
    await expect(doc).toMatchFileSnapshot(golden("menu"));
    expect(doc).not.toContain("actionOnEmptyResult"); // not a TeXML attribute
    expect(doc).not.toMatch(/\/api\/voice\/(?!telnyx\/)/);
  });
  it("hangup (voicemail-done)", async () => {
    await expect(telnyxRenderer.hangup()).toMatchFileSnapshot(golden("hangup"));
  });
  it("outage fallback Bin and its hangup Bin", async () => {
    const doc = fallbackDocument({ baseUrl: `${BASE}/`, hangupUrl: "https://bins.example.net/cape-hangup.xml" });
    await expect(doc).toMatchFileSnapshot(golden("fallback"));
    expect(doc).toContain(`channels="single"`);
    expect(doc).toContain(`format="wav"`);
    await expect(hangupDocument()).toMatchFileSnapshot(golden("fallback-hangup"));
  });
  it("the fallback refuses a hangup URL that is not https, or that sits on our own host (it must survive our outage)", () => {
    expect(() => fallbackDocument({ baseUrl: BASE, hangupUrl: "http://bins.example.net/h.xml" })).toThrow(/fallback_hangup_url_invalid/);
    expect(() => fallbackDocument({ baseUrl: BASE, hangupUrl: `${BASE}/hangup.xml` })).toThrow(/fallback_hangup_url_invalid/);
    expect(() => fallbackDocument({ baseUrl: BASE, hangupUrl: "not a url" })).toThrow(/fallback_hangup_url_invalid/);
  });
});
