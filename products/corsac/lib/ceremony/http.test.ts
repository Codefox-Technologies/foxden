import { describe, expect, it, vi } from "vitest";
import { OtpLockedError } from "@/lib/otp";
import {
  ConsentRequiredError,
  InvalidFieldError,
  InvalidStateError,
  NotFoundError,
  OtpRequiredError,
  TurnError,
  ValidationError,
} from "./errors";
import { extractMeta, toResponse } from "./http";

describe("toResponse", () => {
  const cases: Array<[string, Error, number]> = [
    ["NotFoundError", new NotFoundError("no such ceremony"), 404],
    ["TurnError", new TurnError("not your turn"), 409],
    ["InvalidStateError", new InvalidStateError("document is voided"), 409],
    ["ConsentRequiredError", new ConsentRequiredError("consent first"), 403],
    ["OtpRequiredError", new OtpRequiredError("verify the code"), 403],
    ["ValidationError", new ValidationError("a value is required"), 422],
    ["InvalidFieldError", new InvalidFieldError("bad geometry"), 422],
  ];

  for (const [name, error, status] of cases) {
    it(`${name} → ${status} with the error message`, async () => {
      const res = toResponse(error);
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error: error.message });
    });
  }

  it("OtpLockedError → 429 with lockedUntil", async () => {
    const lockedUntil = new Date("2026-08-17T12:00:00.000Z");
    const res = toResponse(new OtpLockedError(lockedUntil));
    expect(res.status).toBe(429);
    const body = await res.json();
    expect(body.lockedUntil).toBe(lockedUntil.toISOString());
    expect(typeof body.error).toBe("string");
  });

  it("unknown error → 500 with a generic body, cause logged", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = toResponse(new Error("db exploded: secret dsn"));
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).not.toContain("secret");
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("extractMeta", () => {
  it("takes the first hop of x-forwarded-for and the user-agent", () => {
    const req = new Request("http://localhost/api/sign/t", {
      headers: { "x-forwarded-for": "a, b", "user-agent": "UA/1.0" },
    });
    expect(extractMeta(req)).toEqual({ ip: "a", userAgent: "UA/1.0" });
  });

  it("returns undefined fields when the headers are absent", () => {
    const req = new Request("http://localhost/api/sign/t");
    expect(extractMeta(req)).toEqual({ ip: undefined, userAgent: undefined });
  });
});
