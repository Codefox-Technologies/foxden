import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  CONTRACT_VERSION,
  PREVIOUS_CONTRACT_VERSION,
  accessRevokedSchema,
  buildAccessRevoked,
  buildMeetingBooked,
  buildMeetingDeleted,
  buildMeetingEnhanced,
  meetingScopeProblem,
  codefoxEventSchema,
  meetingBookedSchema,
  meetingDeletedSchema,
  meetingEnhancedSchema,
  buildDocumentCompleted,
  documentCompletedSchema,
  fileRefSchema,
  BUG_IMAGE_MAX_BYTES,
  bugReportedSchema,
  buildBugReported,
  type BugReportedInput,
} from "../src/contracts/events.js";
import {
  BugAttachmentRejected,
  bugReportDestination,
  bugReportResponse,
  looksLikeAllowedImage,
  relayBugReport,
  sha256Hex,
  submitBugReport,
  uploadBugAttachment,
} from "../src/contracts/bug-report.js";
import {
  SIGNATURE_HEADER,
  idempotencyKey,
  signBody,
  signedBodyPayload,
  signedGatewayPayload,
  verifySignature,
} from "../src/contracts/hmac.js";
import { deliverEvent } from "../src/contracts/deliver.js";
import { REVOCATION_CURSOR_START, encodeRevocationCursor, revocationCursorSchema } from "../src/contracts/revocations.js";

const SECRET = "s3cret";

const validInput = () => ({
  orgId: "org_codefox_ai",
  meetingId: "mtg_1",
  title: "Q3 planning",
  startedAt: "2026-07-27T09:00:00.000Z",
  emittedAt: "2026-07-27T10:00:00.000Z",
  durationSec: 1800,
  visibility: "org" as const,
  attendees: [{ email: "a@codefox.ai", name: "A", external: false }],
  summary: { tldr: "did things", decisions: [], actionItems: [], topics: [] },
});

describe("buildMeetingEnhanced", () => {
  it("produces a payload its own schema accepts", () => {
    const event = buildMeetingEnhanced(validInput());
    expect(() => meetingEnhancedSchema.parse(event)).not.toThrow();
    expect(event.orgId).toBe("org_codefox_ai");
  });

  it("refuses to export a private meeting", () => {
    expect(() => buildMeetingEnhanced({ ...validInput(), visibility: "private" })).toThrow(
      "meeting_not_exportable",
    );
  });
});

describe("buildMeetingEnhanced: scoped export", () => {
  it("still throws for admins/private without allowScoped, even with viewers", () => {
    for (const visibility of ["admins", "private"] as const) {
      expect(() =>
        buildMeetingEnhanced({ ...validInput(), visibility, viewerEmails: ["a@codefox.ai"] }),
      ).toThrow("meeting_not_exportable");
    }
  });

  it("builds a scoped meeting with normalised viewers when allowScoped is set", () => {
    const event = buildMeetingEnhanced({
      ...validInput(),
      visibility: "private",
      allowScoped: true,
      viewerEmails: [" Owner@Codefox.ai ", "owner@codefox.ai", "b@codefox.ai", "not-an-email"],
    });
    expect(event.visibility).toBe("private");
    expect(event.viewerEmails).toEqual(["owner@codefox.ai", "b@codefox.ai"]);
    expect(meetingEnhancedSchema.parse(event)).toEqual(event);
    expect(meetingScopeProblem(event)).toBeNull();
  });

  it("refuses a scoped meeting with no usable viewers, and viewers on an org meeting", () => {
    expect(() =>
      buildMeetingEnhanced({ ...validInput(), visibility: "admins", allowScoped: true }),
    ).toThrow("viewer_emails_required");
    expect(() =>
      buildMeetingEnhanced({
        ...validInput(),
        visibility: "admins",
        allowScoped: true,
        viewerEmails: ["nope"],
      }),
    ).toThrow("viewer_emails_required");
    expect(() =>
      buildMeetingEnhanced({ ...validInput(), allowScoped: true, viewerEmails: ["a@codefox.ai"] }),
    ).toThrow("viewer_emails_forbidden_for_org");
  });
});

describe("buildMeetingEnhanced: addresses", () => {
  it("drops an address the schema refuses instead of failing the whole event", () => {
    // Each of these passes an includes("@") test and fails z.email(): kept, the
    // event would throw on build, and on every retry of it.
    const event = buildMeetingEnhanced({
      ...validInput(),
      organizerEmail: "organiser@",
      attendees: [
        { email: "a@b", external: true },
        { email: "two words@bank.com", external: true },
        { email: "ok@bank.com", external: true },
      ],
    });
    expect(event.organizerEmail).toBeNull();
    expect(event.attendees.map((a) => a.email)).toEqual(["ok@bank.com"]);
  });
});

describe("buildMeetingBooked", () => {
  const input = {
    orgId: "org_acme.test",
    emittedAt: "2026-11-11T10:00:00.000Z",
    bookingId: "bk_abc",
    title: "Intro call",
    startsAt: "2026-11-12T14:00:00.000Z",
    durationMin: 30,
    hostEmail: "Hana@Acme.test",
    hostName: "Hana Host",
    guestEmail: " Gita@Guest.test ",
    guestName: "Gita Guest",
    note: "",
    meetingUrl: "https://meet.example.test/abc",
  };

  it("builds an event the union accepts, addresses lower-cased and an empty note as none", () => {
    const event = buildMeetingBooked(input);
    expect(meetingBookedSchema.parse(event)).toEqual(event);
    expect(codefoxEventSchema.parse(event).type).toBe("meeting.booked");
    expect(event).toMatchObject({ source: "recall", id: "bk_abc", hostEmail: "hana@acme.test", guestEmail: "gita@guest.test", note: null });
  });
});

describe("buildMeetingDeleted", () => {
  it("produces a payload the union accepts, carrying no meeting content", () => {
    const event = buildMeetingDeleted({
      orgId: "org_codefox_ai",
      meetingId: "m_0123456789ab",
      emittedAt: "2026-10-08T12:00:00.000Z",
    });
    expect(meetingDeletedSchema.parse(event)).toEqual(event);
    expect(codefoxEventSchema.parse(event).type).toBe("meeting.deleted");
    // A withdrawal names the meeting and nothing else: the receiver needs
    // the id to drop its copy, and the reason it is gone is not its business.
    expect(Object.keys(event).sort()).toEqual(["emittedAt", "id", "orgId", "source", "type", "v"]);
  });
});

describe("meeting transcript (optional, no version bump)", () => {
  it("carries and clamps the transcript Fennec's receiver already consumed", () => {
    const event = buildMeetingEnhanced({ ...validInput(), transcript: "x".repeat(250_000) });
    expect(event.transcript).toHaveLength(200_000);
  });

  it("still parses a payload from an emitter that predates the field", () => {
    const { transcript, ...withoutTranscript } = buildMeetingEnhanced(validInput());
    expect(meetingEnhancedSchema.safeParse(withoutTranscript).success).toBe(true);
  });
});

describe("meeting segments (optional, no version bump)", () => {
  const line = (i: number, text = `line ${i}`) => ({
    id: `s${i}`,
    t: i * 15,
    tEnd: i * 15 + 12.5,
    speaker: "Dorian",
    text,
  });

  it("never cuts a character in half: a lone surrogate would be refused on every retry", () => {
    // "x" * 3999 then an emoji (two UTF-16 units) straddling the 4000 cut.
    const text = "x".repeat(3999) + "\u{1F600}" + "tail";
    const event = buildMeetingEnhanced({
      ...validInput(),
      title: "t".repeat(499) + "\u{1F600}",
      segments: [{ ...line(0), text }],
    });
    const cutText = event.segments?.[0]?.text ?? "";
    expect(cutText).toBe("x".repeat(3999));
    expect(event.title).toBe("t".repeat(499));
    // Well-formed: no unpaired surrogate anywhere in what is sent.
    for (const s of [cutText, event.title]) expect(s.isWellFormed()).toBe(true);
  });

  it("stops at the transcript's character cap, keeping the opening rather than gaps", () => {
    const event = buildMeetingEnhanced({
      ...validInput(),
      segments: Array.from({ length: 60 }, (_, i) => line(i, "x".repeat(4000))),
    });
    expect(event.segments).toHaveLength(50);
    expect(event.segments?.reduce((n, s) => n + s.text.length, 0)).toBe(200_000);
    expect(event.segments?.at(-1)?.id).toBe("s49");
  });

  it("still parses a payload from an emitter that predates the field", () => {
    const { segments, ...withoutSegments } = buildMeetingEnhanced({ ...validInput(), segments: [line(0)] });
    expect(segments).toHaveLength(1);
    expect(meetingEnhancedSchema.safeParse(withoutSegments).success).toBe(true);
  });

  it("leaves a receiver that predates the field unaffected: its schema strips the key", () => {
    // Fennec's receiver parses with this schema and maps named fields only; an
    // older deployment's copy of the schema has no `segments` at all. zod's
    // default object strips an unknown key, so neither refuses the event.
    const older = meetingEnhancedSchema.omit({ segments: true });
    const event = buildMeetingEnhanced({ ...validInput(), segments: [line(0)] });
    const parsed = older.safeParse(JSON.parse(JSON.stringify(event)));
    expect(parsed.success).toBe(true);
    expect(parsed.success && "segments" in parsed.data).toBe(false);
    expect(parsed.success && parsed.data.id).toBe("mtg_1");
  });

  it("refuses a hand-built payload over the schema's limits", () => {
    const event = buildMeetingEnhanced(validInput());
    const tooLong = { ...event, segments: [{ id: "a", t: 0, tEnd: null, speaker: "A", text: "x".repeat(4001) }] };
    expect(meetingEnhancedSchema.safeParse(tooLong).success).toBe(false);
    const tooLate = { ...event, segments: [{ id: "a", t: 86_401, tEnd: null, speaker: "A", text: "x" }] };
    expect(meetingEnhancedSchema.safeParse(tooLate).success).toBe(false);
  });
});

describe("fileRefSchema", () => {
  const ref = {
    orgId: "org_codefox_ai",
    app: "corsac",
    objectId: "doc_abc123",
    filename: "SOW - Acme.pdf",
    contentType: "application/pdf",
    bytes: 148_233,
    sha256: "a".repeat(64),
    href: "https://sign.codefox.ai/api/files/doc_abc123",
  };

  it("accepts a well-formed reference", () => {
    expect(fileRefSchema.parse(ref)).toEqual(ref);
  });

  it("refuses an sha256 that is not lowercase hex — the receiver's cache key", () => {
    expect(fileRefSchema.safeParse({ ...ref, sha256: "A".repeat(64) }).success).toBe(false);
    expect(fileRefSchema.safeParse({ ...ref, sha256: "a".repeat(63) }).success).toBe(false);
  });

  it("refuses free text in the ids that travel into other products' rows", () => {
    expect(fileRefSchema.safeParse({ ...ref, objectId: "doc abc" }).success).toBe(false);
    expect(fileRefSchema.safeParse({ ...ref, orgId: "alice@codefox.ai" }).success).toBe(false);
  });

  it("carries no secret — a leaked ref is a location, not a capability", () => {
    // If this ever fails, somebody has put a token in the ref and the whole
    // grant mechanism has been routed around.
    expect(Object.keys(fileRefSchema.shape).sort()).toEqual([
      "app",
      "bytes",
      "contentType",
      "filename",
      "href",
      "objectId",
      "orgId",
      "sha256",
    ]);
  });
});

describe("buildDocumentCompleted", () => {
  const input = {
    orgId: "org_codefox_ai",
    documentId: "doc_abc123",
    title: "SOW - Acme",
    sourceUrl: "https://sign.codefox.ai/documents/doc_abc123",
    signers: [
      { email: "alice@codefox.ai", name: "Alice", signedAt: "2026-08-24T10:00:00.000Z" },
      { email: "bob@acme.com", name: null, signedAt: "2026-08-24T11:00:00.000Z" },
    ],
    completedAt: "2026-08-24T11:00:00.000Z",
    sealed: null,
    verifyUrl: "https://sign.codefox.ai/verify/vtok_1",
    emittedAt: "2026-08-24T11:00:01.000Z",
  };

  it("pins the envelope so an emitter cannot get v, source or type wrong", () => {
    const event = buildDocumentCompleted(input);
    expect(event.v).toBe(CONTRACT_VERSION);
    expect(event.source).toBe("corsac");
    expect(event.type).toBe("document.completed");
  });

  it("matches the golden fixture both sides read, and still parses what an older Corsac sends", () => {
    const golden = JSON.parse(
      readFileSync(new URL("../src/contracts/fixtures/corsac-document-completed.json", import.meta.url), "utf8"),
    ) as Record<string, Record<string, unknown>>;
    const t = golden.fromTemplate!;
    const built = buildDocumentCompleted({
      orgId: t.orgId as string,
      documentId: t.id as string,
      title: t.title as string,
      sourceUrl: t.sourceUrl as string,
      signers: t.signers as Array<{ email: string; name: string; signedAt: string }>,
      completedAt: t.completedAt as string,
      sealed: null,
      verifyUrl: null,
      templateId: t.templateId as string,
      testMode: false,
      emittedAt: t.emittedAt as string,
    });
    expect(built).toEqual(t);
    const upload = documentCompletedSchema.parse(golden.upload);
    expect(upload.templateId).toBeUndefined();
    expect(upload.testMode).toBeUndefined();
  });
});

describe("hmac", () => {
  it("verifies a signature over the exact bytes", () => {
    const body = JSON.stringify({ b: 2, a: 1 });
    expect(verifySignature(body, SECRET, signBody(body, SECRET))).toBe(true);
  });
  it("fails on a re-serialized body with different key order", () => {
    const sig = signBody(JSON.stringify({ a: 1, b: 2 }), SECRET);
    expect(verifySignature(JSON.stringify({ b: 2, a: 1 }), SECRET, sig)).toBe(false);
  });
  it("verifies raw bytes as received, and a string signs the same as its UTF-8 bytes", () => {
    const body = JSON.stringify({ name: "Zoë" });
    const bytes = Buffer.from(body, "utf8");
    expect(signBody(bytes, SECRET)).toBe(signBody(body, SECRET));
    expect(verifySignature(bytes, SECRET, signBody(body, SECRET))).toBe(true);
  });
  it("attack: a body that is not valid UTF-8 is not rewritten into one that verifies", () => {
    // Decoding raw bytes to a string replaces an invalid byte with U+FFFD, so a sender's signature over the
    // replacement would verify against bytes it never signed. Raw bytes are hashed as they are.
    const raw = Buffer.from([0x7b, 0xff, 0x7d]);
    const overDecoded = signBody(raw.toString("utf8"), SECRET);
    expect(verifySignature(raw, SECRET, overDecoded)).toBe(false);
    expect(verifySignature(raw, SECRET, signBody(raw, SECRET))).toBe(true);
  });
  it("fails closed on a missing or malformed header", () => {
    expect(verifySignature("{}", SECRET, null)).toBe(false);
    expect(verifySignature("{}", SECRET, undefined)).toBe(false);
    expect(verifySignature("{}", SECRET, "sha256=short")).toBe(false);
  });
  it("derives the key from signed fields only", () => {
    expect(idempotencyKey({ source: "recall", type: "meeting.enhanced", id: "m1" })).toBe(
      "recall:meeting.enhanced:m1",
    );
  });

  it("signedBodyPayload builds the exact canonical string", () => {
    // The admin LLM gateway, /api/apps/link, and any future signed-POST
    // consumer must all derive this identically — a private re-derivation is
    // how the two sides drift and every request starts failing at 3am.
    expect(signedBodyPayload("1700000000", '{"a":1}')).toBe('1700000000.{"a":1}');
    expect(signedBodyPayload("0", "")).toBe("0.");
  });

  it("signedGatewayPayload builds the exact domain-separated canonical string", () => {
    expect(signedGatewayPayload("1700000000", "recall", "/api/llm/complete", '{"a":1}')).toBe(
      '1700000000.recall./api/llm/complete.{"a":1}',
    );
  });

  it("attack: a signature bound to one path does not verify for a different path with the same body", () => {
    // A (timestamp, body, signature) triple captured against one POST route
    // must not be replayable against a different route that shares this app
    // secret, even inside the 300s skew window.
    const timestamp = "1700000000";
    const body = '{"system":"s","user":"u"}';
    const sig = signBody(signedGatewayPayload(timestamp, "recall", "/api/llm/complete", body), SECRET);
    expect(
      verifySignature(signedGatewayPayload(timestamp, "recall", "/api/apps/link", body), SECRET, sig),
    ).toBe(false);
  });

  it("attack: a signature bound to one app does not verify for a different app with the same body+path", () => {
    // A triple captured for one app id must not verify for another app
    // claiming the same secret, body, and path.
    const timestamp = "1700000000";
    const path = "/api/llm/complete";
    const body = '{"system":"s","user":"u"}';
    const sig = signBody(signedGatewayPayload(timestamp, "recall", path, body), SECRET);
    expect(verifySignature(signedGatewayPayload(timestamp, "fennec", path, body), SECRET, sig)).toBe(false);
  });
});

describe("signed round trip", () => {
  it("verifies a well-formed signed event, parses it and recomputes the idempotency key", () => {
    const body = JSON.stringify(buildMeetingEnhanced(validInput()));
    expect(verifySignature(body, SECRET, signBody(body, SECRET))).toBe(true);
    const parsed = codefoxEventSchema.safeParse(JSON.parse(body));
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(idempotencyKey(parsed.data)).toBe("recall:meeting.enhanced:mtg_1");
  });

  it("rejects a valid body signed with the wrong secret", () => {
    const body = JSON.stringify(buildMeetingEnhanced(validInput()));
    expect(verifySignature(body, SECRET, signBody(body, "wrong"))).toBe(false);
  });

  it("rejects a correctly-signed body that fails the schema", () => {
    const body = JSON.stringify({ v: 1, type: "meeting.enhanced", source: "recall" });
    expect(verifySignature(body, SECRET, signBody(body, SECRET))).toBe(true);
    expect(codefoxEventSchema.safeParse(JSON.parse(body)).success).toBe(false);
  });
});

describe("deliverEvent", () => {
  it("skips silently when the org has no destination — no fallback endpoint", async () => {
    const fetchImpl = vi.fn();
    const result = await deliverEvent({
      event: buildMeetingEnhanced(validInput()),
      resolveDestination: () => null,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result).toEqual({ status: "skipped" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("signs with the destination's own secret", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 200 })) as unknown as typeof fetch;
    const event = buildMeetingEnhanced(validInput());
    const result = await deliverEvent({
      event,
      resolveDestination: () => ({ url: "https://crm.codefox.ai/hook", secret: "org-secret" }),
      fetchImpl,
    });
    expect(result).toEqual({ status: "delivered" });
    const init = vi.mocked(fetchImpl).mock.calls[0]?.[1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(verifySignature(init.body as string, "org-secret", headers["x-codefox-signature"] ?? null)).toBe(
      true,
    );
    expect(headers["x-idempotency-key"]).toBe("recall:meeting.enhanced:mtg_1");
  });

  it("never throws, and reports a coarse reason without payload content", async () => {
    const onError = vi.fn();
    const fetchImpl = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED a@codefox.ai");
    }) as unknown as typeof fetch;
    const result = await deliverEvent({
      event: buildMeetingEnhanced(validInput()),
      resolveDestination: () => ({ url: "https://x", secret: "s" }),
      fetchImpl,
      onError,
    });
    expect(result.status).toBe("failed");
    expect(JSON.stringify(onError.mock.calls[0]?.[0])).not.toContain("codefox.ai");
  });
});

const revokedInput = () => ({
  revocationId: "rev_01",
  orgId: "org_codefox_ai",
  identityId: "idn_7f3a2b",
  app: "recall" as const,
  externalUserId: "usr_42",
  revokedAt: "2026-07-28T09:00:00.000Z",
  reason: "grant_revoked" as const,
  emittedAt: "2026-07-28T09:00:01.000Z",
});

describe("contract versioning", () => {
  it("still parses an envelope emitted at the previous version", () => {
    // A sender deployed before the receiver keeps emitting v1 for the length of
    // the rollout. Rejecting those is the bump breaking itself.
    const v1 = { ...buildMeetingEnhanced(validInput()), v: PREVIOUS_CONTRACT_VERSION };
    const result = codefoxEventSchema.safeParse(v1);
    expect(result.success).toBe(true);
  });

  it("accepts a previous-version event through the signed round trip", () => {
    const body = JSON.stringify({ ...buildMeetingEnhanced(validInput()), v: PREVIOUS_CONTRACT_VERSION });
    expect(verifySignature(body, SECRET, signBody(body, SECRET))).toBe(true);
    expect(codefoxEventSchema.safeParse(JSON.parse(body)).success).toBe(true);
  });

  it("rejects an unknown version loudly instead of ignoring the field", () => {
    const future = { ...buildMeetingEnhanced(validInput()), v: CONTRACT_VERSION + 1 };
    expect(codefoxEventSchema.safeParse(future).success).toBe(false);
  });
});

describe("buildAccessRevoked", () => {
  it("survives the signed round trip as a discriminated-union member", () => {
    const body = JSON.stringify(buildAccessRevoked(revokedInput()));
    expect(verifySignature(body, SECRET, signBody(body, SECRET))).toBe(true);
    const parsed = codefoxEventSchema.safeParse(JSON.parse(body));
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.type).toBe("access.revoked");
  });

  it("throws instead of clamping an oversized identifier", () => {
    // Clamping a title is fine; a truncated identityId revokes someone else.
    expect(() => buildAccessRevoked({ ...revokedInput(), identityId: "i".repeat(400) })).toThrow();
  });

  it("attack: free text smuggled into any field of a revocation is refused", () => {
    // A revocation is a fact about access. Every field is a code, an id or a
    // timestamp, so no field can become a channel for prose, a display name, or
    // a support-ticket paragraph reaching every consumer's logs.
    const base = buildAccessRevoked(revokedInput());
    const prose = "Removed because Dana Q. left the company";
    const fields = [
      "orgId",
      "id",
      "identityId",
      "app",
      "externalUserId",
      "revokedAt",
      "reason",
    ] as const;
    for (const field of fields) {
      expect(accessRevokedSchema.safeParse({ ...base, [field]: prose }).success).toBe(false);
    }
  });

  it("attack: PII smuggled into an id field as an email address is refused", () => {
    const base = buildAccessRevoked(revokedInput());
    for (const field of ["orgId", "id", "identityId", "externalUserId"] as const) {
      expect(
        accessRevokedSchema.safeParse({ ...base, [field]: "dana@codefox.ai" }).success,
      ).toBe(false);
    }
  });

  it("reason is a closed enum — an unlisted code is refused, not passed through", () => {
    const base = buildAccessRevoked(revokedInput());
    for (const reason of ["", "other", "grant_revoked_by_admin", "GRANT_REVOKED"]) {
      expect(accessRevokedSchema.safeParse({ ...base, reason }).success).toBe(false);
    }
  });
});

describe("revocation cursor", () => {
  it("orders lexicographically across a decimal carry", () => {
    // The bug this padding exists to prevent: "9" > "10" as strings, so an
    // unpadded bigserial cursor rewinds every time it gains a digit.
    expect(encodeRevocationCursor(9) < encodeRevocationCursor(10)).toBe(true);
    expect(encodeRevocationCursor(999_999) < encodeRevocationCursor(1_000_000)).toBe(true);
    expect(REVOCATION_CURSOR_START < encodeRevocationCursor(1)).toBe(true);
  });

  it("rejects an unpadded cursor rather than sorting it wrongly", () => {
    expect(revocationCursorSchema.safeParse("10").success).toBe(false);
    expect(revocationCursorSchema.safeParse(encodeRevocationCursor(10)).success).toBe(true);
  });

  it("throws instead of truncating a value that will not fit", () => {
    expect(() => encodeRevocationCursor(-1)).toThrow("revocation_cursor_negative");
    expect(() => encodeRevocationCursor(10n ** 20n)).toThrow("revocation_cursor_overflow");
  });
});

describe("package boundaries", () => {
  it("keeps zod confined to /contracts so /tenancy and /ai stay dependency-free", () => {
    // zod is an OPTIONAL peer dep: a host that only uses /tenancy or /ai must
    // not be forced to install it.
    const root = new URL("../src/", import.meta.url);
    const offenders = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts"))
      .filter((f) => /(^|[\\/])(tenancy|ai)[\\/]/.test(f))
      .filter((f) => /from\s+["']zod["']/.test(readFileSync(new URL(f, root), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("forbids node: builtins under src/ai/** — the admin gateway backend signs via an injected callback, never node:crypto directly", () => {
    // The whole point of `adminGatewayBackend`'s `signRequest` callback is
    // that this module can be imported by a bundled browser build or a Next
    // edge runtime without dragging in `node:crypto`/`node:*`. A direct import
    // here would compile fine under tsc/tsx and only fail in a consumer's
    // bundler — exactly the class of bug the `.ts`-specifier rule exists for.
    const root = new URL("../src/ai/", import.meta.url);
    const offenders = readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts"))
      .filter((f) =>
        /from\s+["']node:[a-z/]+["']|require\(["']node:[a-z/]+["']\)/.test(
          readFileSync(new URL(f, root), "utf8"),
        ),
      );
    expect(offenders).toEqual([]);
  });
});

/* ── bug.reported ────────────────────────────────────────────────────────── */

const bugFixtures = JSON.parse(
  readFileSync(new URL("../src/contracts/fixtures/bug-report.json", import.meta.url), "utf8"),
) as Record<string, unknown>;

const bugInput = (): BugReportedInput => ({
  orgId: "org_codefox_ai",
  source: "fennec",
  reportId: "bug_01J9Z2QK7C",
  kind: "bug",
  severity: "high",
  description: "Saving a deal clears the owner.\nHappens every time on the edit screen.",
  reporter: { email: "operator@codefox.ai", name: "Operator" },
  context: {
    pageUrl: "https://crm.codefox.ai/deals/dl_1/edit",
    route: "Deals",
    userAgent: "Mozilla/5.0",
    viewport: "1440x900",
    release: "42539d3",
    requests: [{ method: "PATCH", path: "/api/deals/dl_1", status: 500, durationMs: 1203 }],
    errors: [{ kind: "unhandledrejection", message: "TypeError: null" }],
    capturedAt: "2026-09-09T11:04:09.000Z",
  },
  emittedAt: "2026-09-09T11:04:12.000Z",
});

describe("buildBugReported", () => {
  it("pins the envelope so an emitter cannot get v or type wrong", () => {
    const event = buildBugReported(bugInput());
    expect(event.v).toBe(CONTRACT_VERSION);
    expect(event.type).toBe("bug.reported");
    expect(event.source).toBe("fennec");
    expect(bugReportedSchema.safeParse(event).success).toBe(true);
  });

  it("strips the query string off every recorded request path", () => {
    // Ids, tokens and search terms live in a query string, and this lands in a
    // tracker read by more people than the page the report came from.
    const event = buildBugReported({
      ...bugInput(),
      context: {
        ...bugInput().context,
        requests: [
          { method: "GET", path: "https://crm.codefox.ai/api/deals?q=acme&token=abc", status: 200 },
          { method: "GET", path: "/api/search?q=secret", status: 200 },
        ],
      },
    });
    expect(event.context.requests.map((r) => r.path)).toEqual(["/api/deals", "/api/search"]);
  });

  it("carries at most three screenshots, by id and never by bytes", () => {
    const attachment = {
      objectId: "6f1c9a7e-4d2b-4a19-9c31-8f0b2d5a7e44",
      filename: "shot.png",
      contentType: "image/png" as const,
      bytes: 1024,
      sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
    };
    const event = buildBugReported({
      ...bugInput(),
      attachments: Array.from({ length: 6 }, () => attachment),
    });
    expect(event.attachments).toHaveLength(3);
    // If this ever fails somebody has put image bytes in the event, and every
    // signed body, log line and replay just got three megabytes heavier.
    expect(Object.keys(event.attachments[0]!).sort()).toEqual([
      "bytes",
      "contentType",
      "filename",
      "objectId",
      "sha256",
    ]);
  });

  it("parses the golden wire fixtures both ends read", () => {
    // Pulse mirrors this schema rather than importing it (own CI, own
    // lockfile), and its own spec reads this same file. Change one, change both.
    expect(bugReportedSchema.safeParse(bugFixtures.reported).success).toBe(true);
    expect(bugReportedSchema.safeParse(bugFixtures.minimal).success).toBe(true);
    expect(codefoxEventSchema.safeParse(bugFixtures.reported).success).toBe(true);
  });

  it("idempotency keys on the report id, so a retried delivery opens one ticket", () => {
    const event = buildBugReported(bugInput());
    expect(idempotencyKey(event)).toBe("fennec:bug.reported:bug_01J9Z2QK7C");
  });
});

describe("bug report transport", () => {
  const destination = { origin: "https://pulse.codefox.ai", secret: SECRET };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  it("is off until BOTH the origin and the secret are configured", () => {
    // An origin an apex resolved for free must not be enough to start posting
    // reports at a box that was never told to expect them.
    expect(bugReportDestination("https://pulse.codefox.ai", "")).toBeNull();
    expect(bugReportDestination("", SECRET)).toBeNull();
    expect(bugReportDestination("javascript:alert(1)", SECRET)).toBeNull();
    expect(bugReportDestination("https://pulse.codefox.ai/", SECRET)).toEqual({
      origin: "https://pulse.codefox.ai",
      secret: SECRET,
    });
  });

  it("attack: a file that is labelled an image but is not one is refused before it is sent", () => {
    // The label is chosen by a browser the reporter controls, so it is not
    // evidence. The receiver sniffs too; this is the sender not spending a
    // round trip on it.
    expect(looksLikeAllowedImage(png)).toBe(true);
    expect(looksLikeAllowedImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBe(false);
    // RIFF that is not WEBP — a WAV, say.
    expect(looksLikeAllowedImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]))).toBe(
      false,
    );
  });

  it("signs the attachment body it actually sends, and returns the receiver's id", async () => {
    let seen: { body: string; signature: string | null } | null = null;
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      seen = {
        body: init.body as string,
        signature: (init.headers as Record<string, string>)[SIGNATURE_HEADER] ?? null,
      };
      return new Response(JSON.stringify({ objectId: "att_1" }), { status: 200 });
    }) as unknown as typeof fetch;

    const attachment = await uploadBugAttachment(
      destination,
      { filename: "shot.png", contentType: "image/png", content: png },
      { fetchImpl },
    );

    expect(attachment.objectId).toBe("att_1");
    expect(attachment.sha256).toBe(sha256Hex(png));
    expect(verifySignature(seen!.body, SECRET, seen!.signature)).toBe(true);
    // The receiver re-hashes what it decodes; the sender states what it sent.
    expect(JSON.parse(seen!.body).sha256).toBe(sha256Hex(png));
  });

  it("rejects an oversized or non-image screenshot as the caller's fault", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    await expect(
      uploadBugAttachment(destination, { filename: "x.svg", contentType: "image/svg+xml", content: png }, { fetchImpl }),
    ).rejects.toBeInstanceOf(BugAttachmentRejected);
    await expect(
      uploadBugAttachment(
        destination,
        { filename: "big.png", contentType: "image/png", content: new Uint8Array(BUG_IMAGE_MAX_BYTES + 1) },
        { fetchImpl },
      ),
    ).rejects.toBeInstanceOf(BugAttachmentRejected);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a screenshot that will not upload does not lose the paragraph somebody wrote", async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      url.endsWith("/attachments")
        ? new Response("nope", { status: 500 })
        : new Response(JSON.stringify({ ref: "FOX-214" }), { status: 200 }),
    ) as unknown as typeof fetch;

    const result = await submitBugReport({
      destination,
      report: bugInput(),
      screenshots: [{ filename: "shot.png", contentType: "image/png", content: png }],
      fetchImpl,
    });

    expect(result).toEqual({
      status: "delivered",
      reportId: "bug_01J9Z2QK7C",
      attachments: 0,
      ref: "FOX-214",
      duplicate: false,
    });
  });

  it("reports a delivery failure rather than throwing at an HTTP route", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    const result = await submitBugReport({ destination, report: bugInput(), fetchImpl });
    expect(result).toEqual({ status: "failed", reason: "http_503" });
  });
});

describe("the relay route", () => {
  const destination = { origin: "https://pulse.codefox.ai", secret: SECRET };
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const base = () => ({
    kind: "bug" as const,
    severity: "high" as const,
    description: "The owner field empties itself when I save the deal.",
    context: { capturedAt: "2026-09-09T11:04:09.000Z", pageUrl: "https://crm.codefox.ai/deals/dl_1" },
  });
  const relayArgs = (body: unknown, fetchImpl: typeof fetch) => ({
    body,
    destination,
    source: "fennec" as const,
    orgId: "org_codefox_ai",
    reporter: { email: "operator@codefox.ai", name: "Operator" },
    fetchImpl,
  });
  const filed = () =>
    vi.fn(async () => new Response(JSON.stringify({ ref: "FOX-214" }), { status: 200 })) as unknown as typeof fetch;

  it("attack: identity comes from the session, never from the body", async () => {
    // The dialog runs in a browser. If any of these three could be set from the
    // payload, anybody with a session could file a report as somebody else, in
    // somebody else's tenant, blaming a product they have never opened.
    const fetchImpl = filed();
    await relayBugReport(
      relayArgs(
        {
          ...base(),
          source: "management",
          orgId: "org_someone_else",
          reporter: { email: "ceo@codefox.ai", name: "Not Me" },
          id: "bug_chosen_by_the_client",
        },
        fetchImpl,
      ),
    );
    const sent = JSON.parse((vi.mocked(fetchImpl).mock.calls[0]![1] as RequestInit).body as string);
    expect(sent.source).toBe("fennec");
    expect(sent.orgId).toBe("org_codefox_ai");
    expect(sent.reporter).toEqual({ email: "operator@codefox.ai", name: "Operator" });
    expect(sent.id).not.toBe("bug_chosen_by_the_client");
  });

  it("refuses a submission the dialog should never have sent", async () => {
    const fetchImpl = filed();
    const result = await relayBugReport(relayArgs({ ...base(), description: "broken" }, fetchImpl));
    expect(result.status).toBe(400);
    // Never the zod detail: it quotes what the person typed.
    expect(JSON.stringify(result.body)).not.toContain("broken");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("decodes the screenshots and uploads them before the report", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      calls.push(url);
      return url.endsWith("/attachments")
        ? new Response(JSON.stringify({ objectId: "att_1" }), { status: 200 })
        : new Response(JSON.stringify({ ref: "FOX-1" }), { status: 200 });
    }) as unknown as typeof fetch;

    await relayBugReport(
      relayArgs(
        {
          ...base(),
          screenshots: [
            {
              filename: "shot.png",
              contentType: "image/png",
              contentBase64: Buffer.from(png).toString("base64"),
            },
          ],
        },
        fetchImpl,
      ),
    );

    expect(calls).toEqual([
      "https://pulse.codefox.ai/api/webhooks/bug-report/attachments",
      "https://pulse.codefox.ai/api/webhooks/bug-report",
    ]);
    const sent = JSON.parse((vi.mocked(fetchImpl).mock.calls[1]![1] as RequestInit).body as string);
    expect(sent.attachments).toEqual([
      {
        objectId: "att_1",
        filename: "shot.png",
        contentType: "image/png",
        bytes: png.byteLength,
        sha256: sha256Hex(png),
      },
    ]);
  });

  it("answers 502 when the receiver is down — an upstream failure, not the reporter's", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    expect(await relayBugReport(relayArgs(base(), fetchImpl))).toEqual({
      status: 502,
      body: { error: "delivery_failed" },
    });
  });
});

describe("bugReportResponse (the shared route body)", () => {
  const destination = { origin: "https://pulse.codefox.ai", secret: SECRET };
  const base = () => ({
    kind: "bug" as const,
    severity: "high" as const,
    description: "The owner field empties itself when I save the deal.",
    context: { capturedAt: "2026-09-09T11:04:09.000Z", pageUrl: "https://crm.codefox.ai/deals/dl_1" },
  });
  const routeOptions = (
    fetchImpl: typeof fetch,
    destinationOverride: { origin: string; secret: string } | null = destination,
  ) => ({
    destination: destinationOverride,
    source: "fennec" as const,
    orgId: "org_codefox_ai",
    reporter: { email: "operator@codefox.ai", name: "Operator" },
    notConfigured: "text" as const,
    fetchImpl,
  });
  const posted = (body: string) =>
    new Request("https://crm.codefox.ai/api/bug-report", { method: "POST", body });

  it("relays a valid report and hands back the receipt's ref and status", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ ref: "FOX-214" }), { status: 200 }),
    ) as unknown as typeof fetch;
    const res = await bugReportResponse(posted(JSON.stringify(base())), routeOptions(fetchImpl));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ref: "FOX-214", duplicate: false });
  });

  it("answers 400 invalid_json, without spending a round trip, when the body is not JSON", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const res = await bugReportResponse(posted("not json{"), routeOptions(fetchImpl));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_json" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("answers the json 503 an unwired install has always answered with", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const res = await bugReportResponse(
      posted(JSON.stringify(base())),
      { ...routeOptions(fetchImpl, null), notConfigured: "json" },
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "not_configured" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("answers the plain-text 503 an unwired install has always answered with", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const res = await bugReportResponse(posted(JSON.stringify(base())), routeOptions(fetchImpl, null));
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("Bug reporting is not configured");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("maps the relay's 502 straight through, status and body together", async () => {
    const fetchImpl = vi.fn(async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    const res = await bugReportResponse(posted(JSON.stringify(base())), routeOptions(fetchImpl));
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "delivery_failed" });
  });
});
