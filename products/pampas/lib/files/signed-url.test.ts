import { beforeAll, describe, expect, it } from "vitest";
import {
  SIGNED_URL_TTL_MS,
  signedFilePath,
  verifyFileSig,
  contentDispositionFor,
  servable,
} from "./signed-url";

beforeAll(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "signed-url-unit-test-secret-32chars";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
});

const NOW = 1_700_000_000_000;

function parts(path: string): { pathname: string; exp: string | null; sig: string | null } {
  const url = new URL(`https://x.test${path}`);
  return { pathname: url.pathname, exp: url.searchParams.get("exp"), sig: url.searchParams.get("sig") };
}

describe("signedFilePath / verifyFileSig", () => {
  it("round-trips: the minted path's exp and sig verify for the same id", () => {
    const { pathname, exp, sig } = parts(signedFilePath("fil_abc", SIGNED_URL_TTL_MS, NOW));
    expect(pathname).toBe("/api/public/files/fil_abc");
    expect(exp).toBe(String(NOW + SIGNED_URL_TTL_MS));
    expect(sig).toMatch(/^[A-Za-z0-9_-]+$/); // base64url, no padding
    expect(verifyFileSig("fil_abc", exp, sig, NOW)).toBe(true);
  });

  it("expires exactly at exp", () => {
    const { exp, sig } = parts(signedFilePath("fil_abc", SIGNED_URL_TTL_MS, NOW));
    expect(verifyFileSig("fil_abc", exp, sig, NOW + SIGNED_URL_TTL_MS - 1)).toBe(true);
    expect(verifyFileSig("fil_abc", exp, sig, NOW + SIGNED_URL_TTL_MS)).toBe(false);
  });

  it("rejects a flipped byte in the sig", () => {
    const { exp, sig } = parts(signedFilePath("fil_abc", SIGNED_URL_TTL_MS, NOW));
    const flipped = (sig![0] === "A" ? "B" : "A") + sig!.slice(1);
    expect(verifyFileSig("fil_abc", exp, flipped, NOW)).toBe(false);
  });

  it("rejects the sig minted for a different file id", () => {
    const { exp, sig } = parts(signedFilePath("fil_abc", SIGNED_URL_TTL_MS, NOW));
    expect(verifyFileSig("fil_other", exp, sig, NOW)).toBe(false);
  });

  it("rejects a tampered exp (sig no longer matches)", () => {
    const { sig } = parts(signedFilePath("fil_abc", SIGNED_URL_TTL_MS, NOW));
    expect(verifyFileSig("fil_abc", String(NOW + SIGNED_URL_TTL_MS * 2), sig, NOW)).toBe(false);
  });

  it("rejects missing or malformed exp/sig", () => {
    const { exp, sig } = parts(signedFilePath("fil_abc", SIGNED_URL_TTL_MS, NOW));
    expect(verifyFileSig("fil_abc", null, sig, NOW)).toBe(false);
    expect(verifyFileSig("fil_abc", exp, null, NOW)).toBe(false);
    expect(verifyFileSig("fil_abc", "not-a-number", sig, NOW)).toBe(false);
    expect(verifyFileSig("fil_abc", "12.5", sig, NOW)).toBe(false);
  });
});

describe("contentDispositionFor", () => {
  it("emits both filename forms for a non-ASCII name (non-ASCII -> _ in the fallback)", () => {
    expect(contentDispositionFor("résumé (1).pdf", false)).toBe(
      `attachment; filename="r_sum_ (1).pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%281%29.pdf`,
    );
  });

  it("escapes quotes and backslashes in the quoted fallback", () => {
    expect(contentDispositionFor('a"b\\c.txt', true)).toBe(
      `inline; filename="a\\"b\\\\c.txt"; filename*=UTF-8''a%22b%5Cc.txt`,
    );
  });

  it("keeps a plain ASCII name intact in both forms", () => {
    expect(contentDispositionFor("notes.txt", false)).toBe(
      `attachment; filename="notes.txt"; filename*=UTF-8''notes.txt`,
    );
  });
});

describe("servable", () => {
  const now = new Date("2026-08-23T12:00:00Z");
  const past = new Date(now.getTime() - 1);
  const future = new Date(now.getTime() + 1);
  const base = { purgedAt: null, retentionAt: null, scanStatus: "clean" };

  it("serves clean and skipped scans", () => {
    expect(servable({ ...base, scanStatus: "clean" }, now)).toBe(true);
    expect(servable({ ...base, scanStatus: "skipped" }, now)).toBe(true);
  });

  it("refuses pending and infected scans", () => {
    expect(servable({ ...base, scanStatus: "pending" }, now)).toBe(false);
    expect(servable({ ...base, scanStatus: "infected" }, now)).toBe(false);
  });

  it("refuses a purged file", () => {
    expect(servable({ ...base, purgedAt: past }, now)).toBe(false);
  });

  it("refuses once retention has passed; null or future retention serves", () => {
    expect(servable({ ...base, retentionAt: past }, now)).toBe(false);
    expect(servable({ ...base, retentionAt: now }, now)).toBe(false);
    expect(servable({ ...base, retentionAt: future }, now)).toBe(true);
    expect(servable(base, now)).toBe(true);
  });
});
