import { expect, it } from "vitest";
import { signPairRequest, verifyPairRequest } from "../src/contracts/door.ts";

const SECRET = "s".repeat(32);
const path = "/api/suite/call";
const rawBody = JSON.stringify({ actorEmail: "ruth@example.com" });
const check = (headers: Record<string, string>, over: { path?: string; rawBody?: string } = {}) => verifyPairRequest({ path, rawBody, headers: new Headers(headers), secret: SECRET, ...over });

it("takes what was signed for this address with this secret, and nothing else", () => {
  const signed = signPairRequest(path, rawBody, SECRET);
  expect(check(signed)).toEqual({ ok: true });
  expect(check(signed, { path: "/api/suite/read" })).toEqual({ ok: false, code: "bad_signature" });
  expect(check(signed, { rawBody: `${rawBody} ` })).toEqual({ ok: false, code: "bad_signature" });
  expect(check(signPairRequest(path, rawBody, "t".repeat(32)))).toEqual({ ok: false, code: "bad_signature" });
  expect(check(signPairRequest(path, rawBody, SECRET, () => new Date(Date.now() - 301_000)))).toEqual({ ok: false, code: "stale_request" });
  expect(check({})).toEqual({ ok: false, code: "bad_timestamp" });
});
