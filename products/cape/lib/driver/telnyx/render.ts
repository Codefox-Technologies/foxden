import type { DocumentRenderer } from "@/lib/driver/types";
import { voiceUrl } from "@/lib/driver/paths";
import { document, element, type Attributes } from "@/lib/driver/xml";
import type { ConferenceMember } from "@/lib/driver/conference";
import { parseAgentPlan, type AgentDocumentPlan } from "@/lib/engine/plan/agent";
import { parseSupervisorPlan, type SupervisorDocumentPlan } from "@/lib/engine/plan/supervisor";
import { parseInboundPlan, type InboundDocumentPlan } from "@/lib/engine/plan/inbound";
import { parseMenuPlan, type MenuDocumentPlan } from "@/lib/engine/plan/menu";
import { parseVoicemailPlan, type VoicemailDocumentPlan } from "@/lib/engine/plan/voicemail";
import type { SayLanguage } from "@/lib/prompts/say-language";
import { telnyxVoice } from "./voice";
import { quietWaitUrl } from "./wait-audio";

/**
 * The TeXML spelling of the committed plans; pure. Where TeXML differs from TwiML: `<Record>` defaults to dual-channel MP3, so one channel of WAV is said
 * explicitly; `<Conference statusCallbackEvent>` has no `mute` or `hold`, and the verb has no region, so a plan that commits one is refused rather than
 * rendered without it; `<Dial timeLimit>` is 60–14400 s, and a plan outside that is refused.
 */
const say = (text: string, language?: SayLanguage) => element("Say", { voice: telnyxVoice(language) }, [text]);
/** A prompt is never silent. */
const spoken = (prompt: { text: string; audio?: { url: string }; language?: SayLanguage }) =>
  prompt.audio ? element("Play", {}, [prompt.audio.url]) : say(prompt.text, prompt.language);

function conferenceAttributes(m: ConferenceMember, timeLimit: number): Attributes {
  if (m.region) throw new Error("telnyx_conference_region_unsupported");
  if (timeLimit < 60 || timeLimit > 14400) throw new Error("telnyx_dial_time_limit_out_of_range");
  return {
    statusCallback: voiceUrl(m.callbackBase, "conference-status", "telnyx"), statusCallbackEvent: "start end join leave speaker",
    statusCallbackMethod: "POST", endConferenceOnExit: String(m.endOnExit), startConferenceOnEnter: String(m.startOnEnter),
    muted: String(m.muted), participantLabel: m.label, beep: "false",
  };
}

export function renderTexmlInbound(committed: InboundDocumentPlan): string {
  const p = parseInboundPlan(committed);
  const conference = conferenceAttributes(p.dial.conference, p.dial.timeLimit);
  return document([
    ...p.prejoin.map(v => v.kind === "say" ? spoken(v) : element("Pause", { length: v.seconds })),
    // No `action`. Telnyx has no dial-action checkpoint (Twilio's only records `dial.ended` and answers `<Hangup/>`);
    // without an action the document simply ends, and so does the call. The plan's action token goes unspent.
    element("Dial", { timeLimit: p.dial.timeLimit }, [element("Conference", conference, [p.mediaSessionId])]),
  ]);
}

/**
 * No Dial action: when the room ends or the agent is removed the leg just ends. The agent neither starts nor ends the
 * room.
 */
function renderTexmlAgent(committed: AgentDocumentPlan): string {
  const p = parseAgentPlan(committed);
  // Her own outbound room has not started until the callee's leg enters it: silence while she waits, never Telnyx's
  // waiting music under the ring (`./wait-audio.ts`). A caller's room has started already, so a wait never plays there.
  const wait = p.purpose === "outbound-prejoin" ? { waitUrl: quietWaitUrl(p.dial.conference.callbackBase), waitMethod: "GET" } : {};
  const conference = { ...conferenceAttributes(p.dial.conference, p.dial.timeLimit), ...wait };
  return document([element("Dial", { timeLimit: p.dial.timeLimit }, [element("Conference", conference, [p.mediaSessionId])])]);
}

/**
 * A lead's browser leg joins the caller's room MUTED and neither starts nor ends it. Whisper and barge are participant
 * updates.
 */
function renderTexmlSupervisor(committed: SupervisorDocumentPlan): string {
  const p = parseSupervisorPlan(committed);
  const conference = conferenceAttributes(p.dial.conference, p.dial.timeLimit);
  return document([element("Dial", { timeLimit: p.dial.timeLimit }, [element("Conference", conference, [p.mediaSessionId])])]);
}

export function renderTexmlVoicemail(committed: VoicemailDocumentPlan): string {
  const p = parseVoicemailPlan(committed);
  return document([
    spoken(p.prompt),
    element("Record", { maxLength: p.record.maxLength, timeout: p.record.timeout, playBeep: "true", trim: "trim-silence",
      channels: "single", format: "wav", action: p.record.action, method: "POST", recordingStatusCallback: p.record.recordingStatusCallback,
      recordingStatusCallbackMethod: "POST", recordingStatusCallbackEvent: "in-progress completed" }),
    element("Hangup", {}),
  ]);
}

/**
 * TeXML documents no `actionOnEmptyResult`, so the trailing `<Redirect>` to the same action makes a timeout end at the menu request too: no Digits = the
 * queue. The Gather's action uses the TeXML application's own method, so the app's `voice_method` must stay `post`: never switch it to GET.
 */
function renderTexmlMenu(committed: MenuDocumentPlan): string {
  const p = parseMenuPlan(committed);
  return document([
    element("Gather", { input: "dtmf", numDigits: p.gather.numDigits, timeout: p.gather.timeout, action: p.gather.action, method: "POST" }, [spoken(p.prompt)]),
    element("Redirect", { method: "POST" }, [p.gather.action]),
  ]);
}

function renderTexmlHangup(): string {
  return document([element("Hangup", {})]);
}

export const telnyxRenderer: DocumentRenderer = {
  contentType: "text/xml; charset=utf-8",
  inbound: renderTexmlInbound,
  agent: renderTexmlAgent,
  menu: renderTexmlMenu,
  voicemail: renderTexmlVoicemail,
  hangup: renderTexmlHangup,
  supervisor: renderTexmlSupervisor,
};
