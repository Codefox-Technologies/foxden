import { describe, expect, it } from "vitest";
import type { SuiteTokenVerifier } from "@codefox/shared/mcp/suite-token.ts";
import type { Database } from "@/lib/db/client";
import { resolveSuiteActor } from "@/lib/mcp/suite-auth";

/** The suite gateway's token at Culpeo's /api/mcp: who it becomes, and every way it is refused. */

const USER = { id: "0b6f6c4e-9a51-4d3c-8f0e-2a1d6c9e7b11", email: "ty@codefox.ai", name: "Ty", role: "admin", status: "active" };

function fakeDb(rows: unknown[]): Database {
  const chain = { select: () => chain, from: () => chain, where: () => chain, limit: async () => rows };
  return chain as unknown as Database;
}

const verifying = (claims: Record<string, unknown>): SuiteTokenVerifier =>
  (async () => ({ ok: true, claims: { iat: 1, ...claims } })) as unknown as SuiteTokenVerifier;

describe("resolveSuiteActor", () => {
  it("acts as the linked user", async () => {
    const actor = await resolveSuiteActor(fakeDb([USER]), "jws", verifying({ app_user_id: USER.id }));
    expect(actor).toEqual({ ...USER, keyId: "foxden_gateway" });
  });

  it("refuses with no issuer configured", async () => {
    expect(await resolveSuiteActor(fakeDb([USER]), "jws", null)).toBeNull();
  });

  it("refuses a token the verifier rejects (a replay, a sign-in assertion)", async () => {
    const replayed = (async () => ({ ok: false, code: "replayed" })) as unknown as SuiteTokenVerifier;
    expect(await resolveSuiteActor(fakeDb([USER]), "jws", replayed)).toBeNull();
  });

  it("never falls back to the email: no app_user_id, or one that is not a user id, refuses", async () => {
    expect(await resolveSuiteActor(fakeDb([USER]), "jws", verifying({ email: USER.email }))).toBeNull();
    expect(await resolveSuiteActor(fakeDb([USER]), "jws", verifying({ app_user_id: "usr_1" }))).toBeNull();
  });

  it("refuses an unknown or inactive user", async () => {
    expect(await resolveSuiteActor(fakeDb([]), "jws", verifying({ app_user_id: USER.id }))).toBeNull();
    const off = { ...USER, status: "disabled" };
    expect(await resolveSuiteActor(fakeDb([off]), "jws", verifying({ app_user_id: USER.id }))).toBeNull();
  });
});
