import { beforeAll, describe, expect, it } from "vitest";
import { DRAFT_PREVIEW_TTL_MS, mintDraftPreviewToken, mintPreviewToken, verifyDraftPreviewToken, verifyPreviewToken } from "./preview";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "preview-token-unit-test-secret-32-chars";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
});

describe("preview tokens", () => {
  it("round-trips for the form and version it was minted for", () => {
    const token = mintPreviewToken("frm_one", "ver_one");

    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(verifyPreviewToken(token, "frm_one", "ver_one")).toBe(true);
  });

  it("rejects the same token for another form", () => {
    const token = mintPreviewToken("frm_one", "ver_one");

    expect(verifyPreviewToken(token, "frm_two", "ver_one")).toBe(false);
  });
});

describe("draft preview tokens", () => {
  it("verifies for its own form until it expires", () => {
    const now = 1_700_000_000_000;
    const token = mintDraftPreviewToken("frm_one", now);

    expect(verifyDraftPreviewToken(token, "frm_one", now)).toBe(true);
    expect(verifyDraftPreviewToken(token, "frm_two", now)).toBe(false);
    expect(verifyDraftPreviewToken(token, "frm_one", now + DRAFT_PREVIEW_TTL_MS)).toBe(false);
  });

  it("rejects a tampered expiry, a malformed token and a version-scoped preview token", () => {
    const now = 1_700_000_000_000;
    const [exp, sig] = mintDraftPreviewToken("frm_one", now).split(".");

    expect(verifyDraftPreviewToken(`${Number(exp) + 60_000}.${sig}`, "frm_one", now)).toBe(false);
    expect(verifyDraftPreviewToken(sig, "frm_one", now)).toBe(false);
    expect(verifyDraftPreviewToken(`${exp}.${mintPreviewToken("frm_one", String(exp))}`, "frm_one", now)).toBe(false);
  });
});
