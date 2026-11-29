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

/**
 * The TeXML spelling of the committed plans Telnyx slice 2 needs: the inbound
 * join and the voicemail document (closed hours, nobody available, and the
 * max-wait redirect target). Pure, like the TwiML renderer: each renders only
 * the committed values it is given.
 *
 * Where TeXML differs from TwiML, per developers.telnyx.com:
 *  - `<Record>` defaults to `channels="dual"` and `format="mp3"`. Profile V is
 *    one channel of WAV (the import asserts both), so both are said explicitly
 *    (G4). `recordingStatusCallbackEvent` takes only `in-progress completed`;
 *    there is no `absent` — an empty voicemail shows as a `completed` of 0 s or
 *    as the call ending with no recording (G4, DU).
 *  - `<Conference statusCallbackEvent>` has no `mute`/`hold` (G2), and the verb
 *    has no media-region attribute: a plan that commits a region is refused
 *    here rather than rendered without it (a document must say what was
 *    decided, or not be sent).
 *  - `<Dial timeLimit>` is 60–14400 s; a plan outside that is refused.
 *
 * The agent leg is slice 3's (`renderTexmlAgent`), the DTMF menu slice 4's
 * (`renderTexmlMenu`).
 */
const say = (text: string, language?: SayLanguage) => element("Say", { voice: telnyxVoice(language) }, [text]);
/** 0078: a prompt with stored audio is a `<Play>` of its signed URL, else the words read in its language's voice, never silent. */
const spoken = (prompt: { text: string; audio?: { url: string }; language?: SayLanguage }) =>
  prompt.audio ? element("Play", {}, [prompt.audio.url]) : say(prompt.text, prompt.language);

/** One member's `<Conference>` attributes, the same for every join path (CL-3); refuses what TeXML cannot say. */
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
    // Review E0 B4: no `action`. Telnyx has no dial-action checkpoint (Twilio's
    // only records `dial.ended` and answers `<Hangup/>`); without an action the
    // document simply ends, and so does the call. The plan's action token goes unspent.
    element("Dial", { timeLimit: p.dial.timeLimit }, [element("Conference", conference, [p.mediaSessionId])]),
  ]);
}

/**
 * Slice 3: the agent's browser leg, answered on the credential connection's
 * parked-call fetch (G1 option A) with a join to the interaction's
 * `main-customer` conference — the same document Twilio's agent leg gets, in
 * TeXML: no Dial action (when the room ends or the agent is removed the leg
 * just ends), the agent neither starts nor ends the room (CL-1).
 */
export function renderTexmlAgent(committed: AgentDocumentPlan): string {
  const p = parseAgentPlan(committed);
  const conference = conferenceAttributes(p.dial.conference, p.dial.timeLimit);
  return document([element("Dial", { timeLimit: p.dial.timeLimit }, [element("Conference", conference, [p.mediaSessionId])])]);
}

/**
 * Stage 5e: a lead's browser leg, on the same parked-call fetch as an agent's, joined to the caller's room MUTED and
 * neither starting nor ending it — listen (`memberPolicy("supervisor")`). Whisper and barge are participant updates.
 */
export function renderTexmlSupervisor(committed: SupervisorDocumentPlan): string {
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
 * Slice 4: the DTMF menu (0013) as TeXML. `<Gather>` takes `input`, `numDigits`,
 * `timeout`, `action` and `method` as TwiML's does, nesting only `<Say>`/`<Play>`
 * (developers.telnyx.com texml-verbs/gather). TeXML documents no
 * `actionOnEmptyResult`, so it is not said: whether Telnyx posts an empty
 * result to the action or falls through is unconfirmed, and the trailing
 * `<Redirect>` to the same action makes both roads end at one menu request —
 * no Digits = no input = the queue (`routeChoice`), exactly as on Twilio.
 *
 * Review E3 C5: the Gather page says its action uses the "Same method
 * (GET/POST) as set for the TexML application", so `method="POST"` here is
 * not what makes it a POST — `scripts/telnyx-setup.ts` pinning the app's
 * `voice_method: "post"` is, and `/api/voice/telnyx/menu` exports POST only.
 * Never switch the app to GET.
 */
export function renderTexmlMenu(committed: MenuDocumentPlan): string {
  const p = parseMenuPlan(committed);
  return document([
    element("Gather", { input: "dtmf", numDigits: p.gather.numDigits, timeout: p.gather.timeout, action: p.gather.action, method: "POST" }, [spoken(p.prompt)]),
    element("Redirect", { method: "POST" }, [p.gather.action]),
  ]);
}

export function renderTexmlHangup(): string {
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
