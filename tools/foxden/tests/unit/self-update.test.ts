// `foxden self-update`: held honest about its two expensive mistakes:
// installing unverified bytes, and overwriting the running binary in place.
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { downloadAsset, COSIGN_IDENTITY_REGEXP, COSIGN_OIDC_ISSUER, PUBLIC_COSIGN_IDENTITY_REGEXP, curlAuthConfig, isFoxdenBinary, latestTagFrom, resolveAuth, run, versionOfTag, type SelfUpdateDeps } from "../../src/commands/self-update.ts";
import { FakeFs, FakeRunner, type ScriptEntry } from "../support/fake-runner.ts";
import { PUBLIC_REPO, compareVersions, parseVersion } from "../../src/release.ts";
import { captured, failed as fail, ok } from "../support/ops-box.ts";
import { PIPE_CAPS as PIPE } from "../support/caps.ts";

// A maintainer's view: `releases` lists the draft on top, for push access.
const RELEASES = JSON.stringify([
  { tag_name: "foxden-v0.0.0-test", draft: true },
  { tag_name: "foxden-v0.2.0", draft: false },
  { tag_name: "foxden-v0.1.0-rc.3", draft: false },
]);

const DIGEST = "a".repeat(64);
const is = (first: string, second?: string) => (a: string[]) => a[0] === first && (second === undefined || a[1] === second);

/** A runner scripted for the whole happy path on a darwin/arm64 box; `overrides` come first and win. */
function happyRunner(overrides: ScriptEntry[] = []) {
  return new FakeRunner([
    ...overrides,
    { match: is("/usr/local/bin/foxden", "--version"), result: ok("0.2.0\n") },
    // Assets are curled with the credential on stdin (`curl -K -`), never argv.
    { match: is("curl"), result: ok(JSON.stringify({ tag: "foxden-v0.2.0", version: "0.2.0" })) },
    { match: is("uname", "-s"), result: ok("Darwin\n") },
    { match: is("uname", "-m"), result: ok("arm64\n") },
    { match: is("mktemp"), result: ok("/tmp/fx.123\n") },
    { match: is("grep"), result: ok(`${DIGEST}  foxden-darwin-arm64\n`) },
    // No sha256sum on macOS: the fallback to shasum is the point.
    { match: is("sha256sum"), result: fail() },
    { match: is("shasum"), result: ok(`${DIGEST}  /tmp/fx.123/foxden-darwin-arm64\n`) },
    { match: (a) => a[0] === "command" && a[1] === "-v" && a[2] === "cosign", result: ok("/usr/bin/cosign\n") },
    ...["cosign", "test", "install", "codesign", "mv", "rm"].map((cmd) => ({ match: is(cmd), result: ok() })),
  ]);
}

const ISSUER = "https://admin.example.com";
const CLI_TOKEN = "cli_token_value";

/** A FakeFs carrying the credentials file `foxden login` writes. */
function signedInFs(token = CLI_TOKEN, issuer = ISSUER): FakeFs {
  const fs = new FakeFs();
  fs.seed("/home/op/.config/foxden/credentials.json", JSON.stringify({ token, issuer, email: "op@codefox.ai", expiresAt: "" }));
  return fs;
}

const ENV = { HOME: "/home/op" };
const DEPS = { execPath: "/usr/local/bin/foxden", currentVersion: "0.1.0-rc.3", env: ENV, fs: signedInFs() };

/** One run against `happyRunner(overrides)` (or `deps.runner`), both streams captured; under `--json` stdout
 * is only documents, parsed into `docs`. */
async function selfUpdate(argv: string[], overrides: ScriptEntry[] = [], deps: Partial<SelfUpdateDeps> = {}) {
  const runner = (deps.runner as FakeRunner | undefined) ?? happyRunner(overrides);
  const { value: code, out, err } = await captured(() => run(argv, { ...DEPS, runner, ...deps }));
  const docs = argv.includes("--json") ? out.split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { code, out, err, docs, doc: docs[0], runner, ran: (cmd: string) => runner.calls.some((c) => c.argv[0] === cmd) };
}

describe("release resolution", () => {
  test("the newest foxden-v tag wins, and the tag maps to the printed version", () => {
    expect(latestTagFrom(RELEASES)).toBe("foxden-v0.2.0");
    expect(versionOfTag("foxden-v0.1.0-rc.3")).toBe("0.1.0-rc.3");
    expect(latestTagFrom('[{"tag_name":"v9"}]')).toBeNull();
    expect(latestTagFrom("not json")).toBeNull();
  });

  test("a draft is never handed out: it is newest, and it has no assets", () => {
    // The real shape that broke this: the draft is first in the list.
    expect(latestTagFrom(RELEASES)).not.toBe("foxden-v0.0.0-test");
    expect(latestTagFrom('[{"tag_name":"foxden-v9.9.9","draft":true}]')).toBeNull();
  });

  test("rc.10 beats rc.9 even though GitHub lists rc.9 first", () => {
    const json = JSON.stringify([{ tag_name: "foxden-v0.1.0-rc.7", draft: true }, { tag_name: "foxden-v0.1.0-rc.9" }, { tag_name: "foxden-v0.1.0-rc.10" }]);
    expect(latestTagFrom(json)).toBe("foxden-v0.1.0-rc.10");
  });
});

describe("credentials", () => {
  test("the credential is the one `foxden login` wrote: no GitHub token is read", async () => {
    expect(await resolveAuth(signedInFs(), ENV, PIPE)).toEqual({ kind: "console", token: CLI_TOKEN, issuer: ISSUER });
    // A GitHub token is irrelevant: assets come from the console, and a token that could fetch them could clone the monorepo.
    expect(await resolveAuth(new FakeFs(), { ...ENV, GH_TOKEN: "ghp_x", GITHUB_TOKEN: "ghp_y" }, PIPE)).toBeNull();
  });

  test("the issuer that minted the token is the origin assets come from", async () => {
    const auth = await resolveAuth(signedInFs(CLI_TOKEN, "https://staging.codefox.ai/"), ENV, PIPE);
    // Trailing slash trimmed, so the URL join below cannot produce `//api`.
    expect(auth?.issuer).toBe("https://staging.codefox.ai");
  });

  test("signed out is not a refusal: the public releases are read with no credential", async () => {
    const listing = { match: (a: string[]) => a[0] === "curl", result: ok(`${RELEASES}200`) };
    const { code, ran, runner } = await selfUpdate(["--check", "--json"], [listing], { fs: new FakeFs() });
    expect(code).toBe(0);
    expect(ran("curl")).toBe(true);
    const call = runner.expectCall(is("curl"));
    expect(call.stdin).toContain(`https://api.github.com/repos/${PUBLIC_REPO}/releases`);
    expect(call.stdin).not.toContain("Authorization");
  });

  test("signed out, the install fetches the public release assets and passes the same gates", async () => {
    const listing = { match: (a: string[]) => a[0] === "curl", result: ok(`${RELEASES}200`) };
    const { code, runner } = await selfUpdate(["--json"], [listing], { fs: new FakeFs() });
    expect(code).toBe(0);
    const curls = runner.calls.filter((c) => c.argv[0] === "curl").map((c) => c.stdin ?? "");
    for (const asset of ["foxden-darwin-arm64", "SHA256SUMS", "SHA256SUMS.sig", "SHA256SUMS.pem"]) {
      expect(curls.some((c) => c.includes(`https://github.com/${PUBLIC_REPO}/releases/download/foxden-v0.2.0/${asset}`))).toBe(true);
    }
    expect(curls.every((c) => !c.includes("Authorization"))).toBe(true);
    // the checksum and the pinned-identity signature check still ran, against the PUBLIC release's signer
    const verify = runner.calls.find((c) => c.argv[0] === "cosign" && c.argv.includes("verify-blob"))!.argv;
    expect(verify[verify.indexOf("--certificate-identity-regexp") + 1]).toBe(PUBLIC_COSIGN_IDENTITY_REGEXP);
    expect(runner.calls.some((c) => c.argv[0] === "shasum" || c.argv[0] === "sha256sum")).toBe(true);
  });

  test("signed out and nothing is public yet: says so, and names the way forward", async () => {
    const listing = { match: (a: string[]) => a[0] === "curl", result: ok(`{"message":"Not Found"}404`) };
    const { code, err, ran } = await selfUpdate([], [listing], { fs: new FakeFs() });
    expect(code).toBe(1);
    expect(err).toContain("no public foxden release yet");
    expect(err).toContain("foxden login");
    expect(ran("install")).toBe(false);
  });

  test("an anonymous caller throttled by GitHub is told to wait or sign in", async () => {
    const listing = { match: (a: string[]) => a[0] === "curl", result: ok(`{"message":"rate limit"}403`) };
    const { code, err } = await selfUpdate([], [listing], { fs: new FakeFs() });
    expect(code).toBe(1);
    expect(err).toContain("sixty an hour");
  });

  test("every asset request goes to the console's gated route, credential on stdin", async () => {
    const runner = new FakeRunner([{ match: is("curl"), result: ok() }]);
    await downloadAsset(runner, { kind: "console", token: CLI_TOKEN, issuer: ISSUER }, "foxden-v1.0.0", "SHA256SUMS", "/tmp/x");
    const call = runner.expectCall(is("curl"));
    expect(call.argv).toEqual(["curl", "-K", "-"]);
    expect(call.stdin).toContain(`${ISSUER}/api/cli/download/SHA256SUMS?tag=foxden-v1.0.0`);
    expect(call.stdin).toContain(`Authorization: Bearer ${CLI_TOKEN}`);
    // github.com is not in this command's vocabulary any more.
    expect(call.stdin).not.toContain("github.com");
  });
});

describe("the update itself", () => {
  test("--check reports without touching the binary", async () => {
    const { code, ran } = await selfUpdate(["--check", "--json"]);
    expect(code).toBe(0);
    expect(ran("mv") || ran("install")).toBe(false);
  });

  test("already newest: exits 0, downloads nothing", async () => {
    const { code, ran } = await selfUpdate(["--json"], [], { currentVersion: "0.2.0" });
    expect(code).toBe(0);
    expect(ran("mktemp")).toBe(false);
  });

  test("a binary whose stamp disagrees with its tag is called out", async () => {
    // rc.7 once shipped a binary reporting rc.6: the same upgrade offered forever.
    const { code, err } = await selfUpdate([], [{ match: is("/usr/local/bin/foxden", "--version"), result: ok("0.1.0-rc.6\n") }]);
    expect(code).toBe(0);
    expect(err).toContain("reports itself as 0.1.0-rc.6");
  });

  test("the happy path verifies, stages beside the target, then renames over it", async () => {
    const { code, runner } = await selfUpdate([]);
    expect(code).toBe(0);
    // The checksum is checked before anything is installed.
    const order = runner.calls.map((c) => c.argv[0]);
    expect(order.indexOf("shasum")).toBeLessThan(order.indexOf("install"));
    // Staged then renamed: writing in place makes macOS SIGKILL the next run.
    const staged = runner.expectCall(is("install")).argv.at(-1)!;
    expect(staged.startsWith("/usr/local/bin/foxden.new-")).toBe(true);
    expect(runner.expectCall(is("mv")).argv).toEqual(["mv", "-f", staged, "/usr/local/bin/foxden"]);
  });

  test("a darwin binary with a broken signature is re-signed before the rename", async () => {
    // Releases up to rc.26 were cross-compiled on linux with a signature that
    // did not match the bytes: macOS SIGKILLed every run ("zsh: killed").
    const { code, runner } = await selfUpdate([], [{ match: is("codesign", "--verify"), result: fail() }]);
    expect(code).toBe(0);
    const staged = runner.expectCall(is("install")).argv.at(-1)!;
    const order = runner.calls.map((c) => c.argv.join(" "));
    const signed = order.indexOf(`codesign --force --sign - ${staged}`);
    expect(signed).toBeGreaterThan(-1);
    expect(signed).toBeLessThan(order.findIndex((c) => c.startsWith("mv ")));
  });

  test.each([
    ["a darwin binary that cannot be re-signed", [{ match: is("codesign"), result: fail() }], ["mv"]],
    ["a checksum mismatch", [{ match: is("shasum"), result: ok(`${"b".repeat(64)}  /tmp/fx.123/foxden-darwin-arm64\n`) }], ["mv"]],
    // Refused rather than trusted.
    ["an asset missing from SHA256SUMS", [{ match: is("grep"), result: fail() }], ["install"]],
    // Once pinned the cosign-missing soft-fail (red team F1's top bug): binary and SHA256SUMS share one
    // origin, so the checksum alone authenticates nobody.
    ["no cosign on the box", [{ match: (a: string[]) => a[0] === "command" && a[2] === "cosign", result: fail() }], ["install", "mv"]],
  ] as [string, ScriptEntry[], string[]][])("%s is refused at exit 1, and %p never runs", async (_case, overrides, never) => {
    const { code, ran } = await selfUpdate([], overrides);
    expect(code).toBe(1);
    for (const cmd of never) expect(ran(cmd)).toBe(false);
  });

  test("an unwritable directory reaches for sudo rather than failing", async () => {
    const { code, runner } = await selfUpdate([], [
      { match: is("test"), result: fail() },
      { match: is("sudo", "install"), result: ok() },
      { match: is("sudo", "mv"), result: ok() },
    ]);
    expect(code).toBe(0);
    runner.expectCall(is("sudo", "install"));
    runner.expectCall(is("sudo", "mv"));
  });

  test("the temporary directory is removed even when the update fails", async () => {
    const { runner } = await selfUpdate([], [{ match: is("grep"), result: fail() }]);
    runner.expectCall((a) => a[0] === "rm" && a.includes("/tmp/fx.123"));
  });

  test("--host is refused: this replaces the binary in your hand, not one on a box (the standard document, `→` as a hint)", async () => {
    const { code, docs, runner } = await selfUpdate(["--host", "deploy@203.0.113.7", "--json"]);
    expect(code).toBe(2);
    expect(runner.calls.length).toBe(0);
    expect(docs).toEqual([
      {
        v: 1,
        ok: false,
        error:
          "foxden self-update: --host updates a remote box's products, not its foxden binary.\n" +
          "  → run `foxden self-update` on that box, or re-run the install one-liner there.",
        hints: ["run `foxden self-update` on that box, or re-run the install one-liner there."],
      },
    ]);
  });

});

describe("what it is willing to overwrite", () => {
  test("only a foxden binary, never the interpreter it happens to be running under", () => {
    for (const path of ["/usr/local/bin/foxden", "/opt/homebrew/bin/foxden", "/tmp/foxden-darwin-arm64"]) expect(isFoxdenBinary(path)).toBe(true);
    // The dev-checkout trap: `bun src/main.ts self-update` runs from bun.
    expect(isFoxdenBinary("/opt/homebrew/bin/bun")).toBe(false);
    expect(isFoxdenBinary("/usr/bin/node")).toBe(false);
  });

  test("a run from a source checkout refuses instead of replacing bun", async () => {
    const { code, ran } = await selfUpdate(["--json"], [], { execPath: "/opt/homebrew/bin/bun" });
    expect(code).toBe(2);
    expect(ran("mv")).toBe(false);
  });
});

describe("the signature gate (parity with install.sh's cosign block)", () => {
  test("a cosign verification failure is fatal: the binary is never moved into place", async () => {
    const { code, ran } = await selfUpdate(["--json"], [{ match: is("cosign"), result: fail() }]);
    expect(code).not.toBe(0);
    // Nothing is installed and nothing is moved: the refusal is before both.
    expect(ran("install") || ran("mv")).toBe(false);
  });

  test("cosign verify-blob pins BOTH the signing workflow identity and the OIDC issuer", async () => {
    const { code, runner } = await selfUpdate(["--json"]);
    expect(code).toBe(0);
    const verify = runner.calls.find((c) => c.argv[0] === "cosign")!.argv;
    expect(verify).toContain("verify-blob");
    // Without these two, verify-blob accepts ANY valid Sigstore certificate.
    expect(verify[verify.indexOf("--certificate-identity-regexp") + 1]).toBe(COSIGN_IDENTITY_REGEXP);
    expect(verify[verify.indexOf("--certificate-oidc-issuer") + 1]).toBe(COSIGN_OIDC_ISSUER);
    expect(COSIGN_IDENTITY_REGEXP).toContain("foxden-release");
    // The ref suffix is the pin: a regexp ending at `@` accepted any branch's dispatch rehearsal.
    expect(COSIGN_IDENTITY_REGEXP.endsWith("foxden-release\\.yml@refs/tags/foxden-v")).toBe(true);
    // The private repository under its name since publish day, and the one before it; nothing else.
    const signer = new RegExp(COSIGN_IDENTITY_REGEXP);
    const identity = (repo: string) => `https://github.com/${repo}/.github/workflows/foxden-release.yml@refs/tags/foxden-v1.2.3`;
    expect(signer.test(identity("Codefox-Technologies/foxden"))).toBe(true);
    expect(signer.test(identity("Codefox-Technologies/foxden"))).toBe(true);
    for (const other of ["Codefox-Technologies/foxden-public-preview", "Codefox-Technologies/foxdenx", "Someone-Else/foxden"]) {
      expect(signer.test(identity(other))).toBe(false);
    }
    expect(signer.test(`x${identity("Codefox-Technologies/foxden")}`)).toBe(false);
    // The console's installer pins the same identity.
    const installer = readFileSync(new URL("../../../../products/admin/apps/auth/public/install.sh", import.meta.url), "utf8");
    expect(installer).toContain(`COSIGN_IDENTITY_REGEXP="${COSIGN_IDENTITY_REGEXP}"`);
  });

  test("the public release has a signer of its own, pinned to main, and the console's is unchanged", () => {
    // Nothing compares with REPO: the public copy renames it, and the signer (the private workflow) stays.
    expect(PUBLIC_COSIGN_IDENTITY_REGEXP).not.toBe(COSIGN_IDENTITY_REGEXP);
    expect(PUBLIC_COSIGN_IDENTITY_REGEXP.endsWith("public-release\\.yml@refs/heads/main$")).toBe(true);
  });

  test("no cosign: cosign is never asked, and --allow-unsigned is the only way past, still checksumming", async () => {
    const noCosign: ScriptEntry[] = [{ match: (a) => a[0] === "command" && a[2] === "cosign", result: fail() }];
    expect((await selfUpdate([], noCosign)).ran("cosign")).toBe(false);
    const { code, ran } = await selfUpdate(["--allow-unsigned"], noCosign);
    expect(code).toBe(0);
    expect(ran("shasum")).toBe(true);
    expect(ran("mv")).toBe(true);
  });

  test("the GitHub token never reaches an argv: it travels in a curl config on stdin", () => {
    const config = curlAuthConfig("https://api.github.com/x", "ghp_secret", { accept: "application/octet-stream", output: "/tmp/x" });
    expect(config).toContain('header = "Authorization: Bearer ghp_secret"');
    expect(config).toContain('output = "/tmp/x"');
    expect(config).toContain("fail");
  });
});

describe("release ordering (release.ts)", () => {
  test("rc.10 sorts above rc.9, a release above every rc, and patch above both", () => {
    expect(compareVersions("0.1.0-rc.10", "0.1.0-rc.9")).toBe(1);
    expect(compareVersions("0.1.0-rc.9", "0.1.0-rc.10")).toBe(-1);
    expect(compareVersions("0.1.0", "0.1.0-rc.10")).toBe(1);
    expect(compareVersions("0.1.0-rc.1", "0.1.0")).toBe(-1);
    expect(compareVersions("0.1.1-rc.1", "0.1.0")).toBe(1);
    expect(compareVersions("0.2.0", "0.10.0")).toBe(-1);
    expect(compareVersions("0.2.0", "0.2.0")).toBe(0);
  });

  test("a shape the tag scheme does not admit is unknown, not older", () => {
    expect(parseVersion("0.1.0-dev")).toBeNull();
    expect(parseVersion("v0.1.0")).toBeNull();
    expect(compareVersions("dev", "0.2.0")).toBeNull();
    expect(compareVersions("0.2.0", "0.1.0-rc")).toBeNull();
  });
});

describe("a console offering an OLDER release (downgrade)", () => {
  const NEWER = { currentVersion: "0.3.0" };

  test("refused without --force: exit 1, names both versions, downloads nothing", async () => {
    const { code, doc, ran } = await selfUpdate(["--json"], [], NEWER);
    expect(code).toBe(1);
    expect(ran("mktemp") || ran("mv")).toBe(false);
    expect(doc).toMatchObject({ ok: false, reason: "downgrade", current: "0.3.0", latest: "0.2.0" });
    for (const said of ["0.2.0", "0.3.0", "OLDER", "--force"]) expect(doc.error).toContain(said);
  });

  test("--check still reports it, as a report: exit 0, nothing available", async () => {
    const { code, docs, ran } = await selfUpdate(["--check", "--json"], [], NEWER);
    expect(code).toBe(0);
    expect(docs).toEqual([{ v: 1, ok: true, current: "0.3.0", latest: "0.2.0", updated: false, available: false, older: true }]);
    expect(ran("uname")).toBe(false);
  });

  test("--force installs it, and says out loud that it is a downgrade", async () => {
    const { code, err, ran } = await selfUpdate(["--force"], [], { ...NEWER, caps: PIPE });
    expect(code).toBe(0);
    expect(ran("mv")).toBe(true);
    expect(err).toContain("--force");
    expect(err).toContain("0.2.0 over the newer 0.3.0");
  });

  test("a build the scheme cannot rank is not judged: a dev checkout still updates", async () => {
    const { code, ran } = await selfUpdate(["--json"], [], { currentVersion: "0.1.0-dev" });
    expect(code).toBe(0);
    expect(ran("mv")).toBe(true);
  });
});
