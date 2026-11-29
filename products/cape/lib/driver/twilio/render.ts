import type { DocumentRenderer } from "@/lib/driver/types";
import { parseAgentPlan, type AgentDocumentPlan } from "@/lib/engine/plan/agent";
import { parseInboundPlan, type InboundDocumentPlan } from "@/lib/engine/plan/inbound";
import { parseMenuPlan, type MenuDocumentPlan } from "@/lib/engine/plan/menu";
import { parseSupervisorPlan, type SupervisorDocumentPlan } from "@/lib/engine/plan/supervisor";
import { parseVoicemailPlan, type VoicemailDocumentPlan } from "@/lib/engine/plan/voicemail";
import { BROWSER_JITTER_BUFFER, PHONE_JITTER_BUFFER, memberVerbAttributes } from "./conference";
import { ringbackUrl } from "./ringback";
import { document, element, twiml } from "./twiml";
import type { SayLanguage } from "@/lib/prompts/say-language";
import { twilioSayAttributes } from "./voice";

/**
 * The TwiML spelling of every committed plan (driver slice 0). The plans in
 * `lib/engine/plan/*` are neutral data; this is the only place their fields
 * become verbs and attributes. Pure: no env, attribution lookup, caller
 * context or token mint — each renders only the committed values it is given.
 *
 * 0078: a prompt with stored audio is a `<Play>` of its signed URL; without, a
 * `<Say>` of its words in the carrier voice for its language (`./voice.ts`). The
 * engine names audio only when its file is there, so a prompt is never silent.
 */
const spoken = (prompt: { text: string; audio?: { url: string }; language?: SayLanguage }) =>
  prompt.audio ? twiml.play(prompt.audio.url) : twiml.say(prompt.text, twilioSayAttributes(prompt.language));

export function renderInboundDocument(committed: InboundDocumentPlan): string {
  const p = parseInboundPlan(committed);
  // 0094: with the number's caller intro off, the caller waits to the ringback, as on a call to a mobile.
  const waitUrl = p.dial.waitAudio === "ringback" ? ringbackUrl(p.dial.conference.callbackBase) : undefined;
  return document([...p.prejoin.map(v => v.kind === "say" ? spoken(v) : twiml.pause(v.seconds)), twiml.dialConference({
    name: p.mediaSessionId, timeLimit: p.dial.timeLimit, action: p.dial.action,
    conference: memberVerbAttributes(p.dial.conference, { jitterBufferSize: PHONE_JITTER_BUFFER, waitUrl }),
  })]);
}

/** The agent's browser leg. In her own outbound room she is alone until the answer, so the room's wait audio is the
 * ringback (`./ringback.ts`) rather than Twilio's hold music; in a caller's room, already started, it never plays. */
export function renderAgentDocument(committed: AgentDocumentPlan): string {
  const p = parseAgentPlan(committed);
  const waitUrl = p.purpose === "outbound-prejoin" ? ringbackUrl(p.dial.conference.callbackBase) : undefined;
  return document([twiml.dialConference({ name: p.mediaSessionId, timeLimit: p.dial.timeLimit,
    conference: memberVerbAttributes(p.dial.conference, { jitterBufferSize: BROWSER_JITTER_BUFFER, waitUrl }) })]);
}

/**
 * Stage 5e (Twilio parity): a lead's browser leg, through the console's TwiML App, joined to the caller's room MUTED and
 * neither starting nor ending it — listen (`memberPolicy("supervisor")`). Whisper and barge are participant updates.
 */
export function renderSupervisorDocument(committed: SupervisorDocumentPlan): string {
  const p = parseSupervisorPlan(committed);
  return document([twiml.dialConference({ name: p.mediaSessionId, timeLimit: p.dial.timeLimit,
    conference: memberVerbAttributes(p.dial.conference, { jitterBufferSize: BROWSER_JITTER_BUFFER }) })]);
}

export function renderMenuDocument(committed: MenuDocumentPlan): string {
  const p = parseMenuPlan(committed);
  return document([
    element("Gather", { input: "dtmf", numDigits: p.gather.numDigits, timeout: p.gather.timeout, action: p.gather.action, method: "POST",
      actionOnEmptyResult: "true" }, [spoken(p.prompt)]),
    element("Redirect", { method: "POST" }, [p.gather.action]),
  ]);
}

export function renderVoicemailDocument(committed: VoicemailDocumentPlan): string {
  const p = parseVoicemailPlan(committed);
  return document([
    spoken(p.prompt),
    element("Record", { maxLength: p.record.maxLength, timeout: p.record.timeout, playBeep: "true", trim: "trim-silence",
      action: p.record.action, method: "POST", recordingStatusCallback: p.record.recordingStatusCallback,
      recordingStatusCallbackMethod: "POST", recordingStatusCallbackEvent: "in-progress completed absent" }),
    twiml.hangup(),
  ]);
}

export function renderHangupDocument(): string {
  return document([twiml.hangup()]);
}

export const twilioRenderer: DocumentRenderer = {
  contentType: "text/xml; charset=utf-8",
  inbound: renderInboundDocument,
  agent: renderAgentDocument,
  menu: renderMenuDocument,
  voicemail: renderVoicemailDocument,
  hangup: renderHangupDocument,
  supervisor: renderSupervisorDocument,
};
