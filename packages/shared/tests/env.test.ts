import { describe, expect, it, vi } from "vitest";
import { z } from "zod/v3";
import {
  accessFeedShape,
  allowedEmailDomains,
  appSecretShape,
  entraConfigured,
  entraCredentials,
  entraOAuthShape,
  firstOwnerShape,
  googleOAuthConfigured,
  googleOAuthShape,
  libraryFennecShape,
  pairedPeer,
  optionalSignInDomainsShape,
  signInDomainsShape,
  stripBlanks,
} from "../src/env/index.ts";

describe("stripBlanks", () => {
  it("treats an empty value as unset, so an unconfigured optional is not a boot failure", () => {
    // The exact production shape: compose passes `VAR: ${VAR:-}`, so a variable
    // absent from /opt/<product>/.env arrives as "" rather than undefined.
    const schema = z.object({ CORSAC_ORIGIN: z.string().url().optional() });
    expect(() => schema.parse({ CORSAC_ORIGIN: "" })).toThrow();
    expect(schema.parse(stripBlanks({ CORSAC_ORIGIN: "" }))).toEqual({});
  });

  it("leaves a blank REQUIRED var reported as missing, not as malformed", () => {
    // The reason filtering beats wrapping each optional in a preprocess: the
    // operator's mistake is an empty line in .env, and "required" says so.
    const schema = z.object({ DATABASE_URL: z.string().url() });
    const result = schema.safeParse(stripBlanks({ DATABASE_URL: "" }));
    expect(result.success).toBe(false);
    expect(result.error!.issues[0]!.code).toBe("invalid_type");
  });
});

describe("allowedEmailDomains", () => {
  it("normalizes the forms an operator actually writes", () => {
    // Both Fennec and Corsac shipped this function; a disagreement about "@"
    // or case is one product admitting a user the other refuses.
    expect(allowedEmailDomains(" @Codefox.ai , example.COM ,, ")).toEqual([
      "codefox.ai",
      "example.com",
    ]);
  });
});

describe("shared fragments", () => {
  it("APP_SECRET refuses anything under 32 characters", () => {
    const schema = z.object(appSecretShape);
    expect(schema.safeParse({ APP_SECRET: "a".repeat(31) }).success).toBe(false);
    expect(schema.safeParse({ APP_SECRET: "a".repeat(32) }).success).toBe(true);
  });

  it("APP_SECRET refuses a long-enough placeholder", () => {
    // The Fennec example once shipped a 38-character "change-me-…" value: over
    // the floor, so a hand copy of the example booted with it.
    const schema = z.object(appSecretShape);
    expect(schema.safeParse({ APP_SECRET: "change-me-to-a-long-random-string-32ch" }).success).toBe(false);
    expect(schema.safeParse({ APP_SECRET: "generate-with--openssl-rand-hex-32-xx" }).success).toBe(false);
    expect(schema.safeParse({ APP_SECRET: "f".repeat(64) }).success).toBe(true);
  });

  it("the feed secret's floor matches what Admin will mint", () => {
    // Admin's FEED_SECRET_* are all min(32). A consumer floor below that could
    // never be met by a value the producer accepts, so it guarded nothing.
    const schema = z.object(accessFeedShape);
    expect(schema.safeParse({ CODEFOX_AUTH_FEED_SECRET: "a".repeat(31) }).success).toBe(false);
    expect(schema.safeParse({ CODEFOX_AUTH_FEED_SECRET: "a".repeat(32) }).success).toBe(true);
  });

  it("the Library ↔ Fennec secret refuses a short or placeholder value, and an apex alone opens no link", () => {
    const schema = z.object(libraryFennecShape);
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ LIBRARY_FENNEC_SECRET: "a".repeat(31) }).success).toBe(false);
    expect(schema.safeParse({ LIBRARY_FENNEC_SECRET: "replace-me-with-the-pair-secret-xxxxxx" }).success).toBe(false);
    const secret = "f".repeat(64);
    expect(schema.parse({ LIBRARY_FENNEC_SECRET: secret }).LIBRARY_FENNEC_SECRET).toBe(secret);
    // Library resolves Fennec through pairedPeer: the apex names the origin, only the secret switches it on.
    expect(pairedPeer("fennec", "LIBRARY_FENNEC_SECRET", { CODEFOX_APEX: "example.com" })).toBeNull();
    expect(pairedPeer("fennec", "LIBRARY_FENNEC_SECRET", { CODEFOX_APEX: "example.com", LIBRARY_FENNEC_SECRET: secret })).toEqual({
      origin: "https://crm.example.com",
      secret,
    });
  });

  it("access enforcement defaults to shadow, never to enforce", () => {
    // `enforce` by default denies every user the console has no fact about
    // yet, which is how Fennec locked itself out on 2026-08-03.
    expect(z.object(accessFeedShape).parse({}).ACCESS_ENFORCEMENT).toBe("shadow");
  });

  it("sign-in domains have no default: a box that never set them refuses to boot and names the variable", () => {
    // The default was codefox.ai, so a self-hosted box admitted every @codefox.ai Google account.
    const parsed = z.object(signInDomainsShape).safeParse({});
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toMatch(/^ALLOWED_EMAIL_DOMAINS is unset/);
    expect(z.object(signInDomainsShape).safeParse({ ALLOWED_EMAIL_DOMAINS: "" }).error?.issues[0]?.message).toMatch(/^ALLOWED_EMAIL_DOMAINS is unset/);
    expect(z.object(signInDomainsShape).parse({ ALLOWED_EMAIL_DOMAINS: "example.com" }).ALLOWED_EMAIL_DOMAINS).toBe("example.com");
  });

  it("a free-mail domain is refused as a sign-in domain, naming the variable", () => {
    // owner@gmail.com used to seed ALLOWED_EMAIL_DOMAINS=gmail.com: every Gmail account was then a member.
    const parsed = z.object(signInDomainsShape).safeParse({ ALLOWED_EMAIL_DOMAINS: "acme.com, @Gmail.com" });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toMatch(/^ALLOWED_EMAIL_DOMAINS lists gmail\.com, a free-mail domain/);
    expect(z.object(signInDomainsShape).parse({ ALLOWED_EMAIL_DOMAINS: "acme.com,example.org" }).ALLOWED_EMAIL_DOMAINS).toBe("acme.com,example.org");
  });

  it("the optional sign-in domains are unset, never codefox.ai", () => {
    expect(z.object(optionalSignInDomainsShape).parse({}).ALLOWED_EMAIL_DOMAINS).toBeUndefined();
  });

  it("the first owner is one normalized address, or nobody — never a boot failure", () => {
    const schema = z.object(firstOwnerShape);
    const owner = (raw: string | undefined) => schema.parse({ SEED_OWNER_EMAIL: raw }).SEED_OWNER_EMAIL;
    expect(owner(undefined)).toBeUndefined();
    expect(owner("   ")).toBeUndefined();
    expect(owner(" Owner@Example.org ")).toBe("owner@example.org");
    // A typo names nobody (with a warning) rather than stopping a running box.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(owner("owner@")).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/SEED_OWNER_EMAIL/));
    warn.mockRestore();
  });

  it("googleOAuthConfigured is true only when both halves are present", () => {
    const schema = z.object(googleOAuthShape);
    const half = schema.parse({ GOOGLE_CLIENT_ID: "id" });
    const both = schema.parse({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s" });
    expect(googleOAuthConfigured(schema.parse({}))).toBe(false);
    expect(googleOAuthConfigured(half)).toBe(false);
    expect(googleOAuthConfigured(both)).toBe(true);
  });

  it("Entra is configured on the client pair alone, as Google is; the tenant list is optional", () => {
    const schema = z.object(entraOAuthShape);
    const half = schema.parse({ ENTRA_CLIENT_ID: "id" });
    const two = schema.parse({ ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "s" });
    const blankList = schema.parse({ ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "s", ENTRA_ALLOWED_TENANTS: " , " });
    const all = schema.parse({ ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "s", ENTRA_ALLOWED_TENANTS: "AAA-1, bbb-2 ccc-3" });
    expect(entraConfigured(schema.parse({}))).toBe(false);
    expect(entraConfigured(half)).toBe(false);
    expect(entraCredentials(two)).toEqual({ clientId: "id", clientSecret: "s", allowedTenants: [] });
    expect(entraCredentials(blankList)).toEqual({ clientId: "id", clientSecret: "s", allowedTenants: [] });
    expect(entraCredentials(all)).toEqual({ clientId: "id", clientSecret: "s", allowedTenants: ["aaa-1", "bbb-2", "ccc-3"] });
  });
});
