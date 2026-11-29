import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildCallAnalyzed,
  buildCallCompleted,
  buildCallDeleted,
  callAnalyzedSchema,
  callCompletedSchema,
  callDeletedSchema,
  codefoxEventSchema,
  type CallCompletedInput,
} from "../src/contracts/events.ts";
import { idempotencyKey } from "../src/contracts/hmac.ts";
import { contactLookupRequestSchema, contactLookupResponseSchema, contactMatchSchema, signContactLookup, verifyContactLookup } from "../src/contracts/contact-lookup.ts";

/**
 * Cape → Fennec (stage 9): one zod definition both products import, three golden fixtures both ends read.
 * Cape's builder test produces the fixtures from a seeded call; Fennec's receiver test parses them.
 */

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../src/contracts/fixtures/${name}`, import.meta.url), "utf8")) as Record<"answered" | "missed" | "event", Record<string, unknown>>;
const completed = fixture("cape-call-completed.json");
const analyzed = fixture("cape-call-analyzed.json");
const deleted = fixture("cape-call-deleted.json");

const answeredInput = (): CallCompletedInput => ({
  linkEnabled: true,
  internal: false,
  orgId: "org_codefox_ai",
  interactionId: "int_9Kq2RmT4vXa1bC3d",
  direction: "outbound",
  externalNumber: "+27821234567",
  line: "+27105001234",
  agentEmail: "hugo@codefox.ai",
  fennecContactId: "ct_01JAB2C3D4",
  startedAt: "2026-10-15T09:01:02.000Z",
  answeredAt: "2026-10-15T09:01:14.000Z",
  endedAt: "2026-10-15T09:11:44.000Z",
  ringSec: 12,
  talkSec: 630,
  holdSec: 25,
  result: "answered",
  disposition: { code: "interested", label: "Interested", category: "connected" },
  note: "Wants a quote for three sites; send by Friday.",
  campaign: { id: "cmp_7HnW2pQ9", name: "October renewals" },
  recording: completed.answered.recording as never,
  emittedAt: "2026-10-15T09:12:40.000Z",
});

describe("call.completed", () => {
  it("accepts both golden fixtures, alone and in the suite union", () => {
    for (const key of ["answered", "missed"] as const) {
      expect(callCompletedSchema.safeParse(completed[key]).success, key).toBe(true);
      expect(codefoxEventSchema.safeParse(completed[key]).success, key).toBe(true);
    }
  });

  it("the builder emits exactly the golden fixture", () => {
    expect(buildCallCompleted(answeredInput())).toEqual(completed.answered);
  });

  it("refuses to build while the client's Fennec link is off", () => {
    // The `buildMeetingEnhanced` rule: the per-client switch is checked where the bytes are made, not only upstream.
    expect(() => buildCallCompleted({ ...answeredInput(), linkEnabled: false })).toThrow(/fennec_link_off/);
  });

  it("never builds an internal call", () => {
    expect(() => buildCallCompleted({ ...answeredInput(), internal: true })).toThrow(/internal_call/);
  });

  it("refuses a prose id — an id that accepts prose carries PII into every log", () => {
    expect(callCompletedSchema.safeParse({ ...completed.answered, id: "Jane Mokoena called" }).success).toBe(false);
    expect(callCompletedSchema.safeParse({ ...completed.answered, fennecContactId: "jane@x.com called" }).success).toBe(false);
  });

  it("refuses an unknown contract version, and a source other than cape", () => {
    expect(callCompletedSchema.safeParse({ ...completed.answered, v: 99 }).success).toBe(false);
    expect(callCompletedSchema.safeParse({ ...completed.answered, source: "fennec" }).success).toBe(false);
  });

  it("refuses a number that is not E.164, and an unknown category", () => {
    expect(callCompletedSchema.safeParse({ ...completed.answered, externalNumber: "082 123 4567" }).success).toBe(false);
    expect(callCompletedSchema.safeParse({ ...completed.answered,
      disposition: { code: "x", label: "X", category: "great" } }).success).toBe(false);
  });

  it("keys idempotency on the interaction, so a call is one row in Fennec however often it is sent", () => {
    expect(idempotencyKey(buildCallCompleted(answeredInput()))).toBe("cape:call.completed:int_9Kq2RmT4vXa1bC3d");
  });
});

describe("call.analyzed", () => {
  it("accepts the golden fixture and the builder emits it", () => {
    expect(callAnalyzedSchema.safeParse(analyzed.event).success).toBe(true);
    expect(codefoxEventSchema.safeParse(analyzed.event).success).toBe(true);
    expect(buildCallAnalyzed({
      linkEnabled: true,
      orgId: "org_codefox_ai",
      analysisId: "ana_3Wd9Kx2Lp7Qa",
      interactionId: "int_9Kq2RmT4vXa1bC3d",
      transcript: analyzed.event.transcript as string,
      summary: { tldr: "Jane wants a quote for three sites.\nHugo will send it by Friday.",
        actionItems: ["Send Jane a quote for three sites by Friday."], topics: [] },
      emittedAt: "2026-10-15T09:14:02.000Z",
    })).toEqual(analyzed.event);
  });

  it("refuses while the link is off, a prose call id and a language other than English", () => {
    expect(() => buildCallAnalyzed({ linkEnabled: false, orgId: "org_x", analysisId: "ana_1", interactionId: "int_1",
      transcript: "t", summary: null, emittedAt: "2026-10-15T09:14:02.000Z" })).toThrow(/fennec_link_off/);
    expect(callAnalyzedSchema.safeParse({ ...analyzed.event, callId: "the call with Jane" }).success).toBe(false);
    expect(callAnalyzedSchema.safeParse({ ...analyzed.event, language: "af" }).success).toBe(false);
  });
});

describe("call.deleted", () => {
  it("accepts the golden fixture and the builder emits it", () => {
    expect(callDeletedSchema.safeParse(deleted.event).success).toBe(true);
    expect(codefoxEventSchema.safeParse(deleted.event).success).toBe(true);
    expect(buildCallDeleted({ orgId: "org_codefox_ai", interactionId: "int_9Kq2RmT4vXa1bC3d", reason: "retention",
      emittedAt: "2027-10-15T09:20:00.000Z" })).toEqual(deleted.event);
  });

  it("refuses a free-text reason", () => {
    expect(callDeletedSchema.safeParse({ ...deleted.event, reason: "Jane asked us to" }).success).toBe(false);
  });
});

describe("contact lookup", () => {
  const SECRET = "c".repeat(40);
  const now = () => new Date("2026-10-15T09:00:00.000Z");
  const body = JSON.stringify({ e164: "+27821234567" });

  it("asks for an E.164 number only", () => {
    expect(contactLookupRequestSchema.safeParse({ e164: "+27821234567" }).success).toBe(true);
    expect(contactLookupRequestSchema.safeParse({ e164: "0821234567" }).success).toBe(false);
  });

  it("verifies its own signature, and refuses a stale timestamp, another body and another secret", () => {
    const headers = new Headers(signContactLookup(body, SECRET, now));
    expect(verifyContactLookup({ rawBody: body, headers, secret: SECRET, now })).toEqual({ ok: true });
    const late = () => new Date(now().getTime() + 301_000);
    expect(verifyContactLookup({ rawBody: body, headers, secret: SECRET, now: late })).toEqual({ ok: false, code: "stale_request" });
    expect(verifyContactLookup({ rawBody: JSON.stringify({ e164: "+27820000000" }), headers, secret: SECRET, now }))
      .toEqual({ ok: false, code: "bad_signature" });
    expect(verifyContactLookup({ rawBody: body, headers, secret: "d".repeat(40), now })).toEqual({ ok: false, code: "bad_signature" });
    expect(verifyContactLookup({ rawBody: body, headers: new Headers(), secret: SECRET, now })).toEqual({ ok: false, code: "bad_timestamp" });
  });

  describe("the company id (additive, optional)", () => {
    const match = { contactId: "ct_1", name: "Jane", company: "Acme", url: "https://crm.example.com/contacts/ct_1", ownerEmail: null, doNotCall: false };
    // What an older Cape runs: the same shape without the field.
    const olderCape = contactMatchSchema.omit({ companyId: true });

    it("reads an older Fennec's answer, with no company id, and a contact with no company", () => {
      expect(contactLookupResponseSchema.safeParse({ matches: [match] }).success).toBe(true);
      expect(contactLookupResponseSchema.safeParse({ matches: [{ ...match, company: null, companyId: null }] }).success).toBe(true);
    });

    it("reads a newer Fennec's answer, and an older Cape drops the field rather than refusing it", () => {
      const sent = { ...match, companyId: "co_1" };
      expect(contactMatchSchema.parse(sent).companyId).toBe("co_1");
      const old = olderCape.safeParse(sent);
      expect(old.success).toBe(true);
      expect(old.success && "companyId" in old.data).toBe(false);
    });

    it("refuses a company id that is not an opaque id", () => {
      expect(contactMatchSchema.safeParse({ ...match, companyId: "Acme Ltd" }).success).toBe(false);
    });
  });

  describe("the record to open (additive, optional)", () => {
    const match = { contactId: "ct_1", name: "Jane", company: "Acme", url: "https://crm.example.com/contacts/ct_1", ownerEmail: null, doNotCall: false };
    const record = { kind: "lead", id: "ld_1", label: "Lead", stage: "Contacted", ownerName: "Hugo" };

    it("reads the record, and an older Fennec's answer without one", () => {
      expect(contactMatchSchema.parse({ ...match, record }).record).toEqual(record);
      expect(contactMatchSchema.parse(match).record).toBeUndefined();
    });

    it("drops a record it cannot read and keeps the match, do-not-call included", () => {
      const parsed = contactLookupResponseSchema.parse({ matches: [{ ...match, doNotCall: true, record: { ...record, kind: "quote" } }] });
      expect(parsed.matches[0]).toMatchObject({ contactId: "ct_1", doNotCall: true, record: null });
    });
  });
});
