import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, pageParams } from "../src/list/cursor.ts";

describe("cursor", () => {
  it("encode → decode round-trips", () => {
    const k = new Date("2026-08-18T12:34:56.789Z");
    const cursor = encodeCursor({ k, id: "res_ABC123" });
    expect(decodeCursor(cursor)).toEqual({ k: k.toISOString(), id: "res_ABC123" });
  });

  it("round-trips a null keyset column (NULL submitted_at position)", () => {
    const cursor = encodeCursor({ k: null, id: "res_NULLK" });
    expect(decodeCursor(cursor)).toEqual({ k: null, id: "res_NULLK" });
  });

  it('garbage → "invalid"', () => {
    expect(decodeCursor("garbage")).toBe("invalid");
    // valid base64url JSON, wrong shape
    expect(decodeCursor(Buffer.from('{"a":1}').toString("base64url"))).toBe("invalid");
    expect(decodeCursor(Buffer.from('{"k":"not a date","id":"x"}').toString("base64url"))).toBe("invalid");
    // missing k entirely is misshapen, not "null cursor position"
    expect(decodeCursor(Buffer.from('{"id":"x"}').toString("base64url"))).toBe("invalid");
    expect(decodeCursor(Buffer.from('{"k":"2026-08-18T12:34:56.789Z"}').toString("base64url"))).toBe("invalid");
  });
});

describe("pageParams", () => {
  it("clamps limit to [1, 100]", () => {
    expect(pageParams(new URL("http://x/?limit=0")).limit).toBe(1);
    expect(pageParams(new URL("http://x/?limit=-5")).limit).toBe(1);
    expect(pageParams(new URL("http://x/?limit=101")).limit).toBe(100);
    expect(pageParams(new URL("http://x/?limit=40")).limit).toBe(40);
  });
});
