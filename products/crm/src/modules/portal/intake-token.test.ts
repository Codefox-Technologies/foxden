import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

// Set before the module under test is imported: `env()` validates the whole
// schema on first read and caches it.
process.env.DATABASE_URL ??= "postgres://test:test@localhost:5432/test";
process.env.APP_SECRET ??= "test-secret-0123456789abcdef0123456789abcdef";

const { INTAKE_TOKEN_TTL_MS, mintIntakeToken, verifyIntakeToken } = await import("./intake-token");

const stratix = { partnerId: "ptr_stratix", partnerUserId: "pu_karim" };
const rival = { partnerId: "ptr_rival", partnerUserId: "pu_someone" };
const NOW = new Date("2026-09-16T12:00:00Z");

describe("partner intake token", () => {
  it("round-trips the partner and the person who was signed in", () => {
    const verdict = verifyIntakeToken(mintIntakeToken(stratix, NOW), NOW);
    expect(verdict).toEqual({ ok: true, identity: stratix });
  });

  it("a token edited by one character is refused, never differently attributed", () => {
    // The test that matters most in the phase. A partner who tampers must get an
    // UNATTRIBUTED lead — not one credited to somebody else, and not a crash.
    const token = mintIntakeToken(stratix, NOW);
    for (let i = 0; i < token.length; i += 7) {
      const swapped = token[i] === "a" ? "b" : "a";
      const edited = token.slice(0, i) + swapped + token.slice(i + 1);
      if (edited === token) continue;
      const verdict = verifyIntakeToken(edited, NOW);
      expect(verdict.ok, `byte ${i} of the token was accepted`).toBe(false);
    }
  });

  it("partner B cannot, by any input available to them, be credited as partner A", () => {
    // Re-signing needs the key, and the key is derived from APP_SECRET, which
    // lives on the box and never reaches Pampas or a browser. So the only thing
    // a partner can do with another partner's id is write it into a payload they
    // cannot sign.
    const forged = `${Buffer.from(`${rival.partnerId}.${rival.partnerUserId}.${NOW.getTime() + 60_000}`, "utf8").toString("base64url")}.${"0".repeat(64)}`;
    expect(verifyIntakeToken(forged, NOW)).toEqual({ ok: false, reason: "bad_signature" });

    // Nor by keeping a valid signature and swapping the payload it signs.
    const valid = mintIntakeToken(stratix, NOW);
    const signature = valid.slice(valid.lastIndexOf(".") + 1);
    const swapped = `${Buffer.from(`${rival.partnerId}.${rival.partnerUserId}.${NOW.getTime() + 60_000}`, "utf8").toString("base64url")}.${signature}`;
    expect(verifyIntakeToken(swapped, NOW).ok).toBe(false);
  });

  it("expires, so a link left in a tab over lunch is dead", () => {
    const token = mintIntakeToken(stratix, NOW);
    const justInside = new Date(NOW.getTime() + INTAKE_TOKEN_TTL_MS - 1_000);
    const justOutside = new Date(NOW.getTime() + INTAKE_TOKEN_TTL_MS + 1_000);
    expect(verifyIntakeToken(token, justInside).ok).toBe(true);
    expect(verifyIntakeToken(token, justOutside)).toEqual({ ok: false, reason: "expired" });
  });

  it("names WHY it refused, because the two causes are different problems", () => {
    // The honest cause is a partner who left the tab open; the other is somebody
    // probing. Both are recorded on the lead and neither is shown to the sender.
    expect(verifyIntakeToken(null, NOW).ok).toBe(false);
    expect(verifyIntakeToken("", NOW)).toEqual({ ok: false, reason: "missing" });
    expect(verifyIntakeToken("no-dot-here", NOW)).toEqual({ ok: false, reason: "malformed" });
    expect(verifyIntakeToken(".", NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("refuses a well-signed payload of the wrong shape", () => {
    // Belt and braces: even something we signed ourselves has to parse into
    // three parts with a real expiry before an identity comes out of it.
    const key = createHmac("sha256", process.env.APP_SECRET!)
      .update("codefox-crm:partner-intake")
      .digest();
    const payload = "only.two";
    const token = `${Buffer.from(payload, "utf8").toString("base64url")}.${createHmac("sha256", key).update(payload).digest("hex")}`;
    expect(verifyIntakeToken(token, NOW)).toEqual({ ok: false, reason: "malformed" });
  });

  it("a token minted by the hand-rolled code still verifies (the keyed hex MAC is unchanged)", () => {
    const key = createHmac("sha256", process.env.APP_SECRET!).update("codefox-crm:partner-intake").digest();
    const payload = `${stratix.partnerId}.${stratix.partnerUserId}.${NOW.getTime() + INTAKE_TOKEN_TTL_MS}`;
    const old = `${Buffer.from(payload, "utf8").toString("base64url")}.${createHmac("sha256", key).update(payload).digest("hex")}`;
    expect(verifyIntakeToken(old, NOW)).toEqual({ ok: true, identity: stratix });
    expect(mintIntakeToken(stratix, NOW)).toBe(old);
  });

  it("two mints in the same millisecond are identical, and that is fine", () => {
    // The token is not a nonce and is not stored — it is a signed assertion
    // about who was signed in. Single-use would need a table and would break the
    // one case that matters: a partner who mistypes an address and resubmits.
    expect(mintIntakeToken(stratix, NOW)).toBe(mintIntakeToken(stratix, NOW));
  });
});
