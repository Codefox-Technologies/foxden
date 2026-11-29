import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as sharedEnv from "@codefox/shared/env";
import { backstageOpen, codesCannotArrive, parseEnv } from "./env";

const base = {
  DATABASE_URL: "postgres://x/y",
  APP_SECRET: "a".repeat(32),
  BASE_URL: "http://localhost:3000",
  ORG_NAME: "Codefox",
  EMAIL_BACKEND: "none",
  ALLOWED_EMAIL_DOMAINS: "example.com",
};

describe("parseEnv", () => {
  it("refuses to boot without ALLOWED_EMAIL_DOMAINS, naming it: there is no codefox.ai default any more", () => {
    const { ALLOWED_EMAIL_DOMAINS: _unset, ...rest } = base;
    expect(() => parseEnv(rest)).toThrow(/ALLOWED_EMAIL_DOMAINS is unset/);
    expect(() => parseEnv({ ...base, ALLOWED_EMAIL_DOMAINS: "" })).toThrow(/ALLOWED_EMAIL_DOMAINS is unset/);
  });

  it("rejects a short APP_SECRET", () => {
    expect(() => parseEnv({ ...base, APP_SECRET: "short" })).toThrow(/APP_SECRET/);
  });
  it("ACCESS_ENFORCEMENT defaults to shadow, never enforce", () => {
    expect(parseEnv(base).ACCESS_ENFORCEMENT).toBe("shadow");
  });
  it("PEOPLE_MANAGED_BY: blank is corsac; admin boots only with Admin connected and enforcing", () => {
    expect(parseEnv({ ...base, PEOPLE_MANAGED_BY: "" }).PEOPLE_MANAGED_BY).toBe("corsac");
    expect(() => parseEnv({ ...base, PEOPLE_MANAGED_BY: "admin" })).toThrow(/PEOPLE_MANAGED_BY=admin needs Codefox Admin connected/);
    expect(() => parseEnv({ ...base, PEOPLE_MANAGED_BY: "fennec" })).toThrow();
    const connected = {
      ...base,
      PEOPLE_MANAGED_BY: "admin",
      CODEFOX_AUTH_ISSUER: "https://admin.example.com",
      CODEFOX_AUTH_ORIGIN: "https://admin.example.com",
      CODEFOX_AUTH_FEED_SECRET: "f".repeat(32),
    };
    expect(() => parseEnv(connected)).toThrow(/ACCESS_ENFORCEMENT=enforce/);
    expect(parseEnv({ ...connected, ACCESS_ENFORCEMENT: "enforce" }).PEOPLE_MANAGED_BY).toBe("admin");
  });
});

/**
 * The e2e backstage (app/api/dev/*, healthz/enqueue-smoke-job) mints keys and reads reset links with no session.
 * `foxden init` seeds EMAIL_BACKEND=none on real installs, so that alone must never open it.
 */
describe("backstageOpen", () => {
  it("stays shut on a seeded production install (EMAIL_BACKEND=none, no opt-in)", () => {
    expect(backstageOpen(parseEnv(base))).toBe(false);
  });
  it("opens only with E2E_BACKSTAGE=1 and EMAIL_BACKEND=none", () => {
    expect(backstageOpen(parseEnv({ ...base, E2E_BACKSTAGE: "1" }))).toBe(true);
    expect(backstageOpen(parseEnv({ ...base, E2E_BACKSTAGE: "0" }))).toBe(false);
    expect(backstageOpen({ E2E_BACKSTAGE: "1", EMAIL_BACKEND: "resend" })).toBe(false);
  });
});

describe("codesCannotArrive", () => {
  it("is true on a fresh install's mail-off box, false once mail is on", () => {
    expect(codesCannotArrive(parseEnv(base))).toBe(true);
    // Mail is on when the backend has its key: a backend named without one sends nothing (mailConfigured, #3119).
    expect(codesCannotArrive(parseEnv({ ...base, EMAIL_BACKEND: "resend", RESEND_API_KEY: "re_unit_test" }))).toBe(false);
  });
  it("is false under the e2e backstage, which reads the code back from the dev mailbox", () => {
    expect(codesCannotArrive(parseEnv({ ...base, E2E_BACKSTAGE: "1" }))).toBe(false);
  });
});

/**
 * compose.prod.yaml enumerates the containers' environment instead of loading
 * the .env, so a key missing from its `&env` anchor never reaches the app,
 * whatever /opt/corsac/.env says. That has shipped twice: the bug-report pair
 * (#804), then CODEFOX_APEX and the four suite-exchange keys. Grep-based,
 * because what it guards is the absence of a line.
 */
describe("compose.prod.yaml", () => {
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

  /** Read before the schema sees anything: `withSuiteOrigins` derives the suite origins from it. */
  const readOutsideSchema = ["CODEFOX_APEX"];
  /** Keys the schema reads that compose deliberately does not pass, each with why. */
  const notPassed: Record<string, string> = {
    E2E_BACKSTAGE: "opens the e2e routes (app/api/dev/*); only smoke.sh sets it, never production",
    // The public playground (lib/playground.ts) is one install with a compose of its own; a customer's production
    // box is never a playground, so its compose must not be able to turn one on by an inherited variable.
    PLAYGROUND_MODE: "only the playground's own compose sets it",
    PLAYGROUND_RETENTION_DAYS: "read only with PLAYGROUND_MODE=on, which only the playground's own compose sets",
    PLAYGROUND_AI_DAILY_LIMIT: "read only with PLAYGROUND_MODE=on, which only the playground's own compose sets",
    PLAYGROUND_UPLOAD_DAILY_LIMIT: "read only with PLAYGROUND_MODE=on, which only the playground's own compose sets",
    PLAYGROUND_SEND_DAILY_LIMIT: "read only with PLAYGROUND_MODE=on, which only the playground's own compose sets",
  };

  it("passes every key parseEnv reads", () => {
    const shapes = new Map(Object.entries(sharedEnv).filter(([name]) => name.endsWith("Shape")));
    const source = readFileSync(path.join(appRoot, "lib/config/env.ts"), "utf8");
    const read = new Set(readOutsideSchema);
    for (const m of source.matchAll(/^\s+([A-Z][A-Z0-9_]+):\s/gm)) read.add(m[1]!);
    for (const m of source.matchAll(/^\s+\.\.\.([a-zA-Z]+Shape)\b/gm)) {
      for (const key of Object.keys(shapes.get(m[1]!) ?? {})) read.add(key);
    }
    expect([...read]).toContain("APP_SECRET"); // spreads resolved, not only literal keys

    const lines = readFileSync(path.join(appRoot, "compose.prod.yaml"), "utf8").split("\n");
    const passed = new Set<string>();
    for (const line of lines.slice(lines.findIndex((l) => /^\s+environment: &env$/.test(l)) + 1)) {
      if (/^\s*(#.*)?$/.test(line)) continue;
      const key = /^ {6}([A-Z][A-Z0-9_]*):/.exec(line);
      if (!key) break;
      passed.add(key[1]!);
    }

    const missing = [...read].filter((k) => !passed.has(k) && !(k in notPassed));
    expect(missing, `compose.prod.yaml's &env anchor never passes ${missing.join(", ")} — add KEY: \${KEY:-}`).toEqual([]);
    const stale = Object.keys(notPassed).filter((k) => !read.has(k) || passed.has(k));
    expect(stale, `notPassed lists ${stale.join(", ")}, which the schema no longer reads or compose now passes`).toEqual([]);
  });
});

/**
 * Suite database plan §7.1 (M0a-ii): app and worker connect as `corsac_app`, which owns nothing, and their list
 * (`&env`, on `app`) holds none of the box's own secrets: the owner's password, the runtime login's password as a key,
 * the updater's secret, the registry token. `migrate` alone holds the owner's URL. Every key of the example is either
 * passed to them or named here as the box's alone.
 */
describe("compose.prod.yaml: the runtime login", () => {
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const compose = readFileSync(path.join(appRoot, "compose.prod.yaml"), "utf8");
  const example = readFileSync(path.join(appRoot, ".env.production.example"), "utf8");
  const service = (name: string) => {
    const services = compose.slice(compose.indexOf("\nservices:"));
    const start = services.indexOf(`\n  ${name}:\n`);
    if (start < 0) throw new Error(`no ${name} service in compose.prod.yaml`);
    const rest = services.slice(start + 1).split("\n").slice(1);
    return rest.slice(0, rest.findIndex((line) => /^ {0,2}\S/.test(line))).join("\n");
  };
  const anchorKeys = (() => {
    const lines = service("app").split("\n");
    const keys: string[] = [];
    for (const line of lines.slice(lines.findIndex((l) => /^ {4}environment: &env$/.test(l)) + 1)) {
      if (/^\s*(#.*)?$/.test(line)) continue;
      const key = /^ {6}([A-Z][A-Z0-9_]*):/.exec(line);
      if (!key) break;
      keys.push(key[1]!);
    }
    return keys;
  })();
  /** In .env, and for the box alone: compose's own settings, the updater's, the backups' and the database logins. */
  const BOX_ONLY = [
    "POSTGRES_PASSWORD",
    "CORSAC_DB_APP_PASSWORD",
    "UPDATER_SECRET",
    "UPDATER_REGISTRY_USERNAME",
    "UPDATER_REGISTRY_TOKEN",
    "UPDATER_MIN_FREE_GB",
    "UPDATER_SNAPSHOT_KEEP",
    "UPDATER_AUTO_UPDATE",
    "UPDATER_CHECK",
    "COMPOSE_PROFILES",
    "COMPOSE_FILE",
    "TAG",
    // Read on the box by deploy/backup.sh, never by the app.
    "BACKUP_PASSPHRASE_FILE",
    "BACKUP_RCLONE_REMOTE",
    "BACKUP_KEEP_DAYS",
    "BACKUP_ALERT_CMD",
    "BACKUP_HEARTBEAT_CMD",
  ];

  it("app holds the list, the worker the same list, and none of the three reads .env whole", () => {
    expect(anchorKeys).toContain("APP_SECRET");
    expect(service("worker")).toMatch(/^ {4}environment: \*env$/m);
    for (const name of ["app", "worker", "migrate"]) expect(service(name)).not.toMatch(/^\s+env_file:/m);
  });

  it("every key of the example is either theirs or the box's, never both", () => {
    const exampleKeys = [...new Set([...example.matchAll(/^#?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!))];
    expect(anchorKeys.filter((k) => BOX_ONLY.includes(k))).toEqual([]);
    expect(exampleKeys.filter((k) => !anchorKeys.includes(k) && !BOX_ONLY.includes(k))).toEqual([]);
  });

  it("app and worker connect as corsac_app; the owner's password reaches migrate alone", () => {
    expect(service("app")).toMatch(
      /^ {6}DATABASE_URL: postgres:\/\/corsac_app:\$\{CORSAC_DB_APP_PASSWORD:\?[^}]*\}@db:5432\/corsac$/m,
    );
    expect(service("app")).not.toMatch(/POSTGRES_PASSWORD/);
    expect(service("worker")).not.toMatch(/POSTGRES_PASSWORD/);
    expect(service("migrate")).toMatch(/^ {6}DATABASE_URL: postgres:\/\/corsac:\$\{POSTGRES_PASSWORD\}@db:5432\/corsac$/m);
    expect(service("migrate")).toMatch(/^ {6}CORSAC_DB_APP_PASSWORD: \$\{CORSAC_DB_APP_PASSWORD:\?/m);
    expect(service("migrate")).not.toMatch(/\*env/);
  });
});
