import { describe, expect, it } from "vitest";
import { buildConfigState, capabilitiesFor, configLine, MAILBOX_KEYS } from "../src/contracts/config-state.ts";

const [DOMAIN, KEY] = MAILBOX_KEYS;
const mailbox = (env: Record<string, string>) => buildConfigState({ app: "communications", env, connected: true, sso: true }).items.find((item) => item.id === "mailbox")!;
const line = (env: Record<string, string>) => configLine(mailbox(env), { app: "communications", name: "Culpeo" });

describe("support by email, as Admin reads it", () => {
  it("is Culpeo's alone, and nothing is wrong without it", () => {
    expect(capabilitiesFor("communications")).toContain("mailbox");
    expect(capabilitiesFor("fennec")).not.toContain("mailbox");
    expect(mailbox({})).toEqual({ id: "mailbox", status: "missing" });
    expect(line({}).tone).toBe("optional");
  });

  it("needs both values: one alone is a thing to finish, named and never shown", () => {
    const half = mailbox({ [KEY]: "key-0123456789abcdef" });
    expect(half).toEqual({ id: "mailbox", status: "misconfigured", detail: DOMAIN });
    expect(line({ [KEY]: "key-0123456789abcdef" }).tone).toBe("attention");
    expect(mailbox({ [DOMAIN]: "in.example.com", [KEY]: "key-0123456789abcdef" })).toEqual({ id: "mailbox", status: "ready", via: "own" });
  });
});
