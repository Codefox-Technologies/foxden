import { describe, expect, it } from "vitest";
import { deriveSubkey } from "../src/env/derive.ts";
import {
  bugIntakeDestination,
  inferEmailBackend,
  mcpAllowedHosts,
  pairedPeer,
  senderAddress,
} from "../src/env/index.ts";
import {
  RETIRED_ENV_KEYS,
  RetiredKeyConflict,
  applyRetiredKeys,
  type RetiredKey,
} from "../src/env/retired.ts";

const SECRET = "s".repeat(40);
const OTHER = "o".repeat(40);

const LEDGER: readonly RetiredKey[] = [
  { key: "AUTH_SECRET", products: ["recall"], fate: { renamedTo: "APP_SECRET" }, since: "2026-09-16" },
  { key: "BOT_PROVIDER", products: ["recall"], fate: "dead", since: "2026-09-16" },
];

describe("applyRetiredKeys", () => {
  it("moves a renamed secret to its new name, so an old .env keeps the same key bytes", () => {
    const { env, warnings } = applyRetiredKeys({ AUTH_SECRET: SECRET }, "recall", LEDGER);
    expect(env.APP_SECRET).toBe(SECRET);
    expect(warnings).toEqual(["AUTH_SECRET is retired (renamed to APP_SECRET) — remove the line from .env"]);
  });

  it("accepts both names holding the same value", () => {
    const { env } = applyRetiredKeys({ AUTH_SECRET: SECRET, APP_SECRET: SECRET }, "recall", LEDGER);
    expect(env.APP_SECRET).toBe(SECRET);
  });

  it("refuses two different values, naming the keys and never the values", () => {
    let thrown: unknown;
    try {
      applyRetiredKeys({ AUTH_SECRET: SECRET, APP_SECRET: OTHER }, "recall", LEDGER);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(RetiredKeyConflict);
    const message = (thrown as Error).message;
    expect(message).toContain("AUTH_SECRET");
    expect(message).toContain("APP_SECRET");
    expect(message).not.toContain(SECRET);
    expect(message).not.toContain(OTHER);
  });

  it("fills every name of a key that split, and keeps a name that already holds the same value", () => {
    const split: readonly RetiredKey[] = [
      { key: "ANTHROPIC_MODEL", products: ["recall"], fate: { renamedTo: "AI_MODEL_BEST", alsoTo: ["AI_MODEL_FAST"] }, since: "2026-10-21" },
    ];
    const { env, warnings } = applyRetiredKeys({ ANTHROPIC_MODEL: "m" }, "recall", split);
    expect(env).toMatchObject({ AI_MODEL_BEST: "m", AI_MODEL_FAST: "m" });
    expect(warnings).toEqual([
      "ANTHROPIC_MODEL is retired (renamed to AI_MODEL_BEST and AI_MODEL_FAST) — remove the line from .env",
    ]);
    expect(applyRetiredKeys({ ANTHROPIC_MODEL: "m", AI_MODEL_FAST: "m" }, "recall", split).env.AI_MODEL_BEST).toBe("m");
    expect(() => applyRetiredKeys({ ANTHROPIC_MODEL: "m", AI_MODEL_FAST: "other" }, "recall", split)).toThrow(
      RetiredKeyConflict,
    );
  });

  it("carries Arctic's old model nowhere in the real ledger: the AI keys it fed are retired too", () => {
    const { env, warnings } = applyRetiredKeys({ ANTHROPIC_MODEL: "the-model", AI_MODEL_BEST: "m" }, "recall");
    expect(env).not.toHaveProperty("AI_MODEL_FAST");
    expect(warnings.join("\n")).toContain("ANTHROPIC_MODEL is retired");
    expect(warnings.join("\n")).toContain("AI_MODEL_BEST is retired");
  });

  it("warns about a dead key by name only, and ignores other products' rows and blank lines", () => {
    const { warnings } = applyRetiredKeys({ BOT_PROVIDER: "selfhosted", AUTH_SECRET: "" }, "recall", LEDGER);
    expect(warnings).toEqual(["BOT_PROVIDER is retired (dead) — remove the line from .env"]);
    expect(warnings.join()).not.toContain("selfhosted");
    expect(applyRetiredKeys({ BOT_PROVIDER: "x" }, "fennec", LEDGER).warnings).toEqual([]);
  });

  it("does not modify its input", () => {
    const raw = { AUTH_SECRET: SECRET };
    applyRetiredKeys(raw, "recall", LEDGER);
    expect(raw).toEqual({ AUTH_SECRET: SECRET });
  });

  it("keeps the real ledger well formed: one row per key and product, renames point somewhere else", () => {
    const seen = new Set<string>();
    for (const row of RETIRED_ENV_KEYS) {
      for (const app of row.products) {
        const id = `${app}:${row.key}`;
        expect(seen.has(id), id).toBe(false);
        seen.add(id);
      }
      expect(row.since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (typeof row.fate === "object") {
        const targets = [row.fate.renamedTo, ...(row.fate.alsoTo ?? [])];
        expect(targets).not.toContain(row.key);
        expect(new Set(targets).size).toBe(targets.length);
      }
    }
  });
});

describe("pairedPeer", () => {
  it("stays off with an apex alone — the secret is what enables a peer", () => {
    expect(pairedPeer("pulse", "PULSE_BUG_INTAKE_SECRET", { CODEFOX_APEX: "codefox.ai" })).toBeNull();
  });

  it("resolves the apex origin once the secret is set", () => {
    expect(
      pairedPeer("pulse", "PULSE_BUG_INTAKE_SECRET", { CODEFOX_APEX: "codefox.ai", PULSE_BUG_INTAKE_SECRET: SECRET }),
    ).toEqual({ origin: "https://pulse.codefox.ai", secret: SECRET });
  });

  it("prefers an explicit origin and treats a whitespace secret as unset", () => {
    expect(
      pairedPeer("fennec", "CRM_WEBHOOK_SECRET", { FENNEC_ORIGIN: "https://crm.example.com", CRM_WEBHOOK_SECRET: SECRET }),
    ).toEqual({ origin: "https://crm.example.com", secret: SECRET });
    expect(pairedPeer("fennec", "CRM_WEBHOOK_SECRET", { FENNEC_ORIGIN: "https://crm.example.com", CRM_WEBHOOK_SECRET: "  " })).toBeNull();
  });

  it("is exactly what the bug-report button has always used", () => {
    const env = { CODEFOX_APEX: "codefox.ai", PULSE_BUG_INTAKE_SECRET: SECRET };
    expect(bugIntakeDestination(env)).toEqual(pairedPeer("pulse", "PULSE_BUG_INTAKE_SECRET", env));
    expect(bugIntakeDestination({ CODEFOX_APEX: "codefox.ai" })).toBeNull();
  });
});

describe("senderAddress", () => {
  it("builds local@apex, with a display name when given", () => {
    expect(senderAddress("forms", { CODEFOX_APEX: "codefox.ai" })).toBe("forms@codefox.ai");
    expect(senderAddress("pulse", { CODEFOX_APEX: "codefox.ai" }, undefined, "Pulse")).toBe("Pulse <pulse@codefox.ai>");
  });

  it("does not guess without an apex", () => {
    expect(senderAddress("forms", {}, "  ")).toBeUndefined();
  });
});

describe("mcpAllowedHosts", () => {
  it("answers to the origin's host, with and without the default port, in production", () => {
    expect(mcpAllowedHosts("https://pulse.codefox.ai", "production")).toEqual(["pulse.codefox.ai", "pulse.codefox.ai:443"]);
    expect(mcpAllowedHosts("http://crm.internal:8080", "production")).toEqual(["crm.internal:8080"]);
  });

  it("is off outside production", () => {
    expect(mcpAllowedHosts("http://localhost:3000", "development")).toBeUndefined();
    expect(mcpAllowedHosts("http://localhost:3000", undefined)).toBeUndefined();
  });
});

describe("inferEmailBackend", () => {
  it("keeps an explicit choice, including off with a key present", () => {
    expect(inferEmailBackend({ EMAIL_BACKEND: "none", RESEND_API_KEY: "re_x" })).toBe("none");
    expect(inferEmailBackend({ EMAIL_BACKEND: "smtp", RESEND_API_KEY: "re_x" })).toBe("smtp");
  });

  it("otherwise follows the credential, Resend first", () => {
    expect(inferEmailBackend({ RESEND_API_KEY: "re_x", SMTP_URL: "smtp://h" })).toBe("resend");
    expect(inferEmailBackend({ SMTP_URL: "smtp://h" })).toBe("smtp");
    expect(inferEmailBackend({ RESEND_API_KEY: " " })).toBe("none");
    expect(inferEmailBackend({})).toBe("none");
  });
});

describe("deriveSubkey", () => {
  it("is pinned: products and the CLI must compute the same value forever", () => {
    // Golden vectors — Admin's feed secret and `foxden init` pairing both assert these.
    expect(deriveSubkey("a".repeat(64), "feed:fennec")).toMatchInlineSnapshot(`"OVc9p-Ugr7HqHrEUrq-Xr9-NJLyaHjVzl8OSFm_lJa0"`);
    expect(deriveSubkey("a".repeat(64), "feed:corsac")).toMatchInlineSnapshot(`"zPU0K_eorIHcI6ZSpbo4dgRw-qqDcbjha2xWva6oOVY"`);
  });

  it("clears the suite's 32-character floor and separates purposes", () => {
    const fennec = deriveSubkey(SECRET, "feed:fennec");
    expect(fennec).toHaveLength(43);
    expect(fennec).not.toBe(deriveSubkey(SECRET, "feed:corsac"));
    expect(fennec).not.toBe(deriveSubkey(OTHER, "feed:fennec"));
  });

  it("refuses an empty root or purpose", () => {
    expect(() => deriveSubkey("", "feed:fennec")).toThrow();
    expect(() => deriveSubkey(SECRET, "")).toThrow();
  });
});
