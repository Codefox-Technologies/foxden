import { decodeJwt, SignJWT } from "jose";
import * as decoding from "lib0/decoding";
import { describe, expect, it, vi } from "vitest";
import { encodeSaved, readSaved } from "./protocol";
import { COLLAB_TOKEN_TYP, mintCollabToken, verifyCollabToken, type CollabClaims } from "./token";

const secret = "collab-token-unit-test-secret-000000";
const claims: CollabClaims = { userId: "usr_a", organisationId: "org_x.test", pageId: "pge_1", canEdit: true, epoch: 3 };

describe("the collab token", () => {
  it("carries who, which page, whether they may edit, and the epoch", async () => {
    const token = await mintCollabToken(claims, secret);
    expect(await verifyCollabToken(token, secret)).toEqual(claims);
    // The browser reads what it needs without the secret.
    expect(decodeJwt(token)).toMatchObject({ sub: "usr_a", page: "pge_1", edit: true, epoch: 3 });
  });

  it("refuses another secret, another purpose, an expired token and a malformed one", async () => {
    expect(await verifyCollabToken(await mintCollabToken(claims, secret), `${secret}-other`)).toBeNull();
    // Signed with the root secret itself, not the collab key derived from it.
    const raw = await new SignJWT({ org: "org_x.test", page: "pge_1", edit: true, epoch: 0 })
      .setProtectedHeader({ alg: "HS256", typ: COLLAB_TOKEN_TYP })
      .setSubject("usr_a")
      .setExpirationTime("1m")
      .sign(new TextEncoder().encode(secret));
    expect(await verifyCollabToken(raw, secret)).toBeNull();
    const expired = await mintCollabToken(claims, secret);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 10 * 60_000);
      expect(await verifyCollabToken(expired, secret)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    expect(await verifyCollabToken("not.a.token", secret)).toBeNull();
  });
});

describe("the protocol", () => {
  it("round-trips a save's answer, version or refusal", () => {
    for (const result of [{ ok: true, version: 7 }, { ok: false, reason: "clash" }] as const) {
      const d = decoding.createDecoder(encodeSaved(42, result));
      decoding.readVarUint(d);
      expect(readSaved(d)).toEqual({ requestId: 42, result });
    }
  });
});
