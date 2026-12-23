/**
 * CAPTURED: the field set, order and value formats of a real delivery, with identifiers masked. Note the space in
 * `Timestamp` (not `T`). FROM DOCS, UNCONFIRMED: built from Telnyx's published examples, not yet seen on a real call.
 */
export const TX = {
  account: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  app: "1234567890",
  call: "v3:9X2vxPDFY2RHSJ1EdMS0RHRksMTg7ldNxdjWbVr9zBjbGjGsSe-aiQ",
  conference: "6dc6cc1a-1ba1-4351-86b8-4c22c95cd98f",
  recording: "35094891-3290-4142-b2c2-b2eda57534cf",
  /** Masked caller (fictional, Ofcom's drama range). */
  caller: "+447700900123",
  number: "+14125550123",
};

/** CAPTURED: the TeXML app's `status_callback` for a completed call. */
export function callCompleted(over: Record<string, string> = {}): Record<string, string> {
  return { AccountSid: TX.account, AnsweredTime: "2026-09-30T06:05:46.534510Z", CallControlId: TX.call, CallDuration: "4",
    CallLegId: "f99a677e-bc94-11f1-865b-02420a1f1069",
    CallQualityStats: `{"inbound":{"jitter_max_variance":"0.00","jitter_packet_count":"0","mos":"4.50","packet_count":"190","skip_packet_count":"8"},"outbound":{"packet_count":"179","skip_packet_count":"0"}}`,
    CallSessionId: "f99a568a-bc94-11f1-a721-02420a1f1069", CallSid: TX.call, CallSidLegacy: TX.call, CallStatus: "completed",
    CallbackSource: "call-progress-events", CallingPartyType: "pstn", ConnectionId: TX.app, EndTime: "2026-09-30T06:05:50.454510Z",
    From: TX.caller, FromSipUri: `${TX.caller}@208.69.82.26`, HangupCause: "normal_clearing", HangupSource: "callee",
    OccurredAt: "2026-09-30T06:05:50.454510Z", OrganizationId: "", SequenceNumber: "0", SipHangupCause: "unspecified",
    "SipHeader_P-Attestation-Indicator": "B", "SipHeader_P-Origination-ID": "02a0b3e2-742a-495b-9317-49acba0b79c2",
    StartTime: "2026-09-30T06:05:46.534510Z", Timestamp: "2026-09-30 06:05:50.496482Z", To: TX.number,
    ToSipUri: `${TX.number}@nyc-eep1.aninetworks.net`, UserId: TX.account, ...over };
}

/** CAPTURED: the voice URL's instruction fetch. No `SequenceNumber` or `Timestamp`; `CallStatus=in-progress`. */
export function inboundInstruction(over: Record<string, string> = {}): Record<string, string> {
  return { AccountSid: TX.account, CallInitiatedAt: "2026-09-30T06:05:45.374510Z", CallSessionId: "f99a568a-bc94-11f1-a721-02420a1f1069",
    CallSid: TX.call, CallSidLegacy: TX.call, CallStatus: "in-progress", CallerId: TX.caller, CallingPartyType: "pstn",
    ConnectionId: TX.app, Direction: "inbound", From: TX.caller, FromSipUri: `${TX.caller}@208.69.82.26`,
    "SipHeader_P-Attestation-Indicator": "B", "SipHeader_P-Origination-ID": "02a0b3e2-742a-495b-9317-49acba0b79c2",
    To: TX.number, ToSipUri: `${TX.number}@nyc-eep1.aninetworks.net`, ...over };
}

/**
 * FROM DOCS, UNCONFIRMED: the parked-call TeXML fetch for the agent's browser leg. Only `Direction=inbound` and the
 * SIP user are as a real call showed them.
 */
export const TX_AGENT = { connection: "9876543210", call: "v3:AgentLegAgentLegAgentLegAgentLeg_0123456789abcdefghij" };
export function agentLegInstruction(sipUser: string, joinToken: string | null, over: Record<string, string> = {}): Record<string, string> {
  return { AccountSid: TX.account, CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, CallStatus: "in-progress", CallerId: sipUser,
    CallingPartyType: "sip", ConnectionId: TX_AGENT.connection, Direction: "inbound", From: `sip:${sipUser}@sip.telnyx.com`,
    FromSipUri: `${sipUser}@sip.telnyx.com`, To: "cape-agent-join", ToSipUri: "cape-agent-join@sip.telnyx.com",
    ...(joinToken === null ? {} : { "SipHeader_X-Cape-Join": joinToken }), ...over };
}

/** FROM DOCS, UNCONFIRMED: a `<Conference statusCallback>` delivery. */
export function conferenceEvent(event: string, over: Record<string, string> = {}): Record<string, string> {
  return { AccountSid: TX.account, CallSid: TX.call, CallSidLegacy: TX.call, CallingPartyType: "customer", ConferenceSid: TX.conference,
    ConnectionId: TX.app, FriendlyName: "med_fixture", From: "+35319605860", ParticipantLabel: "leg_fixture", SequenceNumber: "2",
    StatusCallbackEvent: event, Timestamp: "2024-01-15T10:31:00Z", To: "+13129457420", ...over };
}

/** FROM DOCS, UNCONFIRMED: a `<Record recordingStatusCallback>` delivery (OpenAPI `TexmlRecordingCompletedWebhookSchema`). */
export function recordingStatus(status: "in-progress" | "completed", over: Record<string, string> = {}): Record<string, string> {
  return { AccountSid: TX.account, CallSid: TX.call, CallSidLegacy: TX.call, ConnectionId: TX.app, RecordingChannels: "1",
    RecordingSid: TX.recording, RecordingSource: "RecordVerb", RecordingStatus: status,
    ...(status === "completed" ? { RecordingDuration: "5", RecordingUrl: "https://recording.example/your-recording-url" } : {}), ...over };
}
