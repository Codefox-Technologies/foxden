import { describe, expect, it } from "vitest";
import { readMcpCredential } from "../src/mcp/credential";

const from = (h: Record<string, string>) => (n: string) => h[n.toLowerCase()] ?? null;

describe("readMcpCredential", () => {
  it("reads a Bearer Authorization header", () => {
    expect(readMcpCredential(from({ authorization: "Bearer pmk_abc" }))).toBe("pmk_abc");
    expect(readMcpCredential(from({ authorization: "bearer   pmk_abc " }))).toBe("pmk_abc");
  });

  it("reads claude.ai's static header names, with or without a Bearer prefix", () => {
    expect(readMcpCredential(from({ "x-api-key": "pfk_1" }))).toBe("pfk_1");
    expect(readMcpCredential(from({ "x-auth-token": "Bearer csk_2" }))).toBe("csk_2");
  });

  it("never falls through to another header when Authorization is present", () => {
    // The attack: a proxy strips nothing, a bad Authorization is paired with a
    // good-looking x-api-key, and the server tries both. One header decides.
    expect(readMcpCredential(from({ authorization: "Basic abc", "x-api-key": "pfk_1" }))).toBeNull();
  });

  it("returns null when nothing is carried", () => {
    expect(readMcpCredential(from({}))).toBeNull();
    expect(readMcpCredential(from({ "x-api-key": "  " }))).toBeNull();
  });
});
