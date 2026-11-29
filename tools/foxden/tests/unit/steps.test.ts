import { describe, expect, test } from "bun:test";
import { DEFAULT_CONFIG_PATH, STEPS, loadInitConfig, parseStepFlags, resolveAnswers, stepsForSelection, emailForInstall, adminWayInIssue, validateTenantId, type InitStep } from "../../src/commands/init/steps.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { CAPS_INTERACTIVE, CAPS_NON_INTERACTIVE } from "../support/init-caps.ts";

/** Arctic's own registry — what every §4.2/§4.6 case below is about. Passing it
 * explicitly keeps these cases independent of steps another product owns, as `init` does. */
const RECALL_STEPS = stepsForSelection([loadManifest("recall")]);
/** `resolveAnswers` over that registry, a script's terminal and an empty filesystem, unless a case says otherwise. */
const resolve = (over: Partial<Parameters<typeof resolveAnswers>[0]> = {}) =>
  resolveAnswers({ steps: RECALL_STEPS, args: [], env: {}, caps: CAPS_NON_INTERACTIVE, fs: new FakeFs(), ...over });

describe("step registry — the §4.2 acceptance test", () => {
  test("every step is supplyable non-interactively: flag + FOXDEN_ env var + config key", () => {
    for (const step of STEPS) {
      expect(step.id, `${step.id}: id`).toBeTruthy();
      expect(step.title, `${step.id}: title`).toBeTruthy();
      expect(step.flag.startsWith("--"), `${step.id}: flag "${step.flag}" must be a long flag`).toBe(true);
      expect(step.envVar, `${step.id}: envVar`).toMatch(/^FOXDEN_[A-Z0-9_]+$/);
      expect(step.configKey, `${step.id}: configKey`).toBe(step.id);
    }
  });

  test("ids, flags, env vars and config keys are all unique", () => {
    const uniq = (values: string[]) => new Set(values).size === values.length;
    expect(uniq(STEPS.map((s) => s.id))).toBe(true);
    expect(uniq(STEPS.map((s) => s.flag))).toBe(true);
    expect(uniq(STEPS.map((s) => s.envVar))).toBe(true);
    expect(uniq(STEPS.map((s) => s.configKey))).toBe(true);
  });

  test("§4.5: a secret's flag names a FILE, never a value; a non-secret has a config path", async () => {
    const fs = new FakeFs();
    for (const step of STEPS) {
      if (step.secret) {
        expect(step.flagKind, `${step.id} is secret so its flag must take a path`).toBe("file");
        expect(step.flag.endsWith("-file"), `${step.id}: ${step.flag}`).toBe(true);
      } else {
        expect(step.flagKind).toBe("value");
        // A non-secret step must actually be accepted from foxden.yaml.
        fs.seed(DEFAULT_CONFIG_PATH, `${step.configKey}: someValue\n`);
        const config = await loadInitConfig(fs, DEFAULT_CONFIG_PATH);
        expect(config[step.configKey]).toBe("someValue");
      }
    }
  });

  test("the registry is install.sh's prompt set, in install.sh's order, plus the T9 backup pair", () => {
    expect(STEPS.map((s) => s.id)).toEqual([
      "address", // Codefox's free address or your own domain: never asked unless `init` offers it
      "domain",
      "adminEmail",
      "orgName",
      "signInMethod",
      "resendFromEmail",
      "resendApiKey",
      "people", // Admin and a product that can hand over its people: who manages them
      "googleClientId",
      "googleClientSecret",
      "entraClientId",
      "entraClientSecret",
      "entraTenantId",
      "aiMode",
      "aiApiKey",
      "registryUsername",
      "registryToken",
      "basicAuthUser",
      "basicAuthPass",
      "backupPassphraseFile",
      "backupRcloneRemote",
    ]);
  });

  test("summarize masks every secret and never leaks the value", () => {
    for (const step of STEPS) {
      const summary = step.summarize("hunter2-super-secret");
      if (step.secret) {
        expect(summary).not.toContain("hunter2-super-secret");
      } else {
        expect(summary).toContain("hunter2-super-secret");
      }
    }
  });
});

describe("flag parsing", () => {
  test("--flag value and --flag=value are equivalent; unrelated args are ignored", () => {
    const a = parseStepFlags(["--dry-run", "--domain", "meet.example.com", "--json"]);
    const b = parseStepFlags(["--domain=meet.example.com"]);
    expect(a.values.domain).toBe("meet.example.com");
    expect(b.values.domain).toBe("meet.example.com");
    expect(a.errors).toEqual([]);
  });

  test("a flag with no value is an error naming what it wants", () => {
    expect(parseStepFlags(["--registry-token-file"]).errors[0]).toContain("needs a file path");
    expect(parseStepFlags(["--domain"]).errors[0]).toContain("needs a value");
  });
});

describe("resolution precedence (§4.6): flag > env > foxden.yaml > prompt", () => {
  const baseAnswers = {
    adminEmail: "ops@example.com",
    aiApiKey: "",
    registryUsername: "codefox-bot",
    registryToken: "ghp_token",
    basicAuthUser: "arctic",
    basicAuthPass: "pw",
    backupPassphraseFile: "/etc/foxden/arctic-backup.pass",
    backupRcloneRemote: "",
  };

  async function resolveWith(opts: {
    args?: string[];
    env?: Record<string, string | undefined>;
    config?: string;
  }) {
    const fs = new FakeFs();
    if (opts.config !== undefined) fs.seed(DEFAULT_CONFIG_PATH, opts.config);
    return resolve({
      args: opts.args ?? [],
      configPath: opts.config !== undefined ? DEFAULT_CONFIG_PATH : undefined,
      env: {
        FOXDEN_ADMIN_EMAIL: baseAnswers.adminEmail,
        FOXDEN_REGISTRY_USERNAME: baseAnswers.registryUsername,
        FOXDEN_REGISTRY_TOKEN: baseAnswers.registryToken,
        FOXDEN_BASIC_AUTH_USER: baseAnswers.basicAuthUser,
        FOXDEN_BASIC_AUTH_PASS: baseAnswers.basicAuthPass,
        FOXDEN_ANTHROPIC_API_KEY: "",
        FOXDEN_BACKUP_PASSPHRASE_FILE: baseAnswers.backupPassphraseFile,
        FOXDEN_BACKUP_RCLONE_REMOTE: "",
        ...opts.env,
      },
      fs,
    });
  }

  test("flag beats env beats config", async () => {
    const fromFlag = await resolveWith({
      args: ["--domain", "flag.example.com"],
      env: { FOXDEN_DOMAIN: "env.example.com" },
      config: "domain: config.example.com\n",
    });
    expect(fromFlag.ok && fromFlag.answers.domain).toBe("flag.example.com");
    expect(fromFlag.ok && fromFlag.sources.domain).toBe("flag");

    const fromEnv = await resolveWith({
      env: { FOXDEN_DOMAIN: "env.example.com" },
      config: "domain: config.example.com\n",
    });
    expect(fromEnv.ok && fromEnv.answers.domain).toBe("env.example.com");
    expect(fromEnv.ok && fromEnv.sources.domain).toBe("env");

    const fromConfig = await resolveWith({ config: "domain: config.example.com\n" });
    expect(fromConfig.ok && fromConfig.answers.domain).toBe("config.example.com");
    expect(fromConfig.ok && fromConfig.sources.domain).toBe("config");
  });

  test("a secret arrives from a --*-file flag, and the trailing newline is not part of it", async () => {
    const fs = new FakeFs();
    fs.seed("/run/secrets/token", "ghp_from_file\n");
    const result = await resolve({
      args: ["--domain", "meet.example.com", "--registry-token-file", "/run/secrets/token"],
      env: {
        FOXDEN_ADMIN_EMAIL: baseAnswers.adminEmail,
        FOXDEN_REGISTRY_USERNAME: baseAnswers.registryUsername,
        FOXDEN_REGISTRY_TOKEN: "env_token",
        FOXDEN_BASIC_AUTH_USER: "arctic",
        FOXDEN_BASIC_AUTH_PASS: "pw",
      },
      fs,
    });
    expect(result.ok && result.answers.registryToken).toBe("ghp_from_file");
  });

  test("a missing --*-file target is an error naming the flag and the path", async () => {
    const result = await resolve({ args: ["--registry-token-file", "/nope"] });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain("--registry-token-file /nope: no such file");
  });

  test("an invalid value from a flag/env/config is an error, never a silent prompt fallback", async () => {
    const result = await resolveWith({ env: { FOXDEN_DOMAIN: "https://meet.example.com" } });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain("FOXDEN_DOMAIN");
    expect(!result.ok && result.message).toContain("bare domain");
  });
});

describe("foxden.yaml", () => {
  test("§4.5: a secret key in the config is rejected, naming both alternatives", async () => {
    const fs = new FakeFs();
    fs.seed(DEFAULT_CONFIG_PATH, "domain: meet.example.com\nregistryToken: ghp_oops\n");
    await expect(loadInitConfig(fs, DEFAULT_CONFIG_PATH)).rejects.toThrow(
      /"registryToken", which is a secret.*--registry-token-file <path>.*FOXDEN_REGISTRY_TOKEN/s,
    );
  });

  test("resolveAnswers surfaces that rejection as exit 2, not a stack trace", async () => {
    const fs = new FakeFs();
    fs.seed(DEFAULT_CONFIG_PATH, "basicAuthPass: hunter2\n");
    const result = await resolve({ fs, configPath: DEFAULT_CONFIG_PATH });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.exitCode).toBe(2);
    expect(!result.ok && result.message).toContain("--basic-auth-pass-file");
  });

  test("an unknown key names the keys that are known", async () => {
    const fs = new FakeFs();
    fs.seed(DEFAULT_CONFIG_PATH, "domian: typo.example.com\n");
    await expect(loadInitConfig(fs, DEFAULT_CONFIG_PATH)).rejects.toThrow(/unknown key "domian".*Known keys: address, domain/s);
  });

  test("an absent config file is not an error", async () => {
    expect(await loadInitConfig(new FakeFs(), DEFAULT_CONFIG_PATH)).toEqual({});
  });
});

describe("foxden.yaml ownership (C3): root reads only a root-owned, non-writable config", () => {
  const CONFIG = "/etc/foxden/foxden.yaml";
  const GOOD = "domain: meet.example.com\n";

  test("accepts a 0600 root-owned config", async () => {
    const fs = new FakeFs();
    fs.seed(CONFIG, GOOD, 0o600, 0);
    expect(await loadInitConfig(fs, CONFIG)).toEqual({ domain: "meet.example.com" });
  });

  test("refuses a config owned by a third party, naming the file and the fix", async () => {
    const fs = new FakeFs();
    fs.seed(CONFIG, GOOD, 0o600, 1000);
    await expect(loadInitConfig(fs, CONFIG, undefined, 501)).rejects.toThrow(/owned by uid 1000, not by root or by you.*chown root:root/s);
  });

  test("SB1.8: accepts a config the reader owns — `--host` installs read it on the laptop, where nobody is root", async () => {
    const fs = new FakeFs();
    fs.seed(CONFIG, GOOD, 0o600, 501);
    expect(await loadInitConfig(fs, CONFIG, undefined, 501)).toEqual({ domain: "meet.example.com" });
    // Root's file is still fine for anyone; the go-w rule is unchanged.
    fs.seed(CONFIG, GOOD, 0o600, 0);
    expect(await loadInitConfig(fs, CONFIG, undefined, 501)).toEqual({ domain: "meet.example.com" });
    fs.seed(CONFIG, GOOD, 0o664, 501);
    await expect(loadInitConfig(fs, CONFIG, undefined, 501)).rejects.toThrow(/group- or world-writable/s);
  });

  test("refuses a world-writable config, naming the file and the fix", async () => {
    const fs = new FakeFs();
    fs.seed(CONFIG, GOOD, 0o666, 0);
    await expect(loadInitConfig(fs, CONFIG)).rejects.toThrow(/world-writable.*chmod go-w/s);
  });

  test("refuses a group-writable config too", async () => {
    const fs = new FakeFs();
    fs.seed(CONFIG, GOOD, 0o664, 0);
    await expect(loadInitConfig(fs, CONFIG)).rejects.toThrow(/group- or world-writable/s);
  });

  test("no config is read without an explicit --config path", async () => {
    const fs = new FakeFs();
    // A hostile config at the default cwd path: it must never be read when resolveAnswers is called without a configPath.
    fs.seed(DEFAULT_CONFIG_PATH, "domain: attacker.example.com\n", 0o666, 1000);
    const result = await resolve({
      args: ["--domain", "meet.example.com"],
      env: {
        FOXDEN_ADMIN_EMAIL: "ops@example.com",
        FOXDEN_REGISTRY_USERNAME: "bot",
        FOXDEN_REGISTRY_TOKEN: "t",
        FOXDEN_BASIC_AUTH_USER: "arctic",
        FOXDEN_BASIC_AUTH_PASS: "pw",
      },
      fs,
    });
    // The planted config was neither read nor allowed to fail the run.
    expect(result.ok).toBe(true);
    expect(result.ok && result.answers.domain).toBe("meet.example.com");
  });
});

describe("non-interactive mode", () => {
  test("reports EVERY missing step at once with all three spellings, and exits 2", async () => {
    const result = await resolve({ args: ["--domain", "meet.example.com"] });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.exitCode).toBe(2);
    // Batch, not first-failure: every non-optional unresolved step is named.
    for (const id of ["adminEmail", "basicAuthPass"]) {
      expect(result.message).toContain(id);
    }
    // Not demanded: steps that carry their own default (basicAuthUser=arctic).
    expect(result.message).not.toContain("basicAuthUser");
    expect(result.message).not.toContain("--registry-token-file"); // optional now
    expect(result.message).toContain("FOXDEN_ADMIN_EMAIL");
    expect(result.message).toContain("foxden.yaml: adminEmail");
    expect(result.message).toContain("(secret, not accepted in foxden.yaml)");
    // The one step it must NOT demand: the optional API key.
    expect(result.message).not.toContain("aiApiKey");
  });

  test("optional steps default to blank rather than blocking the run", async () => {
    const fs = new FakeFs();
    fs.seed(
      DEFAULT_CONFIG_PATH,
      "domain: meet.example.com\nadminEmail: ops@example.com\nregistryUsername: bot\nbasicAuthUser: arctic\n",
    );
    const result = await resolve({
      env: { FOXDEN_REGISTRY_TOKEN: "t", FOXDEN_BASIC_AUTH_PASS: "p" },
      fs,
      configPath: DEFAULT_CONFIG_PATH,
    });
    expect(result.ok).toBe(true);
    expect(result.ok && result.answers.backupRcloneRemote).toBe("");
    // A non-optional step with a default still resolves to that default.
    expect(result.ok && result.answers.backupPassphraseFile).toBe("/etc/foxden/arctic-backup.pass");
  });
});

describe("stepsForSelection (Phase 2) — applicability from the manifests", () => {
  const ids = (selection: string[]) => stepsForSelection(selection.map((id) => loadManifest(id))).map((s) => s.id);

  test("Arctic alone is the Phase 1 registry plus its optional Google and Microsoft clients, order intact", () => {
    // Every step Arctic's own manifest wires — other products' questions (orgName) are filtered out.
    expect(ids(["recall"])).toEqual([
      "address",
      "domain",
      "adminEmail",
      "googleClientId",
      "googleClientSecret",
      "entraClientId",
      "entraClientSecret",
      "entraTenantId",
      "registryUsername",
      "registryToken",
      "basicAuthUser",
      "basicAuthPass",
      "backupPassphraseFile",
      "backupRcloneRemote",
    ]);
  });

  test("a shared-ingress selection drops Arctic's Basic-Auth and passphrase questions, but KEEPS the off-site one", () => {
    // `backupRcloneRemote` is here on purpose. It used to be gated on "is Arctic
    // selected", making R5 (an off-site backup target) Arctic-only while the
    // hand-over screen printed the off-site command for EVERY product (audit
    // 08-docs-parity H2). It is now gated on "does any selected manifest DECLARE
    // BACKUP_RCLONE_REMOTE", which all four do. `backupPassphraseFile` stays
    // Arctic-only: every other product gets /etc/foxden/<id>-backup.pass generated.
    expect(ids(["fennec", "management", "pampas"])).toEqual([
      "address",
      "domain",
      "adminEmail",
      "orgName",
      "signInMethod",
      "resendFromEmail",
      "resendApiKey",
      "people",
      "googleClientId",
      "googleClientSecret",
      "entraClientId",
      "entraClientSecret",
      "entraTenantId",
      "aiMode", // with Admin selected the key goes to its gateway; the products need no model
      "aiApiKey",
      "registryUsername",
      "registryToken",
      "backupRcloneRemote",
    ]);
  });

  test("without Admin, no AI question: a product never takes a key or a model, and its AI stays off", () => {
    expect(ids(["fennec", "pampas"])).toEqual([
      "address",
      "domain",
      "adminEmail",
      "orgName",
      "googleClientId",
      "googleClientSecret",
      "entraClientId", // Fennec's own Entra sign-in
      "entraClientSecret",
      "entraTenantId",
      "registryUsername",
      "registryToken",
      "backupRcloneRemote",
    ]);
  });

  test("basicAuthPass rides on a generated bcrypt row, not on a product id", () => {
    const recallSteps = ids(["recall"]);
    expect(recallSteps).toContain("basicAuthPass");
    expect(ids(["fennec"])).not.toContain("basicAuthPass");
  });

  test("Microsoft is asked, optionally, only where Admin, Fennec or Arctic is selected", () => {
    const entra = ["entraClientId", "entraClientSecret", "entraTenantId"];
    for (const selection of [["management"], ["fennec"], ["recall"]]) {
      const steps = stepsForSelection(selection.map((id) => loadManifest(id))).filter((s) => entra.includes(s.id));
      expect(steps.map((s) => s.id)).toEqual(entra);
      expect(steps.every((s) => s.optional === true && s.validate("") === null)).toBe(true);
    }
    for (const selection of [["corsac"], ["pampas"], ["communications"]]) {
      expect(ids(selection).some((id) => entra.includes(id))).toBe(false);
    }
    // The secret stays out of argv, foxden.yaml and the cleartext resume state.
    const secret = STEPS.find((s) => s.id === "entraClientSecret")!;
    expect(secret.secret).toBe(true);
    expect(secret.flagKind).toBe("file");
  });

  test("Google is required nowhere: Admin, Arctic and Fennec all start without a client", () => {
    const google = (selection: string[]) =>
      stepsForSelection(selection.map((id) => loadManifest(id))).filter((s) => s.id.startsWith("googleClient"));
    // Fennec's Google client carries the Workspace integration too, and Fennec still starts without it.
    for (const selection of [["management"], ["recall"], ["fennec"], ["fennec", "management"]]) {
      const steps = google(selection);
      expect(steps).toHaveLength(2);
      expect(steps.every((s) => s.optional === true && s.validate("") === null)).toBe(true);
      expect(steps[0]!.title).toContain("blank = none");
      expect(steps[0]!.validate("a\nb")).toContain("one line");
    }
    // Asked for by name (the sign-in question answered "google"), it is required again.
    const tuned = google(["fennec", "management"])[0]!.retune!({ signInMethod: "google" }, true)!;
    expect(tuned.optional).toBe(false);
    expect(tuned.validate!("")).not.toBeNull();
    // The registry itself is untouched: the narrowing is per selection.
    expect(STEPS.find((s) => s.id === "googleClientId")!.optional).toBeUndefined();
  });

  test("an Admin install with Microsoft and email resolves without a Google answer", async () => {
    const result = await resolveAnswers({
      steps: stepsForSelection([loadManifest("management")]),
      args: ["--domain", "example.com", "--admin-email", "ops@example.com", "--entra-client-id", "app-id",
        "--entra-tenant-id", "0f3c1a2b-1111-2222-3333-444455556666"],
      env: { FOXDEN_RESEND_API_KEY: "re_fixture_1234567890123456", FOXDEN_RESEND_FROM_EMAIL: "signin@example.com", FOXDEN_ENTRA_CLIENT_SECRET: "s3cret", FOXDEN_REGISTRY_USERNAME: "u", FOXDEN_REGISTRY_TOKEN: "t" },
      caps: CAPS_NON_INTERACTIVE,
      fs: new FakeFs(),
    });
    expect(result.ok).toBe(true);
    expect(result.ok && result.answers.googleClientId).toBe("");
    expect(result.ok && result.answers.entraTenantId).toBe("0f3c1a2b-1111-2222-3333-444455556666");
  });

  test("the tenant answer is one directory id", () => {
    expect(validateTenantId("")).toBeNull();
    expect(validateTenantId("0F3C1A2B-1111-2222-3333-444455556666")).toBeNull();
    expect(validateTenantId("contoso.onmicrosoft.com")).toContain("one GUID");
    expect(validateTenantId("0f3c1a2b-1111-2222-3333-444455556666,0f3c1a2b-1111-2222-3333-444455556667")).toContain("one GUID");
  });

  test("the shared registry credentials are asked for every selection", () => {
    for (const selection of [["recall"], ["fennec"], ["pampas"], ["fennec", "management"]]) {
      const stepIds = ids(selection);
      expect(stepIds).toContain("registryUsername");
      expect(stepIds).toContain("registryToken");
    }
  });
});

// --env-file: the environment, from a file (or an env dump on stdin)

describe("--env-file — one file carries every FOXDEN_* answer, secrets included", () => {
  const { parseEnvFile, envWithFile, loadEnvFile, InitConfigError } = require("../../src/commands/init/steps.ts") as typeof import("../../src/commands/init/steps.ts");

  test("accepts every step's env var and FOXDEN_PRODUCTS; ignores what is not ours (an `env` dump has PATH)", () => {
    const vars = parseEnvFile(
      [
        "FOXDEN_PRODUCTS=fennec,admin",
        "FOXDEN_DOMAIN=example.com",
        "export FOXDEN_REGISTRY_TOKEN='ghp_secret'",
        "PATH=/usr/bin",
        "HOME=/root",
      ].join("\n"),
      "install.env",
    );
    expect(vars).toEqual({
      FOXDEN_PRODUCTS: "fennec,admin",
      FOXDEN_DOMAIN: "example.com",
      FOXDEN_REGISTRY_TOKEN: "ghp_secret",
    });
  });

  test("a FOXDEN_* name nothing reads is refused with the nearest spelling — a typo must not become a missing answer", () => {
    expect(() => parseEnvFile("FOXDEN_DOMIAN=example.com\n", "install.env")).toThrow(/FOXDEN_DOMIAN, which nothing reads.*Did you mean FOXDEN_DOMAIN\?/s);
    expect(() => parseEnvFile("FOXDEN_DOMIAN=example.com\n", "install.env")).toThrow(InitConfigError);
  });

  test("a step's name without its prefix is the likeliest slip and is named as such", () => {
    expect(() => parseEnvFile("ANTHROPIC_API_KEY=sk-x\n", "install.env")).toThrow(/sets ANTHROPIC_API_KEY; the wizard reads it as FOXDEN_ANTHROPIC_API_KEY/);
    expect(() => parseEnvFile("DOMAIN=example.com\n", "-")).toThrow(/--env-file - \(stdin\) sets DOMAIN/);
  });

  test("text that is not KEY=value is refused by line, never partly read", () => {
    expect(() => parseEnvFile("FOXDEN_DOMAIN=example.com\nnot a line\n", "install.env")).toThrow(/not KEY=value text:\n {2}line 2: not KEY=value/);
  });

  test("a file other users can write is refused (the same C3 rule as foxden.yaml); one others can read only warns, and only with a secret in it", () => {
    expect(() => parseEnvFile("FOXDEN_DOMAIN=x.com\n", "install.env", STEPS, 0o666)).toThrow(/group- or world-writable \(mode 666\).*chmod go-w install.env/s);

    const warnings: string[] = [];
    parseEnvFile("FOXDEN_REGISTRY_TOKEN=ghp_x\n", "install.env", STEPS, 0o644, (l) => warnings.push(l));
    expect(warnings).toEqual(["foxden init: install.env carries a secret and other users can read it; fix it with `chmod 600 install.env`."]);

    warnings.length = 0;
    parseEnvFile("FOXDEN_REGISTRY_TOKEN=ghp_x\n", "install.env", STEPS, 0o600, (l) => warnings.push(l));
    parseEnvFile("FOXDEN_DOMAIN=x.com\n", "install.env", STEPS, 0o644, (l) => warnings.push(l));
    expect(warnings).toEqual([]);
  });

  test("loadEnvFile: a path is read where the operator is; `-` is stdin and has no mode to judge", async () => {
    const fs = new FakeFs();
    fs.seed("/home/op/install.env", "FOXDEN_DOMAIN=file.example.com\n", 0o600);
    const neverStdin = async () => {
      throw new Error("stdin must not be read for a path");
    };
    expect(await loadEnvFile(fs, "/home/op/install.env", neverStdin)).toEqual({ FOXDEN_DOMAIN: "file.example.com" });
    expect(await loadEnvFile(fs, "-", async () => "FOXDEN_DOMAIN=piped.example.com\n")).toEqual({ FOXDEN_DOMAIN: "piped.example.com" });
    await expect(loadEnvFile(fs, "/home/op/missing.env", neverStdin)).rejects.toThrow(/--env-file \/home\/op\/missing.env: no such file/);
  });

  test("envWithFile: the live environment wins over the file, as it does over docker's --env-file", () => {
    const env = { FOXDEN_PRODUCTS: "recall", OTHER: "kept" };
    expect(envWithFile(env, { FOXDEN_PRODUCTS: "fennec", FOXDEN_DOMAIN: "file.example.com" })).toEqual({
      FOXDEN_PRODUCTS: "recall",
      FOXDEN_DOMAIN: "file.example.com",
      OTHER: "kept",
    });
    expect(envWithFile(env, undefined)).toBe(env);
  });

  test("§4.6 with the new rung: flag → env → --env-file → foxden.yaml, and the source says which", async () => {
    const fs = new FakeFs();
    fs.seed("foxden.yaml", "domain: config.example.com\nadminEmail: config@example.com\nregistryUsername: config-user\n");
    const result = await resolve({
      args: ["--domain", "flag.example.com"],
      env: { FOXDEN_ADMIN_EMAIL: "env@example.com" },
      envFile: {
        FOXDEN_DOMAIN: "file.example.com",
        FOXDEN_ADMIN_EMAIL: "file@example.com",
        FOXDEN_REGISTRY_TOKEN: "ghp_from_file",
        FOXDEN_BASIC_AUTH_PASS: "pass-from-file",
      },
      envFilePath: "install.env",
      fs,
      configPath: "foxden.yaml",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.answers.domain).toBe("flag.example.com");
    expect(result.answers.adminEmail).toBe("env@example.com");
    expect(result.answers.registryToken).toBe("ghp_from_file");
    expect(result.answers.basicAuthPass).toBe("pass-from-file");
    expect(result.answers.registryUsername).toBe("config-user");
    expect(result.sources).toMatchObject({
      domain: "flag",
      adminEmail: "env",
      registryToken: "env-file",
      basicAuthPass: "env-file",
      registryUsername: "config",
    });
  });

  test("a value from the file that fails validation names the variable AND the file", async () => {
    const result = await resolve({
      envFile: { FOXDEN_DOMAIN: "https://example.com" },
      envFilePath: "install.env",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.exitCode).toBe(2);
    expect(result.message).toContain("FOXDEN_DOMAIN (--env-file install.env): give the bare domain");
  });

  test("the missing-answers report names the env file as a way to supply them", async () => {
    const result = await resolve();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("--env-file <path>");
    expect(result.message).toContain("--env-file -");
  });
});

describe("a person is asked only what needs a person", () => {
  const typed: Record<string, string> = {
    domain: "meet.acme.example.com",
    adminEmail: "ops@acme.example.com",
    registryUsername: "acme",
    registryToken: "tok",
    basicAuthPass: "correct-horse",
  };

  test("Enter at the gate password makes a strong one, said to be generated; a typed one stays a prompt answer", async () => {
    const run = (pass: string) =>
      resolveAnswers({
        steps: RECALL_STEPS, args: [], env: {}, caps: CAPS_INTERACTIVE, fs: new FakeFs(),
        askExtras: async () => false,
        prompt: async (step) => (step.id === "basicAuthPass" ? pass : (typed[step.id] ?? "")),
      });
    const made = await run("");
    expect(made.ok && made.sources.basicAuthPass).toBe("generated");
    expect(made.ok && made.answers.basicAuthPass).toMatch(/^[A-Za-z0-9_-]{24}$/);
    const other = await run("");
    expect(other.ok && made.ok && other.answers.basicAuthPass).not.toBe(made.ok && made.answers.basicAuthPass);
    const typedOne = await run("correct-horse");
    expect(typedOne.ok && typedOne.sources.basicAuthPass).toBe("prompt");
  });

  test("off a terminal nothing changes: a missing gate password is still a missing answer, never a made one", async () => {
    const result = await resolve({
      args: ["--domain", typed.domain!, "--admin-email", typed.adminEmail!, "--registry-username", "acme"],
      env: { FOXDEN_REGISTRY_TOKEN: "tok" },
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.missing?.map((m) => m.id)).toEqual(["basicAuthPass"]);
  });

});

describe("Admin's mail: not needed to start, required once the email link is how people sign in", () => {
  const admin = loadManifest("management");
  const sender = "Northstar <signin@northstar.example>";
  const key = "re_fixture_1234567890123456";
  const onlyEmail = (steps: InitStep[]) => steps.filter((s) => s.id.startsWith("resend"));
  const solve = (steps: InitStep[], extra: Partial<Parameters<typeof resolveAnswers>[0]> = {}) =>
    resolveAnswers({ steps: onlyEmail(steps), args: [], env: {}, fs: new FakeFs(), caps: CAPS_NON_INTERACTIVE, ...extra });

  const withMethod = (steps: InitStep[]) => steps.filter((s) => s.id.startsWith("resend") || s.id === "signInMethod");

  test("a fresh install goes on without mail: the setup link is the way in, and both answers are blank", async () => {
    const input = await emailForInstall([admin], new FakeFs());
    const result = await solve(input.steps);
    expect(result.ok).toBe(true);
    expect(result.ok && result.answers).toEqual({ resendFromEmail: "", resendApiKey: "" });
    expect(stepsForSelection([loadManifest("recall")]).some((s) => s.id.startsWith("resend"))).toBe(false);
  });

  test("a script that says --sign-in-method email is refused for missing mail before applying anything", async () => {
    const input = await emailForInstall([admin], new FakeFs());
    const result = await resolveAnswers({ steps: withMethod(input.steps), args: ["--sign-in-method", "email"], env: {}, fs: new FakeFs(), caps: CAPS_NON_INTERACTIVE });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.missing?.map((s) => s.id)).toEqual(["resendFromEmail", "resendApiKey"]);
  });

  test("the extras taken and the email link chosen: the wizard asks for a sender and a masked key, and neither can be blank", async () => {
    const input = await emailForInstall([admin], new FakeFs());
    const seen: InitStep[] = [];
    const result = await resolveAnswers({
      steps: withMethod(input.steps),
      args: [],
      env: {},
      fs: new FakeFs(),
      caps: CAPS_INTERACTIVE,
      askExtras: async () => true,
      prompt: async (s) => { seen.push(s); return s.id === "signInMethod" ? "email" : s.id === "resendApiKey" ? key : sender; },
    });
    expect(result.ok).toBe(true);
    expect(seen.map((s) => s.id)).toEqual(["signInMethod", "resendFromEmail", "resendApiKey"]);
    expect(seen[1]!.optional).toBe(false);
    expect(seen[1]!.validate("")).not.toBeNull();
    expect(seen[2]!.secret).toBe(true);
    expect(seen[2]!.summarize(key)).not.toContain(key);
  });

  test("files and suite facts answer mail without printing the key; malformed values refuse", async () => {
    const input = await emailForInstall([admin], new FakeFs());
    const fs = new FakeFs(); fs.seed("resend.key", key + "\n");
    const fromFile = await solve(input.steps, { fs, args: ["--resend-from-email", sender, "--resend-api-key-file", "resend.key"] });
    expect(fromFile.ok && fromFile.answers.resendApiKey).toBe(key);
    const suite = await solve(input.steps, { suiteRecord: { RESEND_API_KEY: key, EMAIL_FROM: sender } });
    expect(suite.ok && suite.sources.resendApiKey).toBe("suite");
    for (const env of [{ FOXDEN_RESEND_API_KEY: "wrong", FOXDEN_RESEND_FROM_EMAIL: sender }, { FOXDEN_RESEND_API_KEY: key, FOXDEN_RESEND_FROM_EMAIL: "bad" }]) {
      const result = await solve(input.steps, { env });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).not.toContain(key);
    }
  });

  test("reruns reuse installed mail ahead of suite defaults, while explicit inputs win", async () => {
    const fs = new FakeFs(); fs.seed(`${admin.installDir}/.env`, `RESEND_API_KEY=${key}\nRESEND_FROM_EMAIL=${sender}\n`);
    const input = await emailForInstall([admin], fs);
    const result = await solve(input.steps, { installedAnswers: input.installedAnswers, suiteRecord: { RESEND_API_KEY: "re_other_1234567890123456" } });
    expect(result.ok && result.answers.resendApiKey).toBe(key);
    expect(input.steps.find((s) => s.id === "resendApiKey")!.defaultValue).toBeUndefined();
    const explicit = await solve(input.steps, { installedAnswers: input.installedAnswers, env: { FOXDEN_RESEND_FROM_EMAIL: "new@northstar.example" } });
    expect(explicit.ok && explicit.answers.resendFromEmail).toBe("new@northstar.example");
  });

  test("an existing SSO-only install stays email-off even when the suite has mail", async () => {
    const fs = new FakeFs(); fs.seed(`${admin.installDir}/.env`, "GOOGLE_CLIENT_ID=existing\n");
    const input = await emailForInstall([admin], fs);
    const result = await solve(input.steps, { installedAnswers: input.installedAnswers, suiteRecord: { RESEND_API_KEY: key, EMAIL_FROM: sender } });
    expect(result.ok && result.answers.resendApiKey).toBe("");
    expect(result.ok && result.answers.resendFromEmail).toBe("");
  });
});

describe("adminWayInIssue: never leave an Admin nobody can sign in to", () => {
  const admin = [loadManifest("management")];
  // An Admin as it was before it had a setup link: the guard that is left is for exactly this.
  const { setupLink: _link, ...older } = loadManifest("management");
  const noLink = [older];
  test("the setup link is a way in: Admin with no Google, Microsoft or mail is not refused", () => {
    expect(loadManifest("management").setupLink).toEqual({ tokenKey: "ADMIN_SETUP_TOKEN", path: "/welcome?token=" });
    expect(adminWayInIssue(admin, { adminEmail: "ops@example.com" }, false)).toBeNull();
    expect(adminWayInIssue(admin, { googleClientId: "id" }, false)).toBeNull();
  });
  test("an Admin with no setup link is still refused with no Google, Microsoft or mail, naming the flags", () => {
    const issue = adminWayInIssue(noLink, { adminEmail: "ops@example.com" }, false);
    expect(issue).toContain("no way to sign in");
    expect(issue).toContain("--resend-from-email");
    expect(issue).toContain("--google-client-secret-file");
  });
  test("with no setup link, any one way in is enough, and a half-given pair is not", () => {
    expect(adminWayInIssue(noLink, { resendFromEmail: "a@example.com", resendApiKey: "re_x" }, false)).toBeNull();
    expect(adminWayInIssue(noLink, { googleClientId: "id", googleClientSecret: "s" }, false)).toBeNull();
    expect(adminWayInIssue(noLink, { entraClientId: "i", entraClientSecret: "s", entraTenantId: "t" }, false)).toBeNull();
    expect(adminWayInIssue(noLink, { googleClientId: "id" }, false)).not.toBeNull();
  });
  test("a way in the box already holds counts, and a selection without Admin is not asked", () => {
    expect(adminWayInIssue(noLink, {}, true)).toBeNull();
    expect(adminWayInIssue([loadManifest("recall")], {}, false)).toBeNull();
  });
});
