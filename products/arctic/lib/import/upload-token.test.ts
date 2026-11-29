import { describe, expect, it } from "vitest";
import { mintUploadToken, readUploadToken, UPLOAD_TOKEN_TTL_MS } from "./upload-token";

const SECRET = "a-session-secret-of-at-least-32-chars-0123456789abcdef";
const grant = { meetingId: "m_1", userId: "usr_1", orgId: "org_1" };
const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

describe("upload tokens", () => {
  it("carry one import and its owner until they expire", () => {
    const { token, expiresAt } = mintUploadToken(grant, SECRET, NOW);
    expect(readUploadToken(token, SECRET, NOW)).toEqual(grant);
    expect(readUploadToken(token, SECRET, NOW + UPLOAD_TOKEN_TTL_MS - 1)).toEqual(grant);
    expect(readUploadToken(token, SECRET, NOW + UPLOAD_TOKEN_TTL_MS)).toBeNull();
    expect(expiresAt).toBe(new Date(NOW + UPLOAD_TOKEN_TTL_MS).toISOString());
  });

  it("refuse a token pointed at another person's import by rewriting its body", () => {
    const { token } = mintUploadToken(grant, SECRET, NOW);
    const [, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ m: "m_someone_else", u: "usr_2", o: "org_1", e: NOW + 1000 })).toString("base64url");
    expect(readUploadToken(`${forged}.${sig}`, SECRET, NOW)).toBeNull();
  });

  it("refuse a token signed with another secret, or with none", () => {
    const { token } = mintUploadToken(grant, "another-secret-entirely-of-32-chars-xxxxxxxx", NOW);
    expect(readUploadToken(token, SECRET, NOW)).toBeNull();
    expect(readUploadToken(mintUploadToken(grant, SECRET, NOW).token, "", NOW)).toBeNull();
  });

  it("refuse anything that is not a token", () => {
    for (const bad of ["", ".", "abc", "a.b.c", `${Buffer.from("not json").toString("base64url")}.sig`]) {
      expect(readUploadToken(bad, SECRET, NOW)).toBeNull();
    }
  });
});
