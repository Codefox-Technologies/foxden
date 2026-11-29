import { generateKeyPairSync } from "node:crypto";
import { decodeJwt } from "jose";
import { describe, expect, it, vi } from "vitest";

/**
 * `createSuiteMinter` reads what a token says about the person, and the key
 * that signs it, once per gateway request — never once per call. The db-backed
 * halves are counted here; the signing is real.
 */

const counts = { floor: 0, link: 0, grants: 0, keyring: 0, key: 0 };
let linked = true;

vi.mock("@/db/client", () => ({ db: {} }));
vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.test/" }) }));
vi.mock("@/modules/grants/service", () => ({
  grantsForIdentity: async () => {
    counts.grants++;
    return [{ app: "fennec", role: "admin" }];
  },
}));
vi.mock("@/modules/keys/service", () => ({
  ensureKeyring: async () => {
    counts.keyring++;
  },
  activeSigningKey: async () => {
    counts.key++;
    return { kid: "k1", privateKey: generateKeyPairSync("ed25519").privateKey };
  },
}));
vi.mock("@/modules/oidc/issuance", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertIssuanceFloor: async () => {
    counts.floor++;
    return { ok: true, role: "admin", email: "ty@codefox.ai", name: "Ty", orgId: "org_codefox" };
  },
  resolveAppUserId: async () => {
    counts.link++;
    return linked ? "usr_42" : null;
  },
}));

const { createSuiteMinter } = await import("./token");

describe("createSuiteMinter", () => {
  it("reads the person and the key once per request, and signs every token fresh", async () => {
    const mint = createSuiteMinter({} as never, "idn_mo");
    const tokens = await Promise.all(Array.from({ length: 25 }, () => mint("fennec")));
    expect(counts).toEqual({ floor: 1, link: 1, grants: 1, keyring: 1, key: 1 });
    const jtis = tokens.map((t) => (t.ok ? decodeJwt(t.token).jti : null));
    expect(new Set(jtis).size).toBe(25);
    expect(tokens.every((t) => t.ok && decodeJwt(t.token).iss === "https://admin.test")).toBe(true);
  });

  it("reads afresh for a new request, so a change in the console lands on the next one", async () => {
    linked = false;
    expect(await createSuiteMinter({} as never, "idn_mo")("fennec")).toEqual({ ok: false, reason: "not_linked" });
    linked = true;
    expect((await createSuiteMinter({} as never, "idn_mo")("fennec")).ok).toBe(true);
  });
});
