import { describe, expect, it } from "vitest";
import { externalParticipantForm, outboundCustomerForm, telnyxOriginate } from "./originate";
import type { TelnyxApi } from "./api";
import { CALL_LENGTH } from "@/lib/outbound/limits";

/** 0081: every longest call Settings → Calling accepts is a TimeLimit Telnyx takes, and is the limit the leg carries. */
it("the longest call's whole range (CALL_LENGTH) is sent as the customer leg's TimeLimit, never refused", () => {
  for (const minutes of [CALL_LENGTH.min, CALL_LENGTH.defaultMinutes, CALL_LENGTH.max]) {
    const form = outboundCustomerForm({ baseUrl: "https://calls.test.invalid/", to: "+27821234567", from: "+14125550123", label: "leg_aaaaaaaaaaaaaaaa",
      ringTimeoutSeconds: 25, maxSeconds: minutes * 60, applicationSid: null });
    expect(form.TimeLimit).toBe(String(minutes * 60));
  }
});

/** Slice 6: TeXML Participants create for an external transfer — refuses what the documented ranges cannot say. */
describe("Telnyx external origination", () => {
  const args = { baseUrl: "https://calls.test.invalid/", to: "+27215550100", from: "+14125550123", label: "leg_aaaaaaaaaaaaaaaa", ringTimeoutSeconds: 30, maxSeconds: 7200 };
  it("names our Telnyx routes and the cap; never an ApplicationSid or a region", () => {
    const form = externalParticipantForm(args);
    expect(form).toMatchObject({ Timeout: "30", TimeLimit: "7200", StatusCallback: "https://calls.test.invalid/api/voice/telnyx/call-status",
      ConferenceStatusCallback: "https://calls.test.invalid/api/voice/telnyx/conference-status", EarlyMedia: "false" });
    expect(Object.keys(form)).not.toEqual(expect.arrayContaining(["ApplicationSid"]));
    expect(Object.keys(form)).not.toEqual(expect.arrayContaining(["Region"]));
  });
  it.each([[4, 7200], [121, 7200], [30, 0], [30, 14401], [30, 1.5]])("refuses ring %i s / limit %i s before anything is sent", (ring, max) => {
    expect(() => externalParticipantForm({ ...args, ringTimeoutSeconds: ring, maxSeconds: max })).toThrow(/telnyx_(ring_timeout|time_limit)_out_of_range/);
  });
  it("refuses another account's scope and a conference id that is not Telnyx's, without a request", async () => {
    const sent: string[] = [];
    const api = { postForm: async (path: string) => { sent.push(path); return { call_sid: "v3:x" }; } } as unknown as TelnyxApi;
    const originate = telnyxOriginate(api, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "https://calls.test.invalid");
    const call = { conferenceSid: "6dc6cc1a-1ba1-4351-86b8-4c22c95cd98f", to: args.to, from: args.from, label: args.label, ringTimeoutSeconds: 30, maxSeconds: 60 };
    await expect(originate({ ...call, accountSid: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow("originate_account_mismatch");
    await expect(originate({ ...call, accountSid: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", conferenceSid: "CF123" })).rejects.toThrow("originate_conference_invalid");
    expect(sent).toEqual([]);
  });
});

/**
 * Plan 03 P1: an outbound call's customer, dialled into the agent's room (`DialTexmlConferenceParticipant`). The same
 * request as the external leg, but CL-2's member: it starts the room on entering (the agent's already did) and ENDS it
 * on exit (CL-1, the customer releases everyone); and its answer is reported (`answered`), because a conference join
 * is not proof of an answer. `TimeLimit` is D11's 2 h.
 */
describe("Telnyx outbound customer origination", () => {
  const args = { baseUrl: "https://calls.test.invalid/", to: "+27821234567", from: "+14125550123", label: "leg_aaaaaaaaaaaaaaaa", ringTimeoutSeconds: 25, maxSeconds: 7200 };
  it("is the customer of the room, with its answer reported and no early media", async () => {
    const sent: Array<{ path: string; form: Record<string, string> }> = [];
    const api = { postForm: async (path: string, form: Record<string, string>) => { sent.push({ path, form }); return { call_sid: "v3:abc" }; } } as unknown as TelnyxApi;
    const originate = telnyxOriginate(api, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "https://calls.test.invalid", "1234567890");
    await originate({ accountSid: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", conferenceSid: "6dc6cc1a-1ba1-4351-86b8-4c22c95cd98f", ...args, purpose: "outbound-customer" });
    expect(sent).toHaveLength(1);
    expect(sent[0].form).toEqual({ To: "+27821234567", From: "+14125550123", Label: "leg_aaaaaaaaaaaaaaaa", Timeout: "25", TimeLimit: "7200",
      Muted: "false", StartConferenceOnEnter: "true", EndConferenceOnExit: "true", Beep: "false", EarlyMedia: "false",
      StatusCallback: "https://calls.test.invalid/api/voice/telnyx/call-status", StatusCallbackMethod: "POST", StatusCallbackEvent: "ringing answered completed",
      ConferenceStatusCallback: "https://calls.test.invalid/api/voice/telnyx/conference-status", ConferenceStatusCallbackMethod: "POST",
      ConferenceStatusCallbackEvent: "start end join leave",
      // The room is the agent's, started on the credential connection: the leg is placed on our TeXML app (real call: 422 10015 without).
      ApplicationSid: "1234567890" });
  });
  it("the external leg's request is unchanged", () => {
    expect(externalParticipantForm({ ...args, ringTimeoutSeconds: 30 })).toMatchObject({ StartConferenceOnEnter: "false", EndConferenceOnExit: "false",
      StatusCallbackEvent: "ringing completed" });
  });
});
