import { afterEach, describe, expect, it, vi } from "vitest";
import { renderInboundDocument as twilioInbound, renderMenuDocument as twilioMenu, renderVoicemailDocument as twilioVoicemail } from "@/lib/driver/twilio/render";
import { renderTexmlInbound, renderTexmlVoicemail } from "@/lib/driver/telnyx/render";
import { buildInboundPlan, parseInboundPlan } from "@/lib/engine/plan/inbound";
import { buildMenuPlan, parseMenuPlan, parseNumberRouting } from "@/lib/engine/plan/menu";
import { buildVoicemailPlan, parseVoicemailPlan, sayBoundSeconds, type VoicemailPlanInput } from "@/lib/engine/plan/voicemail";
import { sayLanguageFor, type SayLanguage } from "./say-language";

/** Callers hear a voice for the tenant's home country, and a South African tenant's documents do not change. */
const BASE = "https://calls.test.invalid";
const ids = { interactionId: "int_aaaaaaaaaaaaaaaa", mediaSessionId: "med_aaaaaaaaaaaaaaaa", legId: "leg_aaaaaaaaaaaaaaaa",
  admissionId: "adm_aaaaaaaaaaaaaaaa", operationId: "opr_aaaaaaaaaaaaaaaa", commandId: "cmd_aaaaaaaaaaaaaaaa", routingGeneration: 1 };
const text = "Thanks for calling.";
const voicemail = (language?: SayLanguage) => buildVoicemailPlan({ ...ids, reason: "closed-hours", recordingId: "rec_aaaaaaaaaaaaaaaa",
  segmentId: "rsg_aaaaaaaaaaaaaaaa", planRevision: 1, baseUrl: BASE, message: text, language } satisfies VoicemailPlanInput);
const inbound = (language?: SayLanguage) => buildInboundPlan({ ...ids, planRevision: 1, baseUrl: BASE, maxLegSeconds: 600, actionToken: "A".repeat(43),
  prejoin: [{ kind: "say", text, seconds: sayBoundSeconds(text) }, { kind: "pause", seconds: 1 }], language });

afterEach(() => vi.unstubAllEnvs());

describe("sayLanguageFor", () => {
  it("gives South Africa no language, the English of GB, IE, AU, NZ and IN, and US English everywhere else", () => {
    expect(sayLanguageFor("ZA")).toBeUndefined();
    expect(["GB", "IE", "AU", "NZ", "IN"].map(sayLanguageFor)).toEqual(["en-GB", "en-IE", "en-AU", "en-NZ", "en-IN"]);
    expect(["US", "AE", "DZ", "FR"].map(sayLanguageFor)).toEqual(["en-US", "en-US", "en-US", "en-US"]);
  });
});

describe("plans", () => {
  it("leave the language out for South Africa, so the plan is what it was", () => {
    expect(voicemail().prompt).toEqual({ text, boundSeconds: sayBoundSeconds(text) });
    expect(inbound().prejoin[0]).toEqual({ kind: "say", text, seconds: sayBoundSeconds(text) });
  });
  it("carry it on every spoken verb, never on a pause", () => {
    expect(voicemail("en-GB").prompt.language).toBe("en-GB");
    expect(inbound("en-US").prejoin).toEqual([{ kind: "say", text, seconds: sayBoundSeconds(text), language: "en-US" }, { kind: "pause", seconds: 1 }]);
    const routing = parseNumberRouting("menu", { prompt: "Press 1.", timeoutSeconds: 5, options: [{ digit: "1", target: { kind: "queue" } }] });
    expect(buildMenuPlan({ ...ids, planRevision: 1, baseUrl: BASE, routing: routing as never, language: "en-AU" }).prompt.language).toBe("en-AU");
  });
  it("committed before the field (no language) still parse; an unknown language is refused", () => {
    const old = voicemail();
    expect(parseVoicemailPlan(JSON.parse(JSON.stringify(old)))).toEqual(old);
    expect(parseInboundPlan(JSON.parse(JSON.stringify(inbound())))).toEqual(inbound());
    const routing = parseNumberRouting("menu", { prompt: "Press 1.", timeoutSeconds: 5, options: [{ digit: "1", target: { kind: "queue" } }] });
    const menu = buildMenuPlan({ ...ids, planRevision: 1, baseUrl: BASE, routing: routing as never });
    expect(parseMenuPlan(JSON.parse(JSON.stringify(menu)))).toEqual(menu);
    expect(() => parseVoicemailPlan({ ...old, prompt: { ...old.prompt, language: "fr-FR" } })).toThrow();
  });
});

describe("Twilio <Say>", () => {
  it("South Africa (no language) stays Ayanda in en-ZA", () => {
    expect(twilioVoicemail(voicemail())).toContain(`<Say voice="Polly.Ayanda-Neural" language="en-ZA">${text}</Say>`);
  });
  it("reads the UK in Amy, the US in Joanna, each with its language", () => {
    expect(twilioVoicemail(voicemail("en-GB"))).toContain(`<Say voice="Polly.Amy-Neural" language="en-GB">${text}</Say>`);
    expect(twilioInbound(inbound("en-US"))).toContain(`<Say voice="Polly.Joanna-Neural" language="en-US">${text}</Say>`);
    const routing = parseNumberRouting("menu", { prompt: "Press 1.", timeoutSeconds: 5, options: [{ digit: "1", target: { kind: "queue" } }] });
    expect(twilioMenu(buildMenuPlan({ ...ids, planRevision: 1, baseUrl: BASE, routing: routing as never, language: "en-IE" })))
      .toContain(`<Say voice="Polly.Niamh-Neural" language="en-IE">Press 1.</Say>`);
  });
  it("CAPE_TWILIO_VOICE still wins over every language", () => {
    vi.stubEnv("CAPE_TWILIO_VOICE", "Polly.Brian-Neural");
    expect(twilioVoicemail(voicemail("en-US"))).toContain(`<Say voice="Polly.Brian-Neural">${text}</Say>`);
    vi.stubEnv("CAPE_TWILIO_VOICE", "default");
    expect(twilioVoicemail(voicemail("en-GB"))).toContain(`<Say>${text}</Say>`);
  });
});

describe("Telnyx <Say>", () => {
  it("South Africa (no language) stays Ayanda", () => {
    expect(renderTexmlVoicemail(voicemail())).toContain(`<Say voice="Polly.Ayanda-Neural">${text}</Say>`);
  });
  it("reads the UK in Amy and the US in Joanna (voice only: TeXML ignores language beside a Polly voice)", () => {
    expect(renderTexmlVoicemail(voicemail("en-GB"))).toContain(`<Say voice="Polly.Amy-Neural">${text}</Say>`);
    expect(renderTexmlInbound(inbound("en-US"))).toContain(`<Say voice="Polly.Joanna-Neural">${text}</Say>`);
  });
  it("CAPE_TELNYX_VOICE still wins over every language", () => {
    vi.stubEnv("CAPE_TELNYX_VOICE", "Polly.Brian-Neural");
    expect(renderTexmlVoicemail(voicemail("en-GB"))).toContain(`<Say voice="Polly.Brian-Neural">${text}</Say>`);
  });
});
