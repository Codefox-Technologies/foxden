import { describe, expect, it, vi } from "vitest";

// env() is memoised on first call and lib/db/client reads it: set the process env before any hoisted import can.
vi.hoisted(() => {
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "pairing-unit-test-secret-32chars!!!!";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
});

import { decryptSecret } from "@/lib/crypto/secretbox";
import { getPairing, serverPairing } from "./pairing";

const SECRET = "s".repeat(43); // the derived secret is 43 characters; a fixture, not a credential

describe("serverPairing: the env pairing foxden writes (pampas->fennec)", () => {
  it("is Fennec's origin and website secret when both are set, the origin without a trailing slash", () => {
    expect(serverPairing({ FENNEC_ORIGIN: "https://crm.example.com/", FENNEC_WEBSITE_SECRET: SECRET })).toEqual({
      baseUrl: "https://crm.example.com",
      secret: SECRET,
    });
  });

  it("is off while either half is blank, or the secret is under Fennec's floor", () => {
    expect(serverPairing({ FENNEC_ORIGIN: "https://crm.example.com", FENNEC_WEBSITE_SECRET: undefined })).toBeNull();
    expect(serverPairing({ FENNEC_ORIGIN: undefined, FENNEC_WEBSITE_SECRET: SECRET })).toBeNull();
    expect(serverPairing({ FENNEC_ORIGIN: "https://crm.example.com", FENNEC_WEBSITE_SECRET: "short" })).toBeNull();
  });
});

describe("getPairing with an env pairing", () => {
  it("answers from the env without reading the database, sealed like a stored pairing", async () => {
    const pairing = await getPairing("fennec", { FENNEC_ORIGIN: "https://crm.example.com", FENNEC_WEBSITE_SECRET: SECRET });
    expect(pairing).toMatchObject({ kind: "fennec", baseUrl: "https://crm.example.com", source: "server", pairedBy: null, lastOkAt: null });
    expect(pairing!.secretEnc).not.toContain(SECRET);
    expect(decryptSecret(pairing!.secretEnc)).toBe(SECRET);
  });
});
