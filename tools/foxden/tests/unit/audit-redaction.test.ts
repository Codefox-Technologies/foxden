/**
 * Redaction findings (05 §5, §6; red-team F6) — three shipped leaks:
 * the redactor reached only `collectLogs`, so `network`/`checks`/`health`/
 * `services` went raw into a bundle the operator emails us; `--offline` was
 * recorded and ignored, still probing with live keys; and two rival suffix lists
 * both missed `BACKUP_RCLONE_REMOTE`, `*_KEY_ID`, `DATABASE_URL`. The last
 * describe is the counterweight — a bundle hiding the image digest is useless.
 */
import { describe, expect, test } from "bun:test";
import { classify } from "../../src/commands/config.ts";
import { makeRedactor, run as supportBundle } from "../../src/commands/support-bundle.ts";
import { loadManifest } from "../../src/manifest/load.ts";
import { looksSecretName, redactShapes } from "../../src/secret-names.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";

const INSTALL_DIR = "/opt/recall";

function installedFs(env: string): FakeFs {
  const fs = new FakeFs();
  fs.seed(`${INSTALL_DIR}/.env`, env, 0o600);
  fs.seed(`${INSTALL_DIR}/docker-compose.yml`, "services: {}\n");
  return fs;
}

/** Everything gatherFacts probes on a box; absent is the documented answer. */
function boxRunner(logs = ""): FakeRunner {
  return new FakeRunner([
    { match: (a) => a[0] === "docker" && a.includes("logs"), result: { code: 0, stdout: logs, stderr: "" } },
    { match: () => true, result: { code: 1, stdout: "", stderr: "" } },
  ]);
}

const noFetch = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

describe("the bundle redacts the whole document, not only the logs", () => {
  test("a proxy URL's basic-auth password does not reach the bundle (F6)", async () => {
    // network.proxies goes in verbatim and was never redacted, despite its own comment.
    const fs = installedFs("TAG=abc123\n");
    await supportBundle(["--install-dir", INSTALL_DIR, "--lines", "0", "--out", "/tmp/b.json"], {
      fs,
      runner: boxRunner(),
      fetchImpl: noFetch,
      env: { HTTPS_PROXY: "https://mo:s3cr3t-proxy-pw@proxy.corp:3128" },
    });
    const text = await fs.readFile("/tmp/b.json");
    expect(text).not.toContain("s3cr3t-proxy-pw");
    // The host stays: "why can't the box reach GHCR" still has an answer.
    expect(text).toContain("proxy.corp:3128");
    expect(JSON.parse(text).network.proxies[0].value).toBe(
      "https://mo:«redacted:url-password»@proxy.corp:3128",
    );
  });

  test("an .env value echoed by /health is substituted out of the health block (F6)", async () => {
    const secret = "health-echoed-secret-value";
    const fs = installedFs(`TAG=abc123\nAPP_SECRET=${secret}\n`);
    const fetchImpl = (async (url: string | URL) => ({
      ok: true,
      status: 200,
      json: async () =>
        String(url).includes("ghcr") ? {} : { ok: true, version: `v1 (${secret})`, db: "up" },
    })) as unknown as typeof fetch;
    await supportBundle(["--install-dir", INSTALL_DIR, "--lines", "0", "--out", "/tmp/b.json"], {
      fs,
      runner: boxRunner(),
      fetchImpl,
      env: {},
    });
    const text = await fs.readFile("/tmp/b.json");
    expect(text).not.toContain(secret);
    expect(text).toContain("«redacted:APP_SECRET»");
    // Still valid JSON after the substitution — the bundle is machine-read.
    expect(JSON.parse(text).health.version).toBe("v1 («redacted:APP_SECRET»)");
  });

  test("a secret containing a quote is caught in its JSON-ESCAPED form", async () => {
    // Trap: JSON.stringify escapes the value, so a literal pass misses it.
    const secret = 'pa"ss\\word\nline';
    const fs = installedFs(`TAG=abc123\nAPP_SECRET=x\n`);
    await supportBundle(["--install-dir", INSTALL_DIR, "--out", "/tmp/b.json"], {
      fs,
      // Not seedEnv: the value arrives via the log stream, as a container echoes it.
      runner: new FakeRunner([
        {
          match: (a) => a[0] === "docker" && a.includes("logs"),
          result: { code: 0, stdout: `app-1  | using ${JSON.stringify(secret)}\n`, stderr: "" },
        },
        { match: () => true, result: { code: 1, stdout: "", stderr: "" } },
      ]),
      fetchImpl: noFetch,
      env: {},
    });
    const raw = await fs.readFile("/tmp/b.json");
    // The escaped form of the value must not survive either.
    expect(raw).not.toContain('pa\\"ss');
    expect(JSON.parse(raw)).toBeTruthy();
  });

  test("makeRedactor covers the JSON-escaped and percent-encoded forms of a value", () => {
    const secret = 'a"b\\c d';
    const redact = makeRedactor({ APP_SECRET: secret }, ["APP_SECRET"]);
    const serialised = JSON.stringify({ note: `saw ${secret}` });
    expect(redact(serialised)).not.toContain('a\\"b');
    expect(redact(`?token=${encodeURIComponent(secret)}`)).toBe("?token=«redacted:APP_SECRET»");
  });
});

describe("--offline actually suppresses the outbound probes (05 §5)", () => {
  /** A bundle written with `flags` and `env`: the URLs it fetched, and the bundle. */
  async function bundle(envFile: string, flags: string[], env: Record<string, string>) {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      calls.push(String(url));
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }) as unknown as typeof fetch;
    const fs = installedFs(envFile);
    await supportBundle(["--install-dir", INSTALL_DIR, "--lines", "0", "--out", "/tmp/b.json", ...flags], {
      fs,
      runner: boxRunner(),
      fetchImpl,
      env,
    });
    return { calls, doc: JSON.parse(await fs.readFile("/tmp/b.json")) };
  }

  test("no fetch is issued at all when --offline is passed", async () => {
    const { calls, doc } = await bundle("TAG=abc123\nRESEND_API_KEY=re_live_key_do_not_send_me\n", ["--offline"], {});
    expect(calls).toEqual([]);
    expect(doc.network.offline).toBe(true);
  });

  test("FOXDEN_OFFLINE=1 suppresses them the same way as the flag", async () => {
    expect((await bundle("TAG=abc123\n", [], { FOXDEN_OFFLINE: "1" })).calls).toEqual([]);
  });

  test("without --offline the probes still run — the flag is the only gate", async () => {
    expect((await bundle("TAG=abc123\n", [], {})).calls.length).toBeGreaterThan(0);
  });
});

describe("one secret-name list, widened (05 §6)", () => {
  test.each([
    ["BACKUP_RCLONE_REMOTE", "an inline rclone connection string carries an access key"],
    ["CLOUDTALK_API_KEY_ID", "a *_KEY_ID matched neither old regexp"],
    ["DATABASE_URL", "postgres://user:pw@host/db was printed in full by config list"],
    ["SMTP_PASS", "a bare *_PASS matched neither old regexp"],
    ["GITHUB_PAT", "a personal access token"],
    ["SESSION_SALT", ""],
    ["GOOGLE_SA_KEY_BASE64", "KEY is not the last word, so the suffix rule missed it"],
    ["SENTRY_DSN", ""],
    ["ADMIN_PASSWORD_HASH", ""],
  ])("%s reads as a secret name", (key) => {
    expect(looksSecretName(key)).toBe(true);
  });

  test.each([
    ["STACK_NAME"],
    ["NODE_ENV"],
    ["PUBLIC_BASE_URL"],
    ["CALL_STT_API_URL"],
    ["TAG"],
    ["SEED_OWNER_NAME"],
    ["ALLOWED_EMAIL_DOMAINS"],
    ["MONKEY_PATCH"],
    ["BYPASS_CACHE"],
  ])("%s does not — masking it would cost a diagnostic and buy nothing", (key) => {
    expect(looksSecretName(key)).toBe(false);
  });

  test("config classify() masks a hand-added DATABASE_URL, which it used to print", async () => {
    const manifest = await loadManifest("recall");
    expect(classify(manifest, "DATABASE_URL").secret).toBe(true);
    expect(classify(manifest, "STACK_NAME").secret).toBe(false);
  });

  test("the bundle substitutes an unmanaged rclone remote out of the logs", () => {
    const remote = ":s3,access_key_id=AKIAEXAMPLE0000000AB,secret_access_key=abc123xyz:bucket/path";
    const redact = makeRedactor({ BACKUP_RCLONE_REMOTE: remote });
    expect(redact(`rclone copyto ${remote}`)).toBe("rclone copyto «redacted:BACKUP_RCLONE_REMOTE»");
  });
});

describe("shapes: the net for a token this box's .env never held", () => {
  test.each([
    ["github_pat_11ABCDEFG0aBcDeFgHiJkLmNoPqRsTuVwXyZ012345", "github-token"],
    ["glpat-ABCDEFghijkl01234567", "gitlab-token"],
    ["xoxb-1234567890-abcdefghijkl", "slack-token"],
    ["AKIAIOSFODNN7EXAMPLE", "aws-access-key-id"],
    ["re_123abcDEF456ghiJKL", "resend-key"],
    ["ghp_abcdefghijklmnopqrstuvwxyz0123", "github-token"],
  ])("%s is redacted as %s", (token, label) => {
    const out = redactShapes(`saw ${token} in the log`);
    expect(out).not.toContain(token);
    expect(out).toContain(`«redacted:${label}»`);
  });

  test("an inbound bearer token is redacted even though no .env value matches it", () => {
    // Invisible to the value pass: a live session token from outside the box.
    const out = redactShapes("GET /api 401 authorization: Bearer 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c");
    expect(out).not.toContain("9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c");
    expect(out).toContain("«redacted:bearer»");
    // The header name survives, so the log line still says what failed.
    expect(out).toContain("authorization:");
  });
});

// Counterweight: a greedy pattern eats image digests and commit shas — exactly
// what a version problem looks like.
describe("redaction does NOT eat the identifiers a support ticket needs", () => {
  test.each([
    "sha256:8f14e45fceea167a5a36dedd4bea2543b3f8f8f8a1b2c3d4e5f60718293a4b5c",
    "ghcr.io/codefox/recall@sha256:8f14e45fceea167a5a36dedd4bea2543b3f8f8f8a1b2c3d4e5f60718293a4b5c",
    "8f14e45fceea167a5a36dedd4bea2543b3f8f8f8",
    "v0.1.0-rc.11",
    "Docker version 27.0.0, build abc123def",
    "https://recall.example.com/api/health",
  ])("%s survives redaction untouched", (text) => {
    expect(redactShapes(text)).toBe(text);
    expect(makeRedactor({ TAG: "abc123", STACK_NAME: "codefox-recall" })(text)).toBe(text);
  });

  test("the whole bundle still names the image digest it was written to explain", async () => {
    const digest = "sha256:8f14e45fceea167a5a36dedd4bea2543b3f8f8f8a1b2c3d4e5f60718293a4b5c";
    const fs = installedFs("TAG=abc123\nAPP_SECRET=abcdefghijklmnopqrstuvwxyz012345\n");
    await supportBundle(["--install-dir", INSTALL_DIR, "--out", "/tmp/b.json"], {
      fs,
      runner: new FakeRunner([
        {
          match: (a) => a[0] === "docker" && a.includes("logs"),
          result: { code: 0, stdout: `app-1  | pulled ${digest}\n`, stderr: "" },
        },
        { match: () => true, result: { code: 1, stdout: "", stderr: "" } },
      ]),
      fetchImpl: noFetch,
      env: {},
    });
    const text = await fs.readFile("/tmp/b.json");
    expect(text).toContain(digest);
    expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
  });
});

// A `*_FILE` key names a PATH, not the secret: masking it demanded `--reveal`
// for a path the CLI already prints, and blanked that generic path throughout a
// bundle, destroying the backup diagnostics audit 16 §HIGH-7 wants more of.
describe("audit 05 §6 — a path to a secret is not itself a secret", () => {
  test("BACKUP_PASSPHRASE_FILE is not masked by name", () => {
    expect(looksSecretName("BACKUP_PASSPHRASE_FILE")).toBe(false);
    expect(looksSecretName("SMTP_PASSWORD_FILE")).toBe(false);
    expect(looksSecretName("REGISTRY_TOKEN_PATH")).toBe(false);
  });

  test("but the credential-bearing keys it was added for still are", () => {
    expect(looksSecretName("BACKUP_PASSPHRASE")).toBe(true);
    expect(looksSecretName("BACKUP_RCLONE_REMOTE")).toBe(true);
    expect(looksSecretName("CLOUDTALK_API_KEY_ID")).toBe(true);
    expect(looksSecretName("DATABASE_URL")).toBe(true);
  });

  test("the passphrase file's PATH survives redaction so backups stay diagnosable", () => {
    const redact = makeRedactor({ BACKUP_PASSPHRASE_FILE: "/etc/foxden/recall.pass" });
    const log = "backup.sh: reading passphrase from /etc/foxden/recall.pass";
    expect(redact(log)).toContain("/etc/foxden/recall.pass");
  });
});
