import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signLink, verifyLink } from "@/lib/email/links";
import { escapeHtml } from "@/lib/email/reply-template";

const SECRET = "a-communications-test-secret-long-enough";
const claims = { purpose: "resume" as const, conversationId: "c1", contactId: "k1", expiresAt: 2_000 };

describe("signed email links", () => {
  it("round-trips, and refuses another purpose, an expiry, a tamper or another secret", () => {
    const token = signLink(SECRET, claims);
    expect(verifyLink(SECRET, token, "resume", 1_000)).toEqual(claims);
    expect(verifyLink(SECRET, token, "unsubscribe", 1_000)).toBeNull();
    expect(verifyLink(SECRET, token, "resume", 2_000)).toBeNull();
    expect(verifyLink(`${SECRET}-rotated`, token, "resume", 1_000)).toBeNull();
    const [payload, mac] = token.split(".");
    const forged = Buffer.from(JSON.stringify(["resume", "c2", "k1", 2_000])).toString("base64url");
    expect(verifyLink(SECRET, `${forged}.${mac}`, "resume", 1_000)).toBeNull();
    expect(verifyLink(SECRET, `${payload}.${mac}.x`, "resume", 1_000)).toBeNull();
    expect(verifyLink(SECRET, "", "resume", 1_000)).toBeNull();
  });
});

describe("a link minted before the capability-token move", () => {
  it("still verifies: the old hand-rolled MAC is the shared token, byte for byte", () => {
    const payload = Buffer.from(JSON.stringify(["resume", "c1", "k1", 2_000])).toString("base64url");
    const oldMac = createHmac("sha256", SECRET).update(`communications-email-link:${payload}`).digest("base64url");
    expect(verifyLink(SECRET, `${payload}.${oldMac}`, "resume", 1_000)).toEqual(claims);
    expect(signLink(SECRET, claims)).toBe(`${payload}.${oldMac}`);
  });
  it("attack: a signature of the bare payload, without the namespace, is refused", () => {
    const payload = Buffer.from(JSON.stringify(["resume", "c1", "k1", 2_000])).toString("base64url");
    const bare = createHmac("sha256", SECRET).update(payload).digest("base64url");
    expect(verifyLink(SECRET, `${payload}.${bare}`, "resume", 1_000)).toBeNull();
  });
});

describe("the reply email", () => {
  it("escapes the five HTML-significant characters", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });
});
