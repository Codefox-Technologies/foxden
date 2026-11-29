import { describe, expect, it } from "vitest";
import { parseEnv } from "./env";
import { envProblems, envRefusal } from "./env-problems";

const base = { DATABASE_URL: "postgres://cape_app:x@db:5432/cape", APP_SECRET: "a".repeat(64), BASE_URL: "https://calls.example.com", ORG_NAME: "Example" };
const refusal = (raw: Record<string, string>) => { try { parseEnv(raw); } catch (error) { return envProblems(error); } return null; };

describe("20 Oct 2026: a bad .env is refused one key per line, never as a zod dump", () => {
  it("names each key and its rule", () => {
    const problems = refusal({ ...base, CAPE_SETUP_TOKEN: "short", TWILIO_ACCOUNT_SID: "XX123", TWILIO_AUTH_TOKEN: "t", TWILIO_API_KEY_SID: "SK1", TWILIO_API_KEY_SECRET: "s" });
    expect(problems).toHaveLength(2);
    expect(problems!.some(p => p.startsWith("CAPE_SETUP_TOKEN: "))).toBe(true);
    expect(problems!.some(p => p.startsWith("TWILIO_ACCOUNT_SID: "))).toBe(true);
  });
  it("a rule across keys says so without a key in front", () => {
    expect(refusal({ ...base, CODEFOX_APEX: "example.com" })).toEqual(["CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET must be set together"]);
  });
  it("never prints a value", () => {
    const secret = "do-not-print-me";
    const text = envRefusal(refusal({ ...base, APP_SECRET: secret })!, "engine");
    expect(text).toContain("APP_SECRET: ");
    expect(text).not.toContain(secret);
    expect(text).toContain("docker compose up -d");
  });
  it("is null for anything that is not the environment's refusal", () => {
    expect(envProblems(new Error("engine_lease_held"))).toBeNull();
  });
});
