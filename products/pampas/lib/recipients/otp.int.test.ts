import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "@/lib/test/db";
import { sql } from "@/lib/db/client";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { deriveRightsToken, hashToken } from "@/lib/responses/tokens";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { addRecipients, listRecipients } from "./service";
import { deriveRecipientToken } from "./tokens";
import { requestOtp, verifyOtp } from "./otp";
import { loadRespondentSession } from "./session";
import { POST as postRequest } from "@/app/api/public/otp/request/route";
import { POST as postVerify } from "@/app/api/public/otp/verify/route";

const ACTOR = { type: "user", id: "usr_test" } as const;
const ORIGIN = process.env.BASE_URL!; // int-setup guarantees a value
const MIN = 60_000;
const HOUR = 3_600_000;
const T0 = new Date("2026-08-23T10:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} }],
  screens: { thankYou: { title: "Thanks" } },
};

async function fixture(authMode: "link" | "otp" = "otp"): Promise<{ formId: string; recipientId: string }> {
  const { formId } = await importDefinition(def as never, { key: "otpf", name: "Otp Form", dev: true });
  await addRecipients(formId, ACTOR, [{ email: "anna@client.com" }], { authMode, singleUse: false });
  const [row] = await listRecipients(formId);
  return { formId, recipientId: row.id };
}

/** The 6-digit code from the newest suppressed email (§9: it rides in the text, never a header). */
function lastCode(): string {
  const m = /\b(\d{6})\b/.exec(sentMailbox[sentMailbox.length - 1].text);
  if (!m) throw new Error("no 6-digit code in the last email");
  return m[1];
}

beforeEach(async () => {
  await resetDb();
  clearSentMailbox();
});

describe("requestOtp", () => {
  it("issues a 6-digit code to the stored email; a re-request inside 60 s reuses it without a new email", async () => {
    const { recipientId } = await fixture();
    const r1 = await requestOtp(recipientId, T0);
    expect(r1).toEqual({ ok: true, expiresAt: at(10 * MIN), reissued: true });
    expect(sentMailbox).toHaveLength(1);
    expect(sentMailbox[0].to).toBe("anna@client.com");
    expect(sentMailbox[0].emailType).toBe("otp");
    expect(lastCode()).toMatch(/^\d{6}$/);

    // +30 s: cooldown — the existing code's TTL comes back, nothing is sent
    const r2 = await requestOtp(recipientId, at(30_000));
    expect(r2).toEqual({ ok: true, expiresAt: at(10 * MIN), reissued: false });
    expect(sentMailbox).toHaveLength(1);
  });

  it("a fresh issue at +61 s force-expires the old code in place — one active code", async () => {
    const { recipientId } = await fixture();
    await requestOtp(recipientId, T0);
    const oldCode = lastCode();

    const r = await requestOtp(recipientId, at(61_000));
    expect(r).toEqual({ ok: true, expiresAt: at(61_000 + 10 * MIN), reissued: true });
    expect(sentMailbox).toHaveLength(2);
    const newCode = lastCode();

    // the old row's expires_at collapsed to the reissue instant — the
    // otp_expired mechanism is what enforces §9's one-active-code
    const [old] = await sql`SELECT expires_at FROM otp_challenges ORDER BY issued_at ASC LIMIT 1`;
    expect(new Date(old.expires_at)).toEqual(at(61_000));

    // the old code no longer verifies (newest challenge is the new one); the new code does
    const bad = await verifyOtp(recipientId, oldCode, at(62_000));
    expect(bad).toEqual({ ok: false, code: "otp_incorrect", attemptsRemaining: 4 });
    const good = await verifyOtp(recipientId, newCode, at(63_000));
    expect(good.ok).toBe(true);
  });

  it("caps issuance at 6 codes per 24 h, recovering as the window slides", async () => {
    const { recipientId } = await fixture();
    for (let i = 0; i < 6; i++) {
      expect(await requestOtp(recipientId, at(i * 61_000))).toMatchObject({ ok: true, reissued: true });
    }
    expect(sentMailbox).toHaveLength(6);
    expect(await requestOtp(recipientId, at(6 * 61_000))).toEqual({ ok: false, code: "otp_limit" });
    // +24 h + ε: the first issue leaves the window — COUNT drops to 5
    expect(await requestOtp(recipientId, at(24 * HOUR + 1000))).toMatchObject({ ok: true, reissued: true });
  });
});

describe("verifyOtp", () => {
  it("refuses when no active code exists or the code expired", async () => {
    const { recipientId } = await fixture();
    expect(await verifyOtp(recipientId, "123456", T0)).toEqual({ ok: false, code: "otp_expired" });
    await requestOtp(recipientId, T0);
    const code = lastCode();
    expect(await verifyOtp(recipientId, code, at(10 * MIN + 1000))).toEqual({ ok: false, code: "otp_expired" });
  });

  it("locks after 5 wrong attempts, blocking BOTH issue and verify, and recovers at +16 min", async () => {
    const { recipientId } = await fixture();
    await requestOtp(recipientId, T0);
    const code = lastCode();
    const wrong = code === "000000" ? "000001" : "000000";

    for (let i = 1; i <= 4; i++) {
      expect(await verifyOtp(recipientId, wrong, at(i * 1000))).toEqual({
        ok: false, code: "otp_incorrect", attemptsRemaining: 5 - i,
      });
    }
    // 5th wrong attempt locks for 15 min from the attempt
    expect(await verifyOtp(recipientId, wrong, at(5000))).toEqual({
      ok: false, code: "otp_locked", retryAfterSeconds: 15 * 60,
    });

    // while locked, even the RIGHT code refuses, and no new code can be issued
    expect(await verifyOtp(recipientId, code, at(10 * MIN))).toEqual({
      ok: false, code: "otp_locked", retryAfterSeconds: 305,
    });
    expect(await requestOtp(recipientId, at(10 * MIN))).toEqual({
      ok: false, code: "otp_locked", retryAfterSeconds: 305,
    });

    // +16 min: the lock has lapsed — a fresh issue and verify both succeed
    expect(await requestOtp(recipientId, at(16 * MIN))).toMatchObject({ ok: true, reissued: true });
    const v = await verifyOtp(recipientId, lastCode(), at(16 * MIN + 1000));
    expect(v.ok).toBe(true);
  });

  it("mints a session on the correct code; the consumed code never verifies again", async () => {
    const { recipientId } = await fixture();
    await requestOtp(recipientId, T0);
    const code = lastCode();

    const v = await verifyOtp(recipientId, code, at(1000));
    if (!v.ok) throw new Error(v.code);
    expect(v.expiresAt).toEqual(at(1000 + 24 * HOUR));

    // the token round-trips, with the recipient's email snapshotted at verify time
    const s = await loadRespondentSession(v.session, at(2000));
    expect(s).not.toBeNull();
    expect(s!.verifiedEmail).toBe("anna@client.com");
    expect(s!.recipientId).toBe(recipientId);

    // only sha256(token) at rest
    const [row] = await sql`SELECT token_hash FROM respondent_sessions WHERE id = ${s!.id}`;
    expect(row.token_hash).toBe(hashToken(v.session));

    // consumed challenge refuses re-verification
    expect(await verifyOtp(recipientId, code, at(3000))).toEqual({ ok: false, code: "otp_expired" });
  });

  it("answers otp_expired when the consume loses a race to a concurrent verify", async () => {
    const { recipientId } = await fixture();
    await requestOtp(recipientId, T0);
    const code = lastCode();

    // Deterministic lost-race interleaving: a competitor consumes the row in
    // an open transaction, so verifyOtp's initial read still sees it
    // unconsumed while its conditional consume blocks on the row lock. When
    // the competitor commits, the consume re-evaluates to zero rows — the
    // session must NOT be minted from the already-consumed code.
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const competitor = sql.begin(async (tx) => {
      await tx`UPDATE otp_challenges SET consumed_at = now() WHERE recipient_id = ${recipientId}`;
      await held;
    });
    await new Promise((r) => setTimeout(r, 100)); // competitor holds the row lock
    const racer = verifyOtp(recipientId, code, at(1000));
    await new Promise((r) => setTimeout(r, 300)); // racer has read the challenge and hit the lock
    release();
    await competitor;

    expect(await racer).toEqual({ ok: false, code: "otp_expired" });
    const [{ n }] = await sql`SELECT count(*)::int AS n FROM respondent_sessions`;
    expect(n).toBe(0);
  });
});

describe("respondent sessions", () => {
  async function mintSession(): Promise<string> {
    const { recipientId } = await fixture();
    await requestOtp(recipientId, T0);
    const v = await verifyOtp(recipientId, lastCode(), T0);
    if (!v.ok) throw new Error(v.code);
    return v.session;
  }

  async function storedExpiry(): Promise<Date> {
    const [row] = await sql`SELECT expires_at FROM respondent_sessions`;
    return new Date(row.expires_at);
  }

  it("slides expiry only past the 5-min slack, and dies at expiry or revocation", async () => {
    const token = await mintSession();

    // 10 s in: inside the slack — the row is NOT touched
    const early = await loadRespondentSession(token, at(10_000));
    expect(early!.expiresAt).toEqual(at(24 * HOUR));
    expect(await storedExpiry()).toEqual(at(24 * HOUR));

    // +23 h: past the slack — extended to now + TTL, in memory and at rest
    const later = await loadRespondentSession(token, at(23 * HOUR));
    expect(later!.expiresAt).toEqual(at(47 * HOUR));
    expect(await storedExpiry()).toEqual(at(47 * HOUR));

    // frozen clock past the (extended) TTL → null
    expect(await loadRespondentSession(token, at(48 * HOUR))).toBeNull();

    // revoked → null even while unexpired
    await sql`UPDATE respondent_sessions SET revoked_at = now()`;
    expect(await loadRespondentSession(token, at(30 * HOUR))).toBeNull();
  });
});

describe("otp routes", () => {
  const hdr = (ip: string) => ({ origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": ip });
  const request = (body: unknown, ip: string) =>
    postRequest(new Request("https://x/api/public/otp/request", { method: "POST", headers: hdr(ip), body: JSON.stringify(body) }));
  const verify = (body: unknown, ip: string) =>
    postVerify(new Request("https://x/api/public/otp/verify", { method: "POST", headers: hdr(ip), body: JSON.stringify(body) }));

  it("drives request -> verify over HTTP; the success payload masks the email", async () => {
    const { recipientId } = await fixture();
    const token = deriveRecipientToken(recipientId);

    const res = await request({ recipientToken: token }, "203.0.113.1");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.maskedEmail).toBe("a***@client.com");
    expect(body.reissued).toBe(true);
    expect(typeof body.expiresAt).toBe("string");

    const vres = await verify({ recipientToken: token, code: lastCode() }, "203.0.113.1");
    expect(vres.status).toBe(200);
    const vbody = await vres.json();
    expect(typeof vbody.session).toBe("string");
    expect(typeof vbody.expiresAt).toBe("string");
    const s = await loadRespondentSession(vbody.session);
    expect(s?.verifiedEmail).toBe("anna@client.com");
  });

  it("refuses mixed, absent or non-string token bodies with 400 invalid_body", async () => {
    const { recipientId } = await fixture();
    const token = deriveRecipientToken(recipientId);
    for (const body of [{}, { recipientToken: token, rightsToken: "x" }, { recipientToken: 5 }]) {
      const res = await request(body, "203.0.113.2");
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: "invalid_body" });
    }
    // verify additionally requires a string code
    const vres = await verify({ recipientToken: token }, "203.0.113.2");
    expect(vres.status).toBe(400);
    expect(await vres.json()).toEqual({ code: "invalid_body" });
  });

  it("404s a link recipient and an unknown token alike — no OTP surface, no oracle", async () => {
    const { recipientId } = await fixture("link");
    for (const token of [deriveRecipientToken(recipientId), "not-a-token"]) {
      const res = await request({ recipientToken: token }, "203.0.113.3");
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ code: "recipient_not_found" });
    }
  });

  it("steps up via rightsToken only for responses with a verified email AND a recipient", async () => {
    const { formId, recipientId } = await fixture();
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const d = await createDraft({ formKey: "otpf", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    const r = await submitDraft(d.resumeToken, { answers: { note: "hi" } } as never, { nowDate: "2026-08-23" });
    if (!r.ok) throw new Error(r.code);
    const rightsToken = deriveRightsToken(d.responseId);

    // submitted but never verified → uniform 404
    const anon = await request({ rightsToken }, "203.0.113.4");
    expect(anon.status).toBe(404);
    expect(await anon.json()).toEqual({ code: "recipient_not_found" });

    // a verified response with a recipient gets the step-up surface
    await sql`UPDATE responses SET verified_email = 'anna@client.com', recipient_id = ${recipientId} WHERE id = ${d.responseId}`;
    const ok = await request({ rightsToken }, "203.0.113.4");
    expect(ok.status).toBe(200);
    expect((await ok.json()).maskedEmail).toBe("a***@client.com");
  });
});
