/**
 * TeXML callback bodies for tests (application/x-www-form-urlencoded).
 *
 * Two kinds, labelled on each builder:
 *
 *  - **CAPTURED** — the field set, order and value formats of a real delivery:
 *    TX-E4, the first real Telnyx call (cape_dev inbox 457 =
 *    the voice-URL instruction fetch, 458 = the call-status callback; see
 *    `DW-tx-e4-first-telnyx-call.md`). Identifiers are masked: the caller's
 *    number (`From`, `CallerId`, `FromSipUri`) is a fictional Ofcom drama
 *    number, +44 7700 900123; the account/user id, the TeXML app id and the
 *    call id are this file's `TX` values, so the same identities run through
 *    every test. Everything else is as captured — note the space in
 *    `Timestamp` (`2026-09-30 06:05:50.496482Z`, not `T`), `SequenceNumber=0`,
 *    and that the instruction fetch has neither.
 *  - **FROM DOCS, UNCONFIRMED** on a real call — the conference and recording
 *    callbacks, built from the webhook catalogue
 *    (https://developers.telnyx.com/data/webhook-events.json) and the OpenAPI
 *    spec's `Texml*Webhook` entries (fetched 29–). TX-E4 exercised
 *    no conference and no recording; the first real voicemail replaces
 *    `recordingStatus`. Two deliberate departures from the published examples:
 *    `ConferenceSid` is a UUID (the examples' `conf_abc123def456` is a
 *    placeholder; REST ids are UUIDs), and `FriendlyName` / `ParticipantLabel`
 *    carry the `med_` / `leg_` ids our own document names them with.
 *
 * Test support only (DV C8): kept outside the test files so the route tests share one copy.
 */
export const TX = {
  account: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  app: "1234567890",
  call: "v3:9X2vxPDFY2RHSJ1EdMS0RHRksMTg7ldNxdjWbVr9zBjbGjGsSe-aiQ",
  conference: "6dc6cc1a-1ba1-4351-86b8-4c22c95cd98f",
  recording: "35094891-3290-4142-b2c2-b2eda57534cf",
  /** Masked caller (fictional, Ofcom's drama range). */
  caller: "+447700900123",
  /** The Telnyx number TX-E4 called. */
  number: "+14125550123",
};

/** CAPTURED (TX-E4, inbox 458): the TeXML app's `status_callback` for a completed call. */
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

/**
 * CAPTURED (cape_dev inbox 471, 12:10 UTC): the call-status of a
 * caller who hung up while queued in the conference of a staffed line. Where
 * TX-E4's `callCompleted` (Cape ended that call) says `HangupSource=callee`,
 * this says `caller`. Identities masked as above. On that call it arrived
 * first; the conference's `participant-leave` and `conference-end` followed
 * ~0.4 s later, and the leave carried no reason (G3).
 */
export function callCompletedByCaller(over: Record<string, string> = {}): Record<string, string> {
  return { AccountSid: TX.account, AnsweredTime: "2026-09-30T12:10:24.005995Z", CallControlId: TX.call, CallDuration: "24",
    CallLegId: "e97fab1e-bcc7-11f1-935a-02420a1f0d69",
    CallQualityStats: `{"inbound":{"jitter_max_variance":"36.29","jitter_packet_count":"0","mos":"4.50","packet_count":"604","skip_packet_count":"1228"},"outbound":{"packet_count":"1216","skip_packet_count":"0"}}`,
    CallSessionId: "e97f9714-bcc7-11f1-b2ad-02420a1f0d69", CallSid: TX.call, CallSidLegacy: TX.call, CallStatus: "completed",
    CallbackSource: "call-progress-events", CallingPartyType: "pstn", ConnectionId: TX.app, EndTime: "2026-09-30T12:10:48.585994Z",
    From: TX.caller, FromSipUri: `${TX.caller}@206.147.68.154:5060`, HangupCause: "normal_clearing", HangupSource: "caller",
    OccurredAt: "2026-09-30T12:10:48.585994Z", OrganizationId: "", SequenceNumber: "0", SipHangupCause: "200",
    StartTime: "2026-09-30T12:10:24.005995Z", Timestamp: "2026-09-30 12:10:48.899205Z", To: TX.number,
    ToSipUri: `${TX.number}@us.icp.telnyx.com:5060`, UserId: TX.account, ...over };
}

/** CAPTURED (TX-E4, inbox 457): the voice URL's instruction fetch. No `SequenceNumber` or `Timestamp`; `CallStatus=in-progress`. */
export function inboundInstruction(over: Record<string, string> = {}): Record<string, string> {
  return { AccountSid: TX.account, CallInitiatedAt: "2026-09-30T06:05:45.374510Z", CallSessionId: "f99a568a-bc94-11f1-a721-02420a1f1069",
    CallSid: TX.call, CallSidLegacy: TX.call, CallStatus: "in-progress", CallerId: TX.caller, CallingPartyType: "pstn",
    ConnectionId: TX.app, Direction: "inbound", From: TX.caller, FromSipUri: `${TX.caller}@208.69.82.26`,
    "SipHeader_P-Attestation-Indicator": "B", "SipHeader_P-Origination-ID": "02a0b3e2-742a-495b-9317-49acba0b79c2",
    To: TX.number, ToSipUri: `${TX.number}@nyc-eep1.aninetworks.net`, ...over };
}

/**
 * FROM DOCS, UNCONFIRMED (slice 3, TX-E1): the credential connection's
 * parked-call TeXML fetch for the agent's browser leg. The field set is the
 * documented "always included" one (AccountSid, CallSid, CallSidLegacy,
 * CallerId, CallingPartyType, From, FromSipUri, To, ToSipUri, ConnectionId;
 * https://developers.telnyx.com/docs/voice/programmable-voice/texml-instruction-fetching)
 * plus `Direction`/`CallStatus` as TX-E4's inbound fetch had them, and the
 * console's `X-Cape-Join` INVITE header in TX-E4's observed `SipHeader_<name>`
 * form. `Direction=inbound` and the SIP user at `sip.telnyx.com` as the first
 * real call (`realAgentLeg` below) showed them; the other
 * documented fields are still unconfirmed for this leg.
 */
export const TX_AGENT = { connection: "9876543210", call: "v3:AgentLegAgentLegAgentLegAgentLeg_0123456789abcdefghij" };
export function agentLegInstruction(sipUser: string, joinToken: string | null, over: Record<string, string> = {}): Record<string, string> {
  return { AccountSid: TX.account, CallSid: TX_AGENT.call, CallSidLegacy: TX_AGENT.call, CallStatus: "in-progress", CallerId: sipUser,
    CallingPartyType: "sip", ConnectionId: TX_AGENT.connection, Direction: "inbound", From: `sip:${sipUser}@sip.telnyx.com`,
    FromSipUri: `${sipUser}@sip.telnyx.com`, To: "cape-agent-join", ToSipUri: "cape-agent-join@sip.telnyx.com",
    ...(joinToken === null ? {} : { "SipHeader_X-Cape-Join": joinToken }), ...over };
}

/**
 * CAPTURED 12:10 UTC (cape_dev inbox 470): the first real parked
 * agent-leg fetch, from the founder's browser. The 8 fields the receipt kept,
 * exactly as stored except that the account, connection and SIP user are
 * swapped for the fixture's. Facts: `Direction=inbound` (not `outbound`), and
 * `From` is `user@host` with no scheme, identical to `FromSipUri`. The receipt
 * also omitted 8 fields (390 bytes) whose names it did not record; one of them
 * was the join header, because its hash matched the minted
 * `jtk_KFTY3zT1RkOGRWBE` — so the token DID arrive. The rest are presumably
 * the documented `CallerId`, `CallingPartyType`, `To`, `ToSipUri` and the like;
 * the v2 receipt now records omitted names.
 *
 * `To`/`ToSipUri` are NOT from inbox 470 (v1 did not keep them): they are
 * added (review E1 B1) because the join now requires `ToSipUri`'s user to be
 * the console's `JOIN_DESTINATION`, as both later real calls (inbox 479, 486)
 * carried it — `cape-agent-join@sip.telnyx.eu` there; `.com` here, matching
 * this call's `From` host.
 */
export function realAgentLeg(sipUser: string, joinToken: string | null, over: Record<string, string> = {}): Record<string, string> {
  const call = "v3:5fp2agvI8gm7v_6vtVrV6vnemZ2sn1IN4GacJN2oDRMy9y6xPeULwA";
  return { AccountSid: TX.account, CallSid: call, CallSidLegacy: call, CallStatus: "in-progress", ConnectionId: TX_AGENT.connection,
    Direction: "inbound", From: `${sipUser}@sip.telnyx.com`, FromSipUri: `${sipUser}@sip.telnyx.com`,
    To: "cape-agent-join@sip.telnyx.com", ToSipUri: "cape-agent-join@sip.telnyx.com",
    ...(joinToken === null ? {} : { "SipHeader_X-Cape-Join": joinToken }), ...over };
}

/**
 * CAPTURED 14:16 UTC (spike inbox 479): the second real parked
 * agent-leg fetch, with the console's `callerNumber: "cape-probe"` probe. The
 * 11 fields the receipt kept, exactly as stored except that the account and
 * connection are swapped for the fixture's (the call id is Telnyx's own and no
 * secret). Facts: `From` = `FromSipUri` = `cape-probe@sip.telnyx.eu` — the
 * page's caller id, on Telnyx's EU edge — so neither names the credential.
 * Omitted by name: `CallSessionId`, `SipHeader_X-Cape-Join` (its hash matched a
 * minted token), `SipHeader_X-RTC-CALLID`, `SipHeader_X-RTC-SESSID`,
 * `SipHeader_X-rtc_leg_uuid`; the fixture adds only the join header.
 */
export function probeAgentLeg(joinToken: string | null, over: Record<string, string> = {}): Record<string, string> {
  const call = "v3:ceR9w0Qt6ZfS7-9MfyVlSkgSb_bb5aUfEOdhHH-FQoCa68_uymPu1g";
  return { AccountSid: TX.account, CallSid: call, CallSidLegacy: call, CallStatus: "in-progress", CallingPartyType: "sip",
    ConnectionId: TX_AGENT.connection, Direction: "inbound", From: "cape-probe@sip.telnyx.eu", FromSipUri: "cape-probe@sip.telnyx.eu",
    To: "cape-agent-join@sip.telnyx.eu", ToSipUri: "cape-agent-join@sip.telnyx.eu",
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
