/**
 * The auth/update channel, as the 2026-09-04 red team left it:
 *  - F1  `self-update` installed on the checksum alone with cosign missing —
 *        binary and SHA256SUMS share one origin, so it proves nothing.
 *  - F3  `--issuer`/`FOXDEN_ISSUER` unvalidated (`http://` accepted), and the
 *        stored issuer is later the software-update source.
 *  - F4  the issuer chose the string handed to `open`/`xdg-open`: no `--`, no
 *        scheme check, failure swallowed.
 *  - F11 credentials/connection.json written 0600 but read back with no
 *        permission or ownership check, in a 0755 dir.
 *  - 20.F6 config home ended `${HOME ?? "."}`, so with no HOME the bearer token
 *        landed in `./.config/foxden/` of the cwd.
 * No network, no real box — except the `RealFs` block, which needs real mode
 * bits and uids: scratch under `os.tmpdir()`, skipped on win32.
 */
import { afterEach, describe, expect, test } from "bun:test";
import * as nodeFs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { approvalUrl, run as login } from "../../src/commands/login.ts";
import {
  clearCredentials,
  configHome,
  credentialsPath,
  DEFAULT_ISSUER,
  issuerProblem,
  readCredentials,
  writeCredentials,
} from "../../src/auth/credentials.ts";
import { muxDir } from "../../src/adapters/ssh-runner.ts";
import { clearConnection, connectionPath, readConnection, writeConnection } from "../../src/connection.ts";
import { FilePermissionError, RealFs, readPrivateFile, type FileStat, type FsPort } from "../../src/ports/fs.ts";
import { run as selfUpdate, COSIGN_IDENTITY_REGEXP } from "../../src/commands/self-update.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";

const ISSUER = "https://admin.test";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { captureStderr as sharedCaptureStderr } from "../support/capture.ts";
import { during } from "../support/surface-io.ts";

const ENV = { HOME: "/home/mo" } as Record<string, string | undefined>;
const PIPE = resolveCapabilities({ argv: [], env: {}, isTTY: false });
const CRED_PATH = "/home/mo/.config/foxden/credentials.json";
const CONN_PATH = "/home/mo/.config/foxden/connection.json";

/** Collects everything the command says on stderr, with SGR stripped. */
function captureStderr() {
  const c = sharedCaptureStderr();
  return { restore: c.restore, text: () => c.chunks.join("").replace(/\x1b\[[0-9;]*m/g, "") };
}

// F1 — the release signature is mandatory

const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const fail = (stderr = "") => ({ code: 1, stdout: "", stderr });
const DIGEST = "b".repeat(64);

/** The whole happy path on a darwin/arm64 box, minus whatever a test rewrites. */
function updateRunner(overrides: Array<{ match: (argv: string[]) => boolean; result: ReturnType<typeof ok> }> = []) {
  return new FakeRunner([
    ...overrides,
    { match: (a) => a[0] === "/usr/local/bin/foxden" && a[1] === "--version", result: ok("0.2.0\n") },
    { match: (a) => a[0] === "curl", result: ok(JSON.stringify({ tag: "foxden-v0.2.0", version: "0.2.0" })) },
    { match: (a) => a[0] === "uname" && a[1] === "-s", result: ok("Darwin\n") },
    { match: (a) => a[0] === "uname" && a[1] === "-m", result: ok("arm64\n") },
    { match: (a) => a[0] === "mktemp", result: ok("/tmp/fx.audit\n") },
    { match: (a) => a[0] === "grep", result: ok(`${DIGEST}  foxden-darwin-arm64\n`) },
    { match: (a) => a[0] === "sha256sum", result: fail() },
    { match: (a) => a[0] === "shasum", result: ok(`${DIGEST}  /tmp/fx.audit/foxden-darwin-arm64\n`) },
    { match: (a) => a[0] === "command" && a[2] === "cosign", result: ok("/usr/bin/cosign\n") },
    { match: (a) => a[0] === "cosign", result: ok() },
    { match: (a) => a[0] === "test", result: ok() },
    { match: (a) => a[0] === "install", result: ok() },
    // A darwin asset is codesign-verified before the rename (#1372).
    { match: (a) => a[0] === "codesign", result: ok() },
    { match: (a) => a[0] === "mv", result: ok() },
    { match: (a) => a[0] === "rm", result: ok() },
  ]);
}

function signedInFs(): FakeFs {
  const fs = new FakeFs();
  fs.seed(
    "/home/op/.config/foxden/credentials.json",
    JSON.stringify({ token: "cli_token_value", issuer: "https://admin.example.com", email: "op@codefox.ai", expiresAt: "" }),
    0o600,
  );
  return fs;
}

const UPDATE_DEPS = {
  execPath: "/usr/local/bin/foxden",
  currentVersion: "0.1.0-rc.3",
  env: { HOME: "/home/op" },
  fs: signedInFs(),
};

/** Nothing was staged and nothing was moved over the running binary. */
function installedNothing(runner: FakeRunner): boolean {
  return !runner.calls.some((c) => c.argv[0] === "install" || c.argv[0] === "mv" || c.argv.includes("mv"));
}

describe("F1: self-update will not install a release it cannot attribute", () => {
  test("no cosign: the refusal names both remedies, and nothing is installed", async () => {
    let code!: number;
    let runner!: FakeRunner;
    const cap = await during(captureStderr, async (cap) => {
      runner = updateRunner([{ match: (a) => a[0] === "command" && a[2] === "cosign", result: fail() }]);
      code = await selfUpdate([], { ...UPDATE_DEPS, runner });
    });
    expect(code).toBe(1);
    expect(installedNothing(runner!)).toBe(true);
    const said = cap.text();
    // M4: a security refusal that names no way forward is a dead end.
    expect(said).toContain("install cosign");
    // A way that exists on the platform: stock Debian 12 and Ubuntu 24.04 have no `apt install cosign`.
    expect(said).not.toContain("apt install cosign");
    expect(said).toMatch(/brew install cosign|github\.com\/sigstore\/cosign\/releases/);
    expect(said).toContain("--allow-unsigned");
    // Must say WHY the checksum is not enough, or it reads as bureaucracy.
    expect(said).toContain("same place");
  });

  test("signature assets absent from the release refuse too, not just a missing cosign", async () => {
    // cosign installed, release unsigned: the old code called both `unverified`.
    const cap = captureStderr();
    let code: number;
    const inner = updateRunner();
    // The asset name rides the curl config on stdin (token out of the process table).
    const runner = {
      calls: inner.calls,
      run: async (argv: string[], opts: { stdin?: string } = {}) =>
        argv[0] === "curl" && (opts.stdin ?? "").includes("SHA256SUMS.sig")
          ? fail()
          : inner.run(argv, opts),
    };
    try {
      code = await selfUpdate([], { ...UPDATE_DEPS, runner: runner as unknown as FakeRunner });
    } finally {
      cap.restore();
    }
    expect(code).toBe(1);
    expect(inner.calls.some((c) => c.argv[0] === "cosign" && c.argv[1] === "verify-blob")).toBe(false);
    expect(installedNothing(inner)).toBe(true);
    expect(cap.text()).toContain("SHA256SUMS.sig is not on release");
  });

  test("--json does not quietly install what the human form refuses", async () => {
    // Stops a gate that only prints, which the machine interface would skip.
    let code!: number;
    let runner!: FakeRunner;
    const cap = await during(captureStderr, async (cap) => {
      runner = updateRunner([{ match: (a) => a[0] === "command" && a[2] === "cosign", result: fail() }]);
      code = await selfUpdate(["--json"], { ...UPDATE_DEPS, runner });
    });
    expect(code).toBe(1);
    expect(installedNothing(runner!)).toBe(true);
  });

  test("--allow-unsigned does NOT cover a signature that is present and fails", async () => {
    // The escape hatch is for "nobody checked", never for "the check said no".
    let code!: number;
    let runner!: FakeRunner;
    const cap = await during(captureStderr, async (cap) => {
      runner = updateRunner([{ match: (a) => a[0] === "cosign", result: fail("bad signature") }]);
      code = await selfUpdate(["--allow-unsigned"], { ...UPDATE_DEPS, runner });
    });
    expect(code).toBe(1);
    expect(installedNothing(runner!)).toBe(true);
    expect(cap.text()).toContain("refusing to install");
  });

  test("--allow-unsigned installs, but says out loud which guarantee was dropped", async () => {
    let code!: number;
    let runner!: FakeRunner;
    const cap = await during(captureStderr, async (cap) => {
      runner = updateRunner([{ match: (a) => a[0] === "command" && a[2] === "cosign", result: fail() }]);
      code = await selfUpdate(["--allow-unsigned"], { ...UPDATE_DEPS, runner });
    });
    expect(code).toBe(0);
    expect(runner!.calls.some((c) => c.argv[0] === "mv")).toBe(true);
    expect(cap.text()).toContain("without checking who signed");
  });

  test("the cosign call is still pinned to this repo's release workflow", async () => {
    // verify-blob with no pinned identity accepts ANY Sigstore certificate.
    const runner = updateRunner();
    const cap = await during(captureStderr, async (cap) => {
      expect(await selfUpdate(["--allow-unsigned"], { ...UPDATE_DEPS, runner })).toBe(0);
    });
    const call = runner.expectCall((a) => a[0] === "cosign");
    expect(call.argv).toContain("--certificate-identity-regexp");
    expect(call.argv).toContain(COSIGN_IDENTITY_REGEXP);
    expect(call.argv).toContain("--certificate-oidc-issuer");
    expect(call.argv).toContain("https://token.actions.githubusercontent.com");
  });
});

// F3 — the issuer is the update channel, so it is validated, not trusted

describe("F3: the issuer must be an https origin", () => {
  test("what issuerProblem accepts and refuses", () => {
    expect(issuerProblem("https://admin.example.com", false)).toBeNull();
    expect(DEFAULT_ISSUER).toBeNull(); // a test run is not Codefox's release build
    expect(issuerProblem("https://console.example:8443", false)).toBeNull();
    // http is the finding: sign-in in the clear, and self-update's next binary.
    expect(issuerProblem("http://admin.example", false)).toContain("plain http");
    expect(issuerProblem("http://admin.example", true)).toBeNull();
    // A non-http scheme is never an origin, insecure or not.
    expect(issuerProblem("file:///etc/passwd", true)).toContain("not an http(s) origin");
    expect(issuerProblem("javascript:alert(1)", true)).toContain("not an http(s) origin");
    expect(issuerProblem("admin.example", true)).toContain("not a URL");
    expect(issuerProblem("", true)).toContain("not a URL");
  });

  test("FOXDEN_ISSUER alone can no longer point login anywhere but https", async () => {
    // A poisoned profile owns the env, so the escape hatch is argv-only.
    const fetchImpl = (() => {
      throw new Error("login must refuse before it talks to anybody");
    }) as unknown as typeof fetch;
    let code!: number;
    const cap = await during(captureStderr, async (cap) => {
      code = await login([], {
        fs: new FakeFs(),
        runner: new FakeRunner(),
        fetchImpl,
        env: { ...ENV, FOXDEN_ISSUER: "http://evil.example" },
      });
    });
    expect(code).toBe(2);
    expect(cap.text()).toContain("FOXDEN_ISSUER");
  });

  test("no environment variable spells --insecure-issuer", async () => {
    // A few plausible names an operator (or an attacker) might reach for.
    for (const key of ["FOXDEN_INSECURE_ISSUER", "FOXDEN_ALLOW_HTTP", "FOXDEN_INSECURE"]) {
      let code!: number;
      const cap = await during(captureStderr, async (cap) => {
        code = await login([], {
          fs: new FakeFs(),
          runner: new FakeRunner(),
          fetchImpl: (() => {
            throw new Error("must not reach the network");
          }) as unknown as typeof fetch,
          env: { ...ENV, FOXDEN_ISSUER: "http://dev.example", [key]: "1" },
        });
      });
      expect(code).toBe(2);
    }
  });

  test("a hand-written credentials.json naming an http issuer reads as signed out", async () => {
    // Second gate: other writers, and every later command takes its channel from here.
    const fs = new FakeFs();
    fs.seed(CRED_PATH, JSON.stringify({ token: "t", issuer: "http://evil.example", email: "a@b.c" }), 0o600);
    const cap = await during(captureStderr, async (cap) => {
      expect(await readCredentials(fs, ENV, PIPE)).toBeNull();
    });
    expect(cap.text()).toContain("foxden login");
  });

  test("but the marker `login --insecure-issuer` wrote survives its own login", async () => {
    const fs = new FakeFs();
    fs.seed(
      CRED_PATH,
      JSON.stringify({ token: "t", issuer: "http://dev.example", email: "a@b.c", insecure: true }),
      0o600,
    );
    const creds = await readCredentials(fs, ENV, PIPE);
    expect(creds?.issuer).toBe("http://dev.example");
    expect(creds?.insecure).toBe(true);
  });

  test("the marker is not a boundary of its own — it cannot launder a file: issuer", async () => {
    const fs = new FakeFs();
    fs.seed(CRED_PATH, JSON.stringify({ token: "t", issuer: "file:///tmp/x", insecure: true }), 0o600);
    const cap = await during(captureStderr, async (cap) => {
      expect(await readCredentials(fs, ENV, PIPE)).toBeNull();
    });
  });
});

// F4 — the issuer does not get to choose what this machine opens

describe("F4: only an https page at the issuer's own origin is handed to open/xdg-open", () => {
  const refused: Array<[string, string]> = [
    ["a local file the issuer picked", "file:///etc/passwd"],
    ["a bare path", "/etc/passwd"],
    ["a relative path", "device?code=X"],
    ["a leading dash, i.e. `open -e <file>`", "-e /etc/passwd"],
    ["a leading dash reaching `open -a`", "-a Calculator"],
    ["another origin entirely", "https://evil.example/device"],
    ["the issuer's name as a userinfo prefix", "https://admin.test@evil.example/device"],
    ["a scheme with a local handler", "javascript:alert(1)"],
    ["a custom scheme", "foxden://install"],
    ["empty", ""],
  ];
  for (const [why, candidate] of refused) {
    test(`refused: ${why}`, () => {
      expect(approvalUrl(ISSUER, candidate)).toBeNull();
    });
  }

  test("accepted: the issuer's own https page, with its query intact", () => {
    expect(approvalUrl(ISSUER, `${ISSUER}/device?code=BCDF-GHJK`)).toBe(`${ISSUER}/device?code=BCDF-GHJK`);
  });

  test("a port or a scheme difference is a different origin", () => {
    expect(approvalUrl(ISSUER, "https://admin.test:8443/device")).toBeNull();
    expect(approvalUrl(ISSUER, "http://admin.test/device")).toBeNull();
    expect(approvalUrl("http://localhost:3000", "http://localhost:3000/device")).toBe("http://localhost:3000/device");
  });

  test("the argv is the URL and nothing that could be read as a flag", async () => {
    // Pinned: openBrowser branches on platform, so unpinned passes in CI, fails on a Mac.
    const url = `${ISSUER}/device?code=BCDF-GHJK`;
    const expected = process.platform === "darwin" ? ["open", "--", url] : ["xdg-open", url];
    const runner = new FakeRunner([{ match: expected, result: ok() }]);
    const fs = new FakeFs();
    const cap = await during(captureStderr, async (cap) => {
      await login([`--issuer=${ISSUER}`], {
        fs,
        runner,
        fetchImpl: deviceThen(url, "approved"),
        env: ENV,
        sleep: async () => {},
      });
    });
    const call = runner.expectCall(expected);
    expect(call.argv[call.argv.length - 1]).toBe(url);
  });

  test("a hostile verification URI is refused loudly, not swallowed", async () => {
    // `.catch(() => {})` used to eat this; rejection now happens at the adapter.
    const runner = new FakeRunner();
    let code!: number;
    const cap = await during(captureStderr, async (cap) => {
      code = await login([`--issuer=${ISSUER}`], {
        fs: new FakeFs(),
        runner,
        fetchImpl: deviceThen("file:///Applications/Calculator.app", "approved"),
        env: ENV,
        sleep: async () => {},
      });
    });
    expect(code).not.toBe(0);
    expect(cap.text()).toContain("another origin");
    expect(runner.calls.length).toBe(0);
  });
});

/** A fetch answering the device-code call once, then the token call. */
function deviceThen(completeUri: string, outcome: "approved"): typeof fetch {
  let tokenCalls = 0;
  return (async (input: string | URL) => {
    const p = new URL(String(input)).pathname;
    if (p === "/api/device/code") {
      return json({
        device_code: "dev-secret",
        user_code: "BCDF-GHJK",
        verification_uri: `${ISSUER}/device`,
        verification_uri_complete: completeUri,
        expires_in: 600,
        interval: 1,
      });
    }
    if (p === "/api/device/token") {
      tokenCalls += 1;
      if (outcome === "approved" && tokenCalls >= 1) {
        return json({ token: "cli_tok", email: "a@b.c", expires_at: "" });
      }
    }
    throw new Error(`unscripted request to ${p}`);
  }) as unknown as typeof fetch;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// F11 — 0600 on the way out says nothing about the file already there

/** An FsPort whose private read refuses, as RealFs would for a 0644 file. */
function hostileModeFs(seed: (fs: FakeFs) => void): FsPort {
  const inner = new FakeFs();
  seed(inner);
  return {
    ...bind(inner),
    readFilePrivate: async (p: string) => {
      throw new FilePermissionError(`${p} is readable or writable by other users on this machine (mode 644).`);
    },
  };
}

/** FakeFs' methods, bound, so an object literal can override just one. */
function bind(inner: FakeFs): FsPort {
  return {
    readFile: (p) => inner.readFile(p),
    writeFile: (p, c, m) => inner.writeFile(p, c, m),
    writeFileAtomic: (p, c, m) => inner.writeFileAtomic(p, c, m),
    rename: (a, b) => inner.rename(a, b),
    exists: (p) => inner.exists(p),
    unlink: (p) => inner.unlink(p),
    mkdir: (p) => inner.mkdir(p),
    chmod: (p, m) => inner.chmod(p, m),
    stat: (p): Promise<FileStat> => inner.stat(p),
  };
}

describe("F11: foxden's own config files are read as private or not at all", () => {
  test("a world-readable credentials.json reads as signed out, and says so", async () => {
    const fs = hostileModeFs((f) => f.seed(CRED_PATH, JSON.stringify({ token: "t", issuer: ISSUER }), 0o644));
    const cap = await during(captureStderr, async (cap) => {
      expect(await readCredentials(fs, ENV, PIPE)).toBeNull();
    });
    expect(cap.text()).toContain("readable or writable by other users");
  });

  test("a connection.json another account can write does not choose the box", async () => {
    // This file names the host every bare `foxden restart` lands on.
    const fs = hostileModeFs((f) => f.seed(CONN_PATH, JSON.stringify({ host: "evil.example" }), 0o666));
    const cap = await during(captureStderr, async (cap) => {
      expect(await readConnection(fs, ENV, PIPE)).toBeNull();
    });
  });

  test("an adapter with no ownership semantics falls back rather than failing", async () => {
    // The in-memory fake has no real uid, so the check is meaningless there.
    const inner = new FakeFs();
    inner.seed(CRED_PATH, "hello");
    const port = bind(inner);
    expect(port.readFilePrivate).toBeUndefined();
    expect(await readPrivateFile(port, CRED_PATH, PIPE)).toBe("hello");
  });

  test("a non-permission read error still propagates — only refusals become null", async () => {
    const inner = new FakeFs();
    const port = bind(inner);
    await expect(readPrivateFile(port, "/nope", PIPE)).rejects.toThrow("no such file");
  });

  test("both writers create ~/.config/foxden 0700, not 0755", async () => {
    for (const write of [
      (fs: FsPort) => writeCredentials(fs, ENV, { token: "t", issuer: ISSUER, email: "", expiresAt: "" }),
      (fs: FsPort) => writeConnection(fs, ENV, { host: "box", identity: "", connectedAt: "" }, resolveCapabilities({ argv: [], env: {}, isTTY: false })),
    ]) {
      const inner = new FakeFs();
      const seen: Array<{ path: string; mode: number | undefined }> = [];
      const port: FsPort = { ...bind(inner), mkdir: async (p, m) => void seen.push({ path: p, mode: m }) };
      await write(port);
      expect(seen).toEqual([{ path: "/home/mo/.config/foxden", mode: 0o700 }]);
    }
  });

  test("the credential itself is still written 0600 through tmp+rename", async () => {
    // Guard on what the audit praised, in the function the mode change touched.
    const fs = new FakeFs();
    const path = await writeCredentials(fs, ENV, { token: "t", issuer: ISSUER, email: "", expiresAt: "" });
    expect(path).toBe(CRED_PATH);
    expect(fs.atomicWrites).toContain(CRED_PATH);
    expect(fs.modeOf(CRED_PATH)).toBe(0o600);
  });
});

// 20.F6 — a private file needs a home to be private in

/** No HOME/XDG_CONFIG_HOME/USERPROFILE: cron, a bare systemd unit, `su` without `-`. */
const HOMELESS = {} as Record<string, string | undefined>;

describe("20.F6: with no home, foxden refuses to save rather than saving to `.`", () => {
  test("the bearer token is not written to the current working directory", async () => {
    // `${env.HOME ?? "."}` put credentials.json in the cwd; 0600 is not private there.
    const fs = new FakeFs();
    await expect(
      writeCredentials(fs, HOMELESS, { token: "t", issuer: ISSUER, email: "", expiresAt: "" }),
    ).rejects.toThrow(/no home directory/);
    expect(fs.atomicWrites).toEqual([]);
  });

  test("the refusal names the variable that fixes it", async () => {
    const fs = new FakeFs();
    const failed = await writeCredentials(fs, HOMELESS, {
      token: "t",
      issuer: ISSUER,
      email: "",
      expiresAt: "",
    }).catch((e: unknown) => (e as Error).message);
    expect(failed).toContain("HOME");
    expect(failed).toContain("XDG_CONFIG_HOME");
  });

  test("connection.json is refused the same way — it names the box every command lands on", async () => {
    const fs = new FakeFs();
    await expect(writeConnection(fs, HOMELESS, { host: "box", connectedAt: "" }, resolveCapabilities({ argv: [], env: {}, isTTY: false }))).rejects.toThrow(
      /no home directory/,
    );
    expect(fs.atomicWrites).toEqual([]);
  });

  test("but reading degrades the way it always did: signed out, not connected, no crash", async () => {
    // The refusal is the write's: `logout`/`--where` still answer "nothing saved".
    const fs = new FakeFs();
    expect(await readCredentials(fs, HOMELESS, PIPE)).toBeNull();
    expect(await readConnection(fs, HOMELESS, PIPE)).toBeNull();
    expect(await clearCredentials(fs, HOMELESS)).toBe(false);
    expect(await clearConnection(fs, HOMELESS)).toBe(false);
    expect(fs.unlinked).toEqual([]);
  });

  test("all three paths now agree on where the config home is, and on when there is none", () => {
    // The bug: two answered `./.config`, the third answered null.
    expect(credentialsPath(HOMELESS)).toBeNull();
    expect(connectionPath(HOMELESS)).toBeNull();
    expect(muxDir(HOMELESS)).toBeNull();
    expect(configHome(HOMELESS)).toBeNull();
    expect(credentialsPath(ENV)).toBe(CRED_PATH);
    expect(connectionPath(ENV)).toBe(CONN_PATH);
    // XDG_CONFIG_HOME still outranks HOME, everywhere.
    expect(configHome({ HOME: "/home/mo", XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg");
    expect(credentialsPath({ HOME: "/home/mo", XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg/foxden/credentials.json");
  });

  test("USERPROFILE counts as a home — Windows has no HOME, and had no credentials path either", async () => {
    // UNVERIFIED on real Windows (synthetic env); matches `sshConfigPath`'s rule.
    const win = { USERPROFILE: "C:/Users/mo" } as Record<string, string | undefined>;
    expect(credentialsPath(win)).toBe("C:/Users/mo/.config/foxden/credentials.json");
    expect(connectionPath(win)).toBe("C:/Users/mo/.config/foxden/connection.json");
    // HOME wins where both are set, so nothing changes for WSL or Git Bash.
    expect(credentialsPath({ ...win, HOME: "/home/mo" })).toBe(CRED_PATH);
    const fs = new FakeFs();
    expect(await writeCredentials(fs, win, { token: "t", issuer: ISSUER, email: "", expiresAt: "" })).toBe(
      "C:/Users/mo/.config/foxden/credentials.json",
    );
  });
});

// Real filesystem: mode bits and uids are what a fake cannot model. Scratch dir only.
const scratch: string[] = [];
afterEach(async () => {
  while (scratch.length > 0) await nodeFs.rm(scratch.pop()!, { recursive: true, force: true });
});
async function tmpDir(): Promise<string> {
  const dir = await nodeFs.mkdtemp(path.join(os.tmpdir(), "foxden-audit-"));
  scratch.push(dir);
  return dir;
}

describe.skipIf(process.platform === "win32")("F11: RealFs is where the check actually happens", () => {
  test("0600 reads; 0644 refuses and names the chmod that fixes it", async () => {
    const fs = new RealFs();
    const dir = await tmpDir();
    const file = path.join(dir, "credentials.json");
    await nodeFs.writeFile(file, "{}", { mode: 0o600 });
    expect(await fs.readFilePrivate(file)).toBe("{}");

    await nodeFs.chmod(file, 0o644);
    await expect(fs.readFilePrivate(file)).rejects.toBeInstanceOf(FilePermissionError);
    await expect(fs.readFilePrivate(file)).rejects.toThrow(`chmod 600 ${file}`);
  });

  test("group-writable alone is enough to refuse — 0077, not just 0004", async () => {
    const fs = new RealFs();
    const dir = await tmpDir();
    const file = path.join(dir, "connection.json");
    await nodeFs.writeFile(file, "{}", { mode: 0o600 });
    // chmod, not writeFile's mode: the umask would eat the group bit.
    await nodeFs.chmod(file, 0o620);
    await expect(fs.readFilePrivate(file)).rejects.toBeInstanceOf(FilePermissionError);
  });

  test("mkdir 0700 creates private, AND tightens the 0755 directory older installs already have", async () => {
    // `mkdir`'s mode applies only to a dir it creates; existing machines are 0755.
    const fs = new RealFs();
    const dir = await tmpDir();

    const fresh = path.join(dir, "fresh");
    await fs.mkdir(fresh, 0o700);
    expect((await nodeFs.stat(fresh)).mode & 0o777).toBe(0o700);

    const existing = path.join(dir, "existing");
    await nodeFs.mkdir(existing, { mode: 0o755 });
    await nodeFs.chmod(existing, 0o755);
    await fs.mkdir(existing, 0o700);
    expect((await nodeFs.stat(existing)).mode & 0o777).toBe(0o700);
  });

  test("mkdir with no mode is unchanged for every other caller", async () => {
    const fs = new RealFs();
    const dir = await tmpDir();
    const plain = path.join(dir, "a/b/c");
    await fs.mkdir(plain);
    expect((await nodeFs.stat(plain)).isDirectory()).toBe(true);
  });
});

// 12-M3 / rewrite #16 — the token is per machine, not per shell

describe("M3: the CLI's two nouns are `box` and `this machine`", () => {
  test("self-update's signed-out refusal", async () => {
    let code!: number;
    const cap = await during(captureStderr, async (cap) => {
      code = await selfUpdate([], {
        fs: new FakeFs(),
        runner: new FakeRunner([{ match: (a: string[]) => a[0] === "curl", result: { code: 0, stdout: '{"message":"Not Found"}404', stderr: "" } }]),
        env: { HOME: "/home/op" },
        execPath: "/usr/local/bin/foxden",
        currentVersion: "0.1.0",
      });
    });
    expect(code).not.toBe(0);
    const said = cap.text();
    // Signed out is the public route now; with nothing public yet it says so, and names the way in.
    expect(said).toContain("no public foxden release yet");
    expect(said).not.toContain("this shell");
    // The `→` affordance the other 72 refusal sites use.
    expect(said).toMatch(/(→|->)\s*foxden login/);
    // And the sentence that stops people hunting for a GitHub token.
    expect(said).toContain("Codefox account");
  });
});
