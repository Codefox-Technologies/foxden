import { describe, expect, it } from "vitest";
import {
  adminConnected,
  adminPeer,
  artifactOrigins,
  bugReportDestination,
  codefoxAuthConfig,
  corsac,
  corsacDoor,
  corsacEvents,
  email,
  entraConfig,
  fennecPeer,
  googleOidcConfig,
  parseEnv,
  renderer,
  roomsOrigin,
  suiteOrigins,
} from "./env";

const base = { DATABASE_URL: "postgres://x/y", BASE_URL: "https://library.example.test/", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" };

describe("Library's environment", () => {
  it("needs only the database, its own origin and a real secret", () => {
    expect(parseEnv(base).BASE_URL).toBe(base.BASE_URL);
    expect(() => parseEnv({ ...base, APP_SECRET: "short" })).toThrow(/32 characters/);
    expect(() => parseEnv({ ...base, APP_SECRET: "replace-me-with-a-generated-secret-value" })).toThrow(/placeholder/);
  });

  it("keeps every door and link off until its own variables are set, and blank is unset", () => {
    const e = parseEnv({ ...base, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "", ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "" });
    expect(googleOidcConfig(e)).toBeNull();
    expect(entraConfig(e)).toBeNull();
    // The Microsoft pair alone opens its door, as Google's does; the tenant list is optional.
    expect(entraConfig(parseEnv({ ...base, ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "s" }))).toMatchObject({ allowedTenants: [] });
    const on = parseEnv({ ...base, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", ENTRA_CLIENT_ID: "id", ENTRA_CLIENT_SECRET: "s", ENTRA_ALLOWED_TENANTS: "T1" });
    expect(googleOidcConfig(on)?.redirectUri).toBe("https://library.example.test/api/auth/google/callback");
    expect(entraConfig(on)).toMatchObject({ allowedTenants: ["t1"], redirectUri: "https://library.example.test/api/auth/microsoft/callback" });
  });

  it("takes a collab URL only as ws or wss", () => {
    expect(parseEnv(base).COLLAB_URL).toBeUndefined();
    expect(parseEnv({ ...base, COLLAB_URL: "ws://127.0.0.1:3481/collab" }).COLLAB_URL).toBe("ws://127.0.0.1:3481/collab");
    expect(() => parseEnv({ ...base, COLLAB_URL: "https://library.example.test/collab" })).toThrow(/ws:\/\/ or wss:\/\//);
  });

  it("never lets an apex switch anything on", () => {
    const e = parseEnv({ ...base, CODEFOX_APEX: "codefox.example.test" });
    expect(e.PULSE_ORIGIN).toBe("https://pulse.codefox.example.test");
    expect(bugReportDestination(e)).toBeNull();
    expect(codefoxAuthConfig(e)).toBeNull();
  });

  it("signs in through Admin as the library client, and relays bug reports, once each one's variables are set", () => {
    const e = parseEnv({ ...base, CODEFOX_AUTH_ISSUER: "https://admin.example.test/", PULSE_ORIGIN: "https://pulse.example.test", PULSE_BUG_INTAKE_SECRET: "a-bug-intake-secret-of-32-characters-x" });
    expect(codefoxAuthConfig(e)).toEqual({ issuer: "https://admin.example.test", clientId: "library", redirectUri: "https://library.example.test/api/auth/codefox/callback" });
    expect(bugReportDestination(e)).toEqual({ origin: "https://pulse.example.test", secret: "a-bug-intake-secret-of-32-characters-x" });
  });

  describe("PEOPLE_MANAGED_BY", () => {
    const admin = {
      CODEFOX_AUTH_ISSUER: "https://admin.example.test",
      CODEFOX_AUTH_ORIGIN: "https://admin.example.test",
      CODEFOX_AUTH_FEED_SECRET: "a-feed-secret-of-at-least-32-characters",
      ACCESS_ENFORCEMENT: "enforce",
    };

    it("is Library's own unless set, and blank is unset, even with Admin connected", () => {
      expect(parseEnv(base).PEOPLE_MANAGED_BY).toBe("library");
      expect(parseEnv({ ...base, PEOPLE_MANAGED_BY: "" }).PEOPLE_MANAGED_BY).toBe("library");
      expect(parseEnv({ ...base, ...admin }).PEOPLE_MANAGED_BY).toBe("library");
    });

    it("takes managers only with Admin connected and enforcing, the apex standing in for the origin", () => {
      expect(parseEnv({ ...base, ...admin, PEOPLE_MANAGED_BY: "admin" }).PEOPLE_MANAGED_BY).toBe("admin");
      const { CODEFOX_AUTH_ORIGIN: _origin, ...viaApex } = admin;
      expect(parseEnv({ ...base, ...viaApex, CODEFOX_APEX: "example.test", PEOPLE_MANAGED_BY: "admin" }).PEOPLE_MANAGED_BY).toBe("admin");
      expect(() => parseEnv({ ...base, PEOPLE_MANAGED_BY: "admin" })).toThrow(
        /PEOPLE_MANAGED_BY=admin needs Codefox Admin connected; set CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN \(or CODEFOX_APEX\), CODEFOX_AUTH_FEED_SECRET, ACCESS_ENFORCEMENT=enforce/,
      );
      expect(() => parseEnv({ ...base, ...admin, ACCESS_ENFORCEMENT: "shadow", PEOPLE_MANAGED_BY: "admin" })).toThrow(/ACCESS_ENFORCEMENT=enforce/);
      expect(() => parseEnv({ ...base, ...admin, PEOPLE_MANAGED_BY: "Admin" })).toThrow(/PEOPLE_MANAGED_BY/);
    });
  });

  describe("phase 2's integrations", () => {
    const secret = "f".repeat(64);
    const off = (e: ReturnType<typeof parseEnv>) => ({ rooms: roomsOrigin(e), renderer: renderer(e), email: email(e), fennec: fennecPeer(e), corsac: corsac(e), corsacEvents: corsacEvents(e) });
    const allOff = { rooms: null, renderer: null, email: null, fennec: null, corsac: null, corsacEvents: null };

    it("are all off with an apex and nothing else, though the apex names Fennec's and Corsac's origins", () => {
      const e = parseEnv({ ...base, CODEFOX_APEX: "codefox.example.test" });
      expect(e.FENNEC_ORIGIN).toBe("https://crm.codefox.example.test");
      expect(e.CORSAC_ORIGIN).toBe("https://sign.codefox.example.test");
      expect(off(e)).toEqual(allOff);
      expect(off(parseEnv(base))).toEqual(allOff);
    });

    it("each turns on with its own keys only", () => {
      const apex = { ...base, CODEFOX_APEX: "codefox.example.test" };
      expect(off(parseEnv({ ...apex, LIBRARY_ROOMS_ORIGIN: "https://rooms.example.test/" }))).toEqual({ ...allOff, rooms: "https://rooms.example.test" });
      expect(off(parseEnv({ ...apex, LIBRARY_RENDERER_URL: "http://renderer:3482/" }))).toEqual({ ...allOff, renderer: { url: "http://renderer:3482" } });
      expect(off(parseEnv({ ...apex, RESEND_API_KEY: "re_key", LIBRARY_EMAIL_FROM: "Library <library@example.test>" }))).toEqual({
        ...allOff,
        email: { backend: "resend", apiKey: "re_key", from: "Library <library@example.test>", webhookSecret: null },
      });
      // Mail by SMTP, as the suite's transport offers it (build phase §10.3): the server's address and the sender.
      expect(off(parseEnv({ ...apex, SMTP_URL: "smtps://user:pass@smtp.example.test:465", LIBRARY_EMAIL_FROM: "library@example.test" }))).toEqual({
        ...allOff,
        email: { backend: "smtp", smtpUrl: "smtps://user:pass@smtp.example.test:465", from: "library@example.test", webhookSecret: null },
      });
      // Both set and no EMAIL_BACKEND: Resend, as before, so an .env written before SMTP keeps sending the same way.
      expect(email(parseEnv({ ...apex, RESEND_API_KEY: "re_key", SMTP_URL: "smtp://smtp.example.test", LIBRARY_EMAIL_FROM: "library@example.test" }))).toMatchObject({ backend: "resend" });
      expect(email(parseEnv({ ...apex, EMAIL_BACKEND: "smtp", RESEND_API_KEY: "re_key", SMTP_URL: "smtp://smtp.example.test", LIBRARY_EMAIL_FROM: "library@example.test" }))).toMatchObject({ backend: "smtp" });
      expect(off(parseEnv({ ...apex, LIBRARY_FENNEC_SECRET: secret }))).toEqual({ ...allOff, fennec: { origin: "https://crm.codefox.example.test", secret } });
      // Without an apex the secret alone has nowhere to go: Fennec's origin is its own key then.
      expect(fennecPeer(parseEnv({ ...base, LIBRARY_FENNEC_SECRET: secret }))).toBeNull();
      expect(fennecPeer(parseEnv({ ...base, LIBRARY_FENNEC_SECRET: secret, FENNEC_ORIGIN: "https://crm.example.test/" }))).toEqual({ origin: "https://crm.example.test", secret });
      expect(off(parseEnv({ ...apex, CORSAC_API_KEY: "csk_key" }))).toEqual({ ...allOff, corsac: { origin: "https://sign.codefox.example.test", apiKey: "csk_key" } });
      // The webhook secret adds Corsac's events to a working Corsac, and is nothing on its own.
      expect(off(parseEnv({ ...apex, CORSAC_WEBHOOK_SECRET: secret }))).toEqual(allOff);
      expect(corsacEvents(parseEnv({ ...apex, CORSAC_API_KEY: "csk_key", CORSAC_WEBHOOK_SECRET: secret }))).toEqual({ origin: "https://sign.codefox.example.test", apiKey: "csk_key", webhookSecret: secret });
    });

    it("refuses at boot what would half work: mail without a sender, a rooms host sharing the app's cookies, weak secrets", () => {
      expect(() => parseEnv({ ...base, RESEND_API_KEY: "re_key" })).toThrow(/both RESEND_API_KEY and LIBRARY_EMAIL_FROM/);
      expect(() => parseEnv({ ...base, LIBRARY_EMAIL_FROM: "library@example.test" })).toThrow(/both RESEND_API_KEY and LIBRARY_EMAIL_FROM/);
      expect(() => parseEnv({ ...base, SMTP_URL: "smtp://smtp.example.test" })).toThrow(/or SMTP_URL in place of the key/);
      expect(() => parseEnv({ ...base, EMAIL_BACKEND: "smtp", LIBRARY_EMAIL_FROM: "library@example.test" })).toThrow(/SMTP_URL required when EMAIL_BACKEND=smtp/);
      // EMAIL_BACKEND=none is mail off, keys and sender left as they are.
      expect(email(parseEnv({ ...base, EMAIL_BACKEND: "none", RESEND_API_KEY: "re_key", LIBRARY_EMAIL_FROM: "library@example.test" }))).toBeNull();
      expect(() => parseEnv({ ...base, LIBRARY_ROOMS_ORIGIN: "https://library.example.test:8443" })).toThrow(/another host than BASE_URL's/);
      expect(() => parseEnv({ ...base, LIBRARY_ROOMS_ORIGIN: "https://rooms.example.test/r" })).toThrow(/an origin/);
      expect(() => parseEnv({ ...base, LIBRARY_ROOMS_ORIGIN: "ftp://rooms.example.test" })).toThrow(/an origin/);
      expect(() => parseEnv({ ...base, LIBRARY_FENNEC_SECRET: "short" })).toThrow(/at least 32/);
      expect(() => parseEnv({ ...base, LIBRARY_FENNEC_SECRET: "change-me-to-the-pair-secret-xxxxxxxxxx" })).toThrow(/placeholder/);
      expect(() => parseEnv({ ...base, CORSAC_WEBHOOK_SECRET: "short" })).toThrow(/at least 16/);
    });

    it("serves artifacts' frames on BASE_URL, and outsiders' on the rooms origin when there is one", () => {
      expect(artifactOrigins(parseEnv(base))).toEqual({ app: new URL(base.BASE_URL).origin, rooms: new URL(base.BASE_URL).origin });
      expect(artifactOrigins(parseEnv({ ...base, LIBRARY_ROOMS_ORIGIN: "https://rooms.example.com" })).rooms).toBe("https://rooms.example.com");
    });
  });

  describe("phase 3's settings", () => {
    it("refuse at boot what no install could mean", () => {
      const positive = [
        "LIBRARY_COMMENT_MAX_CHARS", "LIBRARY_MENTIONS_PER_COMMENT", "LIBRARY_THREADS_PER_PAGE", "LIBRARY_OPEN_PROPOSALS_PER_PAGE", "LIBRARY_NOTICE_STALE_HOURS",
        "LIBRARY_INBOX_RETENTION_DAYS", "LIBRARY_AI_SESSION_IDLE_MINUTES", "LIBRARY_REVERT_PAGES_PER_CALL", "LIBRARY_TEMPLATE_MAX_PAGES",
      ];
      for (const k of positive) {
        expect(() => parseEnv({ ...base, [k]: "0" }), k).toThrow();
        expect(() => parseEnv({ ...base, [k]: "1.5" }), k).toThrow();
      }
      expect(parseEnv({ ...base, LIBRARY_CLOSED_PROPOSAL_DAYS: "0" }).LIBRARY_CLOSED_PROPOSAL_DAYS).toBe(0);
      expect(() => parseEnv({ ...base, LIBRARY_CLOSED_PROPOSAL_DAYS: "-1" })).toThrow();
      expect(parseEnv({ ...base, LIBRARY_DIGEST_HOUR: "23" }).LIBRARY_DIGEST_HOUR).toBe(23);
      for (const hour of ["24", "-1", "8.5"]) expect(() => parseEnv({ ...base, LIBRARY_DIGEST_HOUR: hour }), hour).toThrow();
      expect(() => parseEnv({ ...base, LIBRARY_DEFAULT_TIME_ZONE: "Mars/Olympus" })).toThrow(/LIBRARY_DEFAULT_TIME_ZONE is an IANA time zone/);
      expect(() => parseEnv({ ...base, LIBRARY_ROOM_TIME_ZONE: "Mars/Olympus" })).toThrow(/LIBRARY_ROOM_TIME_ZONE is an IANA time zone/);
    });
  });

  describe("phase 4's settings", () => {
    const FEED = "library-feed-secret-of-at-least-32-characters";

    it("refuse at boot what no install could mean", () => {
      const positive = ["LIBRARY_ASK_PAGES", "LIBRARY_ASK_PASSAGE_CHARS", "LIBRARY_ASK_CONTEXT_CHARS", "LIBRARY_ASK_ANSWER_TOKENS", "LIBRARY_ASK_PAGE_TOKENS", "LIBRARY_ASK_PER_MINUTE", "LIBRARY_ASK_LOG_DAYS", "LIBRARY_SUITE_TIMEOUT_MS", "LIBRARY_SUITE_REFS_PER_VIEW"];
      for (const k of positive) {
        expect(() => parseEnv({ ...base, [k]: "0" }), k).toThrow();
        expect(() => parseEnv({ ...base, [k]: "1.5" }), k).toThrow();
        expect(() => parseEnv({ ...base, [k]: "lots" }), k).toThrow();
      }
      expect(() => parseEnv({ ...base, LIBRARY_ASK_PASSAGE_CHARS: "3000", LIBRARY_ASK_CONTEXT_CHARS: "2000" })).toThrow(/LIBRARY_ASK_PASSAGE_CHARS is longer than LIBRARY_ASK_CONTEXT_CHARS/);
      expect(() => parseEnv({ ...base, LIBRARY_CORSAC_SECRET: "short" })).toThrow(/at least 32/);
      expect(() => parseEnv({ ...base, LIBRARY_CORSAC_SECRET: "change-me-to-the-pair-secret-xxxxxxxxxx" })).toThrow(/placeholder/);
      expect(() => parseEnv({ ...base, RECALL_ORIGIN: "meet" })).toThrow();
    });

    it("read no AI key or model, connected or not: a retired one boots and is dropped, never parsed", () => {
      const leftover = { ANTHROPIC_API_KEY: "sk-ant-x", AI_API_KEY: "sk-proj-x", AI_MODEL_BEST: "m", AI_EMBED_API_KEY: "pa-x", AI_EMBED_MODEL: "e" };
      const alone = parseEnv({ ...base, ...leftover });
      for (const k of Object.keys(leftover)) expect(alone, k).not.toHaveProperty(k);
      expect(adminConnected(alone)).toBe(false);
      expect(parseEnv(base).LIBRARY_HYBRID_MIN_SIMILARITY).toBe(0.3);
      expect(() => parseEnv({ ...base, LIBRARY_HYBRID_MIN_SIMILARITY: "1.5" })).toThrow();
      const connected = parseEnv({ ...base, CODEFOX_AUTH_ORIGIN: "https://admin.example.test", CODEFOX_AUTH_FEED_SECRET: FEED, ...leftover });
      expect(connected).not.toHaveProperty("ANTHROPIC_API_KEY");
      expect(adminConnected(connected)).toBe(true);
      expect(adminPeer(connected)).toEqual({ origin: "https://admin.example.test", secret: FEED });
    });

    it("never let an apex switch anything on: it names the origins, and Admin, Arctic and the Corsac door stay off", () => {
      const e = parseEnv({ ...base, CODEFOX_APEX: "codefox.example.test" });
      expect(suiteOrigins(e)).toEqual({ fennec: "https://crm.codefox.example.test", recall: "https://meet.codefox.example.test", corsac: "https://sign.codefox.example.test" });
      expect(adminConnected(e)).toBe(false);
      expect(corsacDoor(e)).toBeNull();
      const secret = "c".repeat(64);
      expect(corsacDoor(parseEnv({ ...base, CODEFOX_APEX: "codefox.example.test", LIBRARY_CORSAC_SECRET: secret }))).toEqual({ origin: "https://sign.codefox.example.test", secret });
      expect(suiteOrigins(parseEnv({ ...base, CODEFOX_APEX: "codefox.example.test", RECALL_ORIGIN: "https://arctic.example.test/" })).recall).toBe("https://arctic.example.test");
    });
  });
});
