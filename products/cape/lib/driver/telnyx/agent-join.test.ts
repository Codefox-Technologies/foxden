import { describe, expect, it } from "vitest";
import { joinTokenHash } from "@/lib/tokens/join";
import { agentLegInstruction, conferenceEvent, probeAgentLeg, realAgentLeg, TX, TX_AGENT } from "@/lib/test/telnyx-fixtures";
import { redactTelnyxAgentJoin } from "./agent-join-receipt";
import { telnyxConferenceReader } from "./fields";
import { telnyxInstruction } from "./instruction";

/** Slice 3 (G1 option A): reading the parked agent-leg fetch, and what its receipt may keep. */
const TOKEN = "t".repeat(43);
const form = (over: Record<string, string> = {}) => new URLSearchParams(agentLegInstruction("gencredAbC123", TOKEN, over));

describe("the agent leg asserts no device identity: the join token is the credential", () => {
  it("30 Sep real call #2 (inbox 479): the page's caller id reached From and FromSipUri on sip.telnyx.eu — read, never an identity", () => {
    const real = new URLSearchParams(probeAgentLeg(TOKEN));
    expect(telnyxInstruction.agentJoin(real.toString(), TX.account, TX_AGENT.connection))
      .toEqual({ callId: "v3:ceR9w0Qt6ZfS7-9MfyVlSkgSb_bb5aUfEOdhHH-FQoCa68_uymPu1g", identity: null });
    const r = redactTelnyxAgentJoin(Buffer.from(real.toString()));
    expect(r.candidateTokenHash).toBe(joinTokenHash(TOKEN));
    expect(r.kept).toMatchObject({ From: "cape-probe@sip.telnyx.eu", FromSipUri: "cape-probe@sip.telnyx.eu", To: "cape-agent-join@sip.telnyx.eu" });
    expect(Object.keys(r.kept).sort()).toEqual(["AccountSid", "CallSid", "CallSidLegacy", "CallStatus", "CallingPartyType", "ConnectionId",
      "Direction", "From", "FromSipUri", "To", "ToSipUri"]);
    // The real call also carried these, which the fixture leaves out; the join header is the only one it adds.
    expect(r.redaction.fieldPolicy.omittedBody).toMatchObject({ fieldCount: 1, names: ["SipHeader_X-Cape-Join"] });
  });
  it("From and FromSipUri are never a gate: any value, any host, doubled or absent", () => {
    const read = (f: URLSearchParams) => telnyxInstruction.agentJoin(f.toString(), TX.account, TX_AGENT.connection);
    expect(read(form({ From: "sip:gencredSomeoneElse@sip.telnyx.com", FromSipUri: "x@attacker.example" }))).toEqual({ callId: TX_AGENT.call, identity: null });
    const twice = form(); twice.append("FromSipUri", "gencredAbC123@sip.telnyx.com");
    expect(read(twice).identity).toBeNull();
    const none = form(); none.delete("FromSipUri"); none.delete("From");
    expect(read(none).identity).toBeNull();
  });
  it("30 Sep real call (inbox 470): Direction=inbound with scheme-less From is the agent leg; outbound is refused", () => {
    const real = new URLSearchParams(realAgentLeg("gencredAbC123", TOKEN));
    expect(telnyxInstruction.agentJoin(real.toString(), TX.account, TX_AGENT.connection))
      .toEqual({ callId: "v3:5fp2agvI8gm7v_6vtVrV6vnemZ2sn1IN4GacJN2oDRMy9y6xPeULwA", identity: null });
    const outbound = new URLSearchParams(realAgentLeg("gencredAbC123", TOKEN, { Direction: "outbound" }));
    expect(() => telnyxInstruction.agentJoin(outbound.toString(), TX.account, TX_AGENT.connection)).toThrow(/invalid_agent_identity/);
    // The receipt of the real form keeps the eight captured fields and names the one it dropped: the header.
    const r = redactTelnyxAgentJoin(Buffer.from(real.toString()));
    expect(r.candidateTokenHash).toBe(joinTokenHash(TOKEN));
    expect(Object.keys(r.kept).sort()).toEqual(["AccountSid", "CallSid", "CallSidLegacy", "CallStatus", "ConnectionId", "Direction", "From", "FromSipUri",
      "To", "ToSipUri"]);
    expect(r.redaction.fieldPolicy.omittedBody).toMatchObject({ fieldCount: 1, names: ["SipHeader_X-Cape-Join"] });
  });
  it("review E1 B1: an outside call into the connection (a SIP URI, a gencred, a DID) is refused however live its token", () => {
    const read = (f: URLSearchParams) => telnyxInstruction.agentJoin(f.toString(), TX.account, TX_AGENT.connection);
    // The reviewer's shape: a PSTN caller addressed to a credential's SIP user.
    const outside = new URLSearchParams(probeAgentLeg(TOKEN, { CallingPartyType: "pstn", From: "+15555550100", FromSipUri: "+15555550100@203.0.113.9:5060",
      To: "gencredAbC123", ToSipUri: "gencredAbC123@sip.telnyx.com" }));
    expect(() => read(outside)).toThrow(/invalid_agent_identity/);
    for (const ToSipUri of ["+14125550123@sip.telnyx.com", "cape-agent-join-x@sip.telnyx.eu", "xcape-agent-join@sip.telnyx.eu", "cape-agent-join", "@sip.telnyx.eu", ""])
      expect(() => read(new URLSearchParams(probeAgentLeg(TOKEN, { ToSipUri }))), ToSipUri).toThrow(/invalid_agent_identity/);
    const none = new URLSearchParams(probeAgentLeg(TOKEN)); none.delete("ToSipUri");
    expect(() => read(none)).toThrow(/ambiguous_identity/);
    const twice = new URLSearchParams(probeAgentLeg(TOKEN)); twice.append("ToSipUri", "cape-agent-join@sip.telnyx.eu");
    expect(() => read(twice)).toThrow(/ambiguous_identity/);
    // Any host: .eu (inbox 479, 486) and .com both join; so does a sip: scheme.
    for (const ToSipUri of ["cape-agent-join@sip.telnyx.eu", "cape-agent-join@sip.telnyx.com", "sip:cape-agent-join@sip.telnyx.com"])
      expect(read(new URLSearchParams(probeAgentLeg(TOKEN, { ToSipUri }))).identity, ToSipUri).toBeNull();
  });
  it("the worker's read: our account, the agents' connection only, a v3 call id; anything else is refused", () => {
    const read = (f: URLSearchParams, joinApp: string | null = TX_AGENT.connection) => telnyxInstruction.agentJoin(f.toString(), TX.account, joinApp);
    expect(read(form())).toEqual({ callId: TX_AGENT.call, identity: null });
    expect(() => read(form({ Direction: "outbound" }))).toThrow(/invalid_agent_identity/);
    expect(() => read(form({ ConnectionId: TX.app }))).toThrow(/invalid_agent_identity/);
    expect(() => read(form({ AccountSid: "00000000-0000-4000-8000-000000000000" }))).toThrow(/invalid_agent_identity/);
    expect(() => read(form({ CallSid: "CA" + "1".repeat(32) }))).toThrow(/invalid_agent_identity/);
    expect(() => read(form(), null)).toThrow(/invalid_agent_identity/);
    const doubled = form(); doubled.append("ConnectionId", TX_AGENT.connection);
    expect(() => read(doubled)).toThrow(/ambiguous_identity/);
  });
});

describe("the agent-join receipt (rulings 27/28)", () => {
  it("keeps typed scalars and the caller-id evidence, drops the token and every other SIP header by value, and names what it dropped", () => {
    const r = redactTelnyxAgentJoin(Buffer.from(form({ CallerId: "cape-probe", CallerName: "cape-probe", "SipHeader_X-Other": "v" }).toString()));
    expect(r.candidateTokenHash).toBe(joinTokenHash(TOKEN));
    expect(Object.keys(r.kept).sort()).toEqual(["AccountSid", "CallSid", "CallSidLegacy", "CallStatus", "CallerId", "CallerName", "CallingPartyType",
      "ConnectionId", "Direction", "From", "FromSipUri", "To", "ToSipUri"]);
    expect(r.kept).toMatchObject({ CallerId: "cape-probe", CallerName: "cape-probe", To: "cape-agent-join" });
    expect(r.rawBody.toString()).not.toContain(TOKEN);
    expect(r.redaction.fieldPolicy).toMatchObject({ id: "telnyx-agent-join-v2",
      omittedBody: { fieldCount: 2, names: ["SipHeader_X-Cape-Join", "SipHeader_X-Other"] } });
    expect(JSON.stringify(r.redaction)).not.toContain(TOKEN);
  });
  it("drops caller-id text that is not bounded printable ASCII", () => {
    const r = redactTelnyxAgentJoin(Buffer.from(form({ CallerName: "a\u0000b", CallerId: "x".repeat(257) }).toString()));
    expect(r.kept.CallerName).toBeUndefined();
    expect(r.kept.CallerId).toBeUndefined();
  });
  it("matches the header name case-insensitively but refuses two copies, or a malformed token", () => {
    const lower = new URLSearchParams(agentLegInstruction("gencredAbC123", null, { "sipheader_x-cape-join": TOKEN }));
    expect(redactTelnyxAgentJoin(Buffer.from(lower.toString())).candidateTokenHash).toBe(joinTokenHash(TOKEN));
    const twice = form(); twice.append("SIPHEADER_X-CAPE-JOIN", TOKEN);
    expect(redactTelnyxAgentJoin(Buffer.from(twice.toString())).candidateTokenHash).toBeNull();
    expect(redactTelnyxAgentJoin(Buffer.from(form({ "SipHeader_X-Cape-Join": "short" }).toString())).candidateTokenHash).toBeNull();
  });
});

describe("DV C3a: callbacks naming the agents' credential connection are ours", () => {
  it("the conference reader accepts the TeXML app or the credential connection, nothing else", () => {
    const reader = telnyxConferenceReader([TX.app, TX_AGENT.connection]);
    const p = (ConnectionId: string) => new URLSearchParams(conferenceEvent("participant-join", { ConnectionId }));
    expect(reader.ours("telnyx" as never, p(TX.app))).toBe(true);
    expect(reader.ours("telnyx" as never, p(TX_AGENT.connection))).toBe(true);
    expect(reader.ours("telnyx" as never, p("5555555555"))).toBe(false);
  });
});
