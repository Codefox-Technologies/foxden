import { describe, expect, test } from "bun:test";
import { curlConfig, fetchVia, splitHeaders } from "../../src/adapters/remote-fetch.ts";
import { SshFs } from "../../src/adapters/ssh-fs.ts";
import {
  ENV_STDIN_PROGRAM,
  MAX_SESSIONS,
  muxDir,
  muxHost,
  parseHost,
  remoteCommand,
  remoteCommandInlineEnv,
  remoteStdin,
  shellQuote,
  sshArgv,
  SshRunner,
  sshTransportFailure,
} from "../../src/adapters/ssh-runner.ts";
import { RunnerError, unreachableHost, type CommandRunner, type RunOptions, type RunResult } from "../../src/ports/runner.ts";
import { resolveTarget, splitTarget } from "../../src/target.ts";
import { FakeRunner } from "../support/fake-runner.ts";
import { ok } from "../support/ops-box.ts";

const HOST = { destination: "deploy@203.0.113.7" };
const SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4"];
const SSH_PREFIX = ["ssh", ...SSH_OPTS, "--", "deploy@203.0.113.7"];

/** A local runner answering ssh calls from a table keyed on the remote command. */
function sshLocal(answers: Record<string, RunResult>, fallback: RunResult = ok()) {
  const calls: Array<{ argv: string[]; opts: RunOptions }> = [];
  const runner: CommandRunner = {
    async run(argv, opts = {}) {
      calls.push({ argv, opts });
      const remote = argv.at(-1)!;
      return answers[remote] ?? fallback;
    },
  };
  return { runner, calls, remote: (i: number) => calls[i]!.argv.at(-1)! };
}

describe("ssh: the one place an argv becomes a string", () => {
  test("shellQuote leaves safe words alone and single-quotes everything else, POSIX-style", () => {
    expect(shellQuote("docker")).toBe("docker");
    expect(shellQuote("/opt/recall/.env")).toBe("/opt/recall/.env");
    expect(shellQuote("app; rm -rf /")).toBe("'app; rm -rf /'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(shellQuote("$HOME")).toBe("'$HOME'");
  });

  test("remoteCommand folds cwd and sudo in — quoted like every other word — and env onto stdin", () => {
    expect(remoteCommand(["docker", "compose", "ps"], { sudo: false })).toBe("docker compose ps");
    // `env K=V` leaked values to `ps` and auth.log (audit F2): constant sh program + COUNT, assignments on the pipe.
    expect(remoteCommand(["docker", "ps"], { env: { COMPOSE_PROFILES: "tls,updater" }, sudo: true })).toBe(
      `sudo -n -- sh -c ${shellQuote(ENV_STDIN_PROGRAM)} sh 1 docker ps`,
    );
    expect(remoteStdin({ env: { COMPOSE_PROFILES: "tls,updater" } })).toBe("COMPOSE_PROFILES=tls,updater\n");
    // inheritArgv keeps the old shape — it has no pipe to use.
    expect(remoteCommandInlineEnv(["docker", "ps"], { env: { COMPOSE_PROFILES: "tls,updater" }, sudo: true })).toBe(
      "sudo -n -- env COMPOSE_PROFILES=tls,updater docker ps",
    );
    expect(remoteCommand(["ls"], { cwd: "/opt/my dir", sudo: false })).toBe("cd -- '/opt/my dir' && ls");
  });

  test("parseHost accepts [user@]host[:port] and refuses anything ssh would read as an option", () => {
    expect(parseHost("deploy@203.0.113.7")).toEqual({ destination: "deploy@203.0.113.7" });
    expect(parseHost("vps.example.com:2222")).toEqual({ destination: "vps.example.com", port: 2222 });
    expect(parseHost("-oProxyCommand=evil")).toBeNull();
    expect(parseHost("host:99999")).toBeNull();
    expect(parseHost("")).toBeNull();
  });

  test("parseHost: IPv6 literals — bracketed with :port, bracketed without, and a bare address", () => {
    // Brackets are the only unambiguous "this v6 address on that port".
    expect(parseHost("[2001:db8::1]:2222")).toEqual({ destination: "2001:db8::1", port: 2222 });
    expect(parseHost("deploy@[2001:db8::1]:2222")).toEqual({ destination: "deploy@2001:db8::1", port: 2222 });
    expect(parseHost("[2001:db8::1]")).toEqual({ destination: "2001:db8::1" });
    // A bare v6 literal takes no port suffix (::1:22 is ambiguous), as in ssh.
    expect(parseHost("2001:db8::1")).toEqual({ destination: "2001:db8::1" });
    expect(parseHost("deploy@[2001:db8::1]")).toEqual({ destination: "deploy@2001:db8::1" });
    expect(parseHost("[]:22")).toBeNull();
    expect(parseHost("[2001:db8::1]:99999")).toBeNull();
  });

  test("SB1.6: the brackets are not a way past the destination grammar", () => {
    // `[^\]]+` took anything: `--host '[-oProxyCommand=id]'` reached ssh's argv, and ProxyCommand runs locally before any host-key check.
    expect(parseHost("[-oProxyCommand=id]")).toBeNull();
    expect(parseHost("[-oProxyCommand=id]:22")).toBeNull();
    expect(parseHost("deploy@[-oProxyCommand=id]")).toBeNull();
    expect(parseHost("[2001:db8::1 -oProxyCommand=id]")).toBeNull();
    // What brackets are FOR still parses: scoped v6, v6 with port, bracketed name.
    expect(parseHost("[fe80::1%eth0]:2222")).toEqual({ destination: "fe80::1%eth0", port: 2222 });
    expect(parseHost("[vps.example.com]:2222")).toEqual({ destination: "vps.example.com", port: 2222 });
  });

  test("SB1.7: the control socket is its own argv element, so a directory with a space in it still works", () => {
    const argv = sshArgv(muxHost({ destination: "root@vps" }, { XDG_RUNTIME_DIR: "/run/user with space" }, "linux"), "id -u");
    const at = argv.indexOf("-S");
    expect(at).toBeGreaterThan(0);
    expect(argv[at + 1]).toMatch(/^\/run\/user with space\/foxden\/cm\/[0-9a-f]{12}$/);
    // Not `-o ControlPath=…`: ssh's option reader splits on whitespace.
    expect(argv.some((w) => w.startsWith("ControlPath="))).toBe(false);
    // A box that answered then stalled: four missed keepalives at 15 s.
    expect(argv.slice(0, 9)).toEqual(["ssh", ...SSH_OPTS]);
    expect(SSH_OPTS).toContain("ServerAliveInterval=15");
    expect(SSH_OPTS).toContain("ServerAliveCountMax=4");
  });

  test("9.6: a colon-carrying spec that is not a v6 literal is refused, not handed to ssh as a hostname", () => {
    // The bare-IPv6 branch admitted anything the charset allowed, so `bad::spec` burned ssh's ConnectTimeout.
    expect(parseHost("bad::spec")).toBeNull();
    expect(parseHost("deploy@bad::spec")).toBeNull();
    expect(parseHost("vps.example.com:22:80")).toBeNull();
    // 17.F10 stays fixed: a v6 literal parses whole, not split into another box.
    expect(parseHost("deploy@2001:db8::1")).toEqual({ destination: "deploy@2001:db8::1" });
    expect(parseHost("2001:db8::1")).toEqual({ destination: "2001:db8::1" });
  });

  test("sshArgv threads -J when a jump host is set, and leaves it out otherwise", () => {
    const argv = sshArgv({ destination: "root@vps", proxyJump: "jump@bastion" }, "id -u");
    expect(argv).toContain("-J");
    expect(argv[argv.indexOf("-J") + 1]).toBe("jump@bastion");
    // Comma-joined chain stays one argv element — never re-parsed on the wire.
    const chain = sshArgv({ destination: "root@vps", proxyJump: "a@b,c@d" }, "id -u");
    expect(chain[chain.indexOf("-J") + 1]).toBe("a@b,c@d");
    expect(sshArgv({ destination: "root@vps" }, "id -u")).not.toContain("-J");
  });

  test("connection sharing is on by default, and the socket is per destination+port+key", () => {
    const env = { HOME: "/home/mo" };
    const path = (host: Parameters<typeof muxHost>[0]) => muxHost(host, env, "linux").controlPath;
    expect(path({ destination: "root@vps" })).toMatch(/^\/home\/mo\/\.config\/foxden\/cm\/[0-9a-f]{12}$/);
    expect(muxHost({ destination: "root@vps" }, { ...env, XDG_CONFIG_HOME: "/cfg" }, "linux").controlPath)
      .toMatch(/^\/cfg\/foxden\/cm\/[0-9a-f]{12}$/);
    // Same box twice is one connection; a different port, user or key is not.
    expect(path({ destination: "root@vps" })).toBe(path({ destination: "root@vps" })!);
    for (const other of [
      { destination: "root@vps", port: 2222 },
      { destination: "deploy@vps" },
      { destination: "root@vps", identity: "/k" },
    ]) {
      expect(path(other)).not.toBe(path({ destination: "root@vps" })!);
    }
  });

  test("machines that cannot share a connection simply do not, and still connect", () => {
    const plain = { destination: "root@vps" };
    // Windows OpenSSH has no multiplexing; then opted out; then no home.
    expect(muxHost(plain, { HOME: "/home/mo" }, "win32")).toEqual(plain);
    expect(muxHost(plain, { HOME: "/home/mo", FOXDEN_SSH_MUX: "0" }, "linux")).toEqual(plain);
    expect(muxHost(plain, {}, "linux")).toEqual(plain);
    // Past the ~104-byte unix limit ssh refuses outright (255).
    const deep = { HOME: `/Users/${"a".repeat(70)}` };
    expect(muxHost(plain, deep, "linux")).toEqual(plain);
    expect(muxHost(plain, { HOME: "/Users/someone-with-a-long-name" }, "linux").controlPath!.length + 18).toBeLessThan(104);
  });

  test("20.F12: the sockets are runtime state — XDG_RUNTIME_DIR wins over the config dir they used to share", () => {
    // They lived under ~/.config/foxden/cm — a dotfiles repo, so dead sockets became untracked junk.
    expect(muxDir({ HOME: "/home/mo", XDG_RUNTIME_DIR: "/run/user/1000" })).toBe("/run/user/1000/foxden/cm");
    // XDG_CONFIG_HOME does not outrank it: a socket is not config.
    expect(muxDir({ HOME: "/home/mo", XDG_CONFIG_HOME: "/cfg", XDG_RUNTIME_DIR: "/run/user/1000" }))
      .toBe("/run/user/1000/foxden/cm");
    // Nothing moves without a runtime dir — macOS, non-systemd Linux, bare `su`.
    expect(muxDir({ HOME: "/home/mo" })).toBe("/home/mo/.config/foxden/cm");
    expect(muxDir({ HOME: "/home/mo", XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg/foxden/cm");
    expect(muxDir({})).toBeNull();
    // And it reaches ssh as the real ControlPath, not just a string.
    const shared = muxHost({ destination: "root@vps" }, { HOME: "/home/mo", XDG_RUNTIME_DIR: "/run/user/1000" }, "linux");
    expect(shared.controlPath).toMatch(/^\/run\/user\/1000\/foxden\/cm\/[0-9a-f]{12}$/);
  });

  test("20.F12: the socket length budget is on the whole path, wherever the directory came from", () => {
    const plain = { destination: "root@vps" };
    // The move must not move ssh's limit: 61 + "/foxden/cm/" + 12 hex is exactly the 84-byte budget.
    const fits = `/run/${"u".repeat(56)}`;
    expect(fits.length).toBe(61);
    expect(muxHost(plain, { XDG_RUNTIME_DIR: fits }, "linux").controlPath!.length).toBe(84);
    // One char more and ssh refuses, so foxden drops sharing and still connects.
    expect(muxHost(plain, { XDG_RUNTIME_DIR: `${fits}u` }, "linux")).toEqual(plain);
  });

  test("20.F6: muxDir reads the same home the credentials do, USERPROFILE included", () => {
    // credentialsPath/connectionPath/muxDir each derived the config home and disagreed. One helper now. UNVERIFIED on Windows.
    expect(muxDir({ USERPROFILE: "C:/Users/mo" })).toBe("C:/Users/mo/.config/foxden/cm");
    expect(muxDir({ HOME: "/home/mo", USERPROFILE: "C:/Users/mo" })).toBe("/home/mo/.config/foxden/cm");
    // Windows OpenSSH has no multiplexing, home or no home.
    expect(muxHost({ destination: "root@vps" }, { USERPROFILE: "C:/Users/mo" }, "win32")).toEqual({
      destination: "root@vps",
    });
  });

  test("sshArgv carries the sharing options only when there is a socket", () => {
    const env = { HOME: "/home/mo" };
    const argv = sshArgv(muxHost({ destination: "root@vps" }, env, "linux"), "id -u");
    expect(argv.slice(0, 9)).toEqual(["ssh", ...SSH_OPTS]);
    expect(argv).toContain("ControlMaster=auto");
    expect(argv).toContain("ControlPersist=60");
    expect(argv.at(-3)).toBe("--");
    expect(sshArgv({ destination: "root@vps" }, "id -u")).not.toContain("ControlMaster=auto");
  });

  test("sshArgv: BatchMode, port and identity, `--` before the destination", () => {
    expect(sshArgv({ destination: "root@vps", port: 2222, identity: "/k" }, "id -u")).toEqual([
      "ssh", ...SSH_OPTS, "-p", "2222", "-i", "/k", "--", "root@vps", "id -u",
    ]);
    expect(sshArgv(HOST, "true", true)).toContain("-t");
  });
});

describe("SshRunner", () => {
  test("root user: probes `id -u` once, then runs commands unwrapped with stdin passed through", async () => {
    const local = sshLocal({ "id -u": { code: 0, stdout: "0\n", stderr: "" } });
    const ssh = new SshRunner(HOST, local.runner);
    await ssh.run(["docker", "login", "--password-stdin"], { stdin: "tok" });
    await ssh.run(["id", "-u"]);
    expect(local.remote(0)).toBe("id -u");
    expect(local.remote(1)).toBe("docker login --password-stdin");
    expect(local.calls[1]!.opts.stdin).toBe("tok");
    expect(local.calls.length).toBe(3); // one probe, two commands — no re-probe
    expect(local.calls[0]!.argv.slice(0, -1)).toEqual(SSH_PREFIX);
  });

  test("onOutput rides straight through to the local ssh process — its pipes are the far side's", async () => {
    const local = sshLocal({ "id -u": { code: 0, stdout: "0\n", stderr: "" } });
    const ssh = new SshRunner(HOST, local.runner);
    const onOutput = () => {};
    await ssh.run(["docker", "compose", "pull"], { onOutput });
    expect(local.calls[1]!.opts.onOutput).toBe(onOutput);
    // The probe, which nobody watches, carries none.
    expect(local.calls[0]!.opts.onOutput).toBeUndefined();
  });

  test("non-root with passwordless sudo: every command is prefixed `sudo -n --`", async () => {
    const local = sshLocal({
      "id -u": { code: 0, stdout: "1000\n", stderr: "" },
      "sudo -n true": ok(),
    });
    const ssh = new SshRunner(HOST, local.runner);
    await ssh.run(["cat", "--", "/opt/recall/.env"]);
    expect(local.remote(0)).toBe("id -u");
    expect(local.remote(1)).toBe("sudo -n true");
    expect(local.remote(2)).toBe("sudo -n -- cat -- /opt/recall/.env");
    expect(await ssh.inheritArgv(["tail", "-f", "x"], { A: "1" })).toEqual([
      "ssh", ...SSH_OPTS, "-t", "--", "deploy@203.0.113.7", "sudo -n -- env A=1 tail -f x",
    ]);
  });

  test("non-root without sudo: warns once and runs unwrapped (doctor's root check reports it)", async () => {
    const warnings: string[] = [];
    const local = sshLocal({
      "id -u": { code: 0, stdout: "1000\n", stderr: "" },
      "sudo -n true": { code: 1, stdout: "", stderr: "sudo: a password is required" },
    });
    const ssh = new SshRunner(HOST, local.runner, (m) => warnings.push(m));
    await ssh.run(["id", "-u"]);
    await ssh.run(["id", "-u"]);
    expect(local.remote(2)).toBe("id -u");
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain("passwordless sudo");
  });
});

describe("9.6: ssh's own failure is not an answer from the far side", () => {
  const REFUSED = {
    code: 255,
    stdout: "",
    stderr: "ssh: connect to host 203.0.113.7 port 22: Connection refused\n",
  };

  test("sshTransportFailure names ssh's own diagnostics, and only those", () => {
    // The shapes ssh prints when it never reached a box. UNVERIFIED against real ssh.
    for (const stderr of [
      "ssh: Could not resolve hostname vps.example.invalid: Name or service not known",
      "ssh: connect to host 203.0.113.7 port 22: Connection timed out",
      "ssh_exchange_identification: Connection closed by remote host",
      "kex_exchange_identification: read: Connection reset by peer",
      "Permission denied (publickey).",
      "Host key verification failed.",
      "ControlPath too long",
    ]) {
      expect(sshTransportFailure({ code: 255, stdout: "", stderr: `${stderr}\n` })).toBe(stderr);
    }
  });

  test("a remote command that genuinely exits 255 is left alone — masking one would be worse than the bug", () => {
    // 255 is a legal remote exit: exit, empty stdout AND ssh's shape must all hold.
    expect(sshTransportFailure({ code: 255, stdout: "", stderr: "app: exiting with 255\n" })).toBeNull();
    // Output is proof the far side ran, whatever it then printed.
    expect(
      sshTransportFailure({ code: 255, stdout: "started\n", stderr: "Host key verification failed.\n" }),
    ).toBeNull();
    // ssh's words at another exit code are the far side quoting them.
    expect(sshTransportFailure({ code: 1, stdout: "", stderr: "Permission denied (publickey).\n" })).toBeNull();
    // "Permission denied" from an ordinary tool is not ssh's refusal.
    expect(sshTransportFailure({ code: 255, stdout: "", stderr: "cat: /root/.env: Permission denied\n" })).toBeNull();
  });

  test("a box that cannot be reached raises `unreachable` instead of returning ssh's 255 as a result", async () => {
    // It used to return a non-zero RunResult, read as the far side's no.
    const local = sshLocal({}, REFUSED);
    const ssh = new SshRunner(HOST, local.runner);
    const err = await ssh.run(["docker", "compose", "ps"]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RunnerError);
    expect((err as RunnerError).kind).toBe("unreachable");
    expect(unreachableHost(err)).toBe("deploy@203.0.113.7");
    expect((err as RunnerError).message).toContain("could not reach deploy@203.0.113.7");
    expect((err as RunnerError).message).toContain("Connection refused");
    // The `id -u` probe raises: no sudo decision for an unreachable box.
    expect(local.remote(0)).toBe("id -u");
    expect(local.calls.length).toBe(1);
  });

  test("a reachable box whose command exits 255 still returns that result, sudo decision and all", async () => {
    const local = sshLocal({
      "id -u": { code: 0, stdout: "0\n", stderr: "" },
      "app --check": { code: 255, stdout: "", stderr: "app: fatal\n" },
    });
    const ssh = new SshRunner(HOST, local.runner);
    expect(await ssh.run(["app", "--check"])).toEqual({ code: 255, stdout: "", stderr: "app: fatal\n" });
  });

  test("runUnprivileged keeps ssh's own words as a result, because `foxden connect` classifies them itself", async () => {
    // connect builds a better message from this stderr (host-key offer, which key).
    const local = sshLocal({}, REFUSED);
    const ssh = new SshRunner(HOST, local.runner);
    expect(await ssh.runUnprivileged(["id", "-un"])).toEqual(REFUSED);
  });

  test("SshFs.exists lets an unreachable box through instead of reporting the file missing", async () => {
    // The fold that started it: `test -e` exiting 255 became `false` — "nothing installed on this box".
    const local = sshLocal({}, REFUSED);
    const fs = new SshFs(new SshRunner(HOST, local.runner));
    await expect(fs.exists("/opt/recall/.env")).rejects.toThrow(/could not reach deploy@203\.0\.113\.7/);
  });
});

describe("SshFs — paths are arguments, content is stdin", () => {
  function fsOver(stubs: Array<{ match: string[] | ((argv: string[]) => boolean); result: RunResult }>) {
    const runner = new FakeRunner(stubs);
    return { fs: new SshFs(runner), runner };
  }

  test("readFile / exists / stat", async () => {
    const { fs } = fsOver([
      { match: ["cat", "--", "/opt/recall/.env"], result: { code: 0, stdout: "A=1\n", stderr: "" } },
      { match: ["test", "-e", "/opt/recall/.env"], result: ok() },
      { match: ["test", "-e", "/nope"], result: { code: 1, stdout: "", stderr: "" } },
      { match: ["stat", "-c", "%Y %f %u", "--", "/opt/recall/.env"], result: { code: 0, stdout: "1756700000 8180 0\n", stderr: "" } },
    ]);
    expect(await fs.readFile("/opt/recall/.env")).toBe("A=1\n");
    expect(await fs.exists("/opt/recall/.env")).toBe(true);
    expect(await fs.exists("/nope")).toBe(false);
    const st = await fs.stat("/opt/recall/.env");
    expect(st).toEqual({ mtimeMs: 1756700000000, mode: 0o100600, uid: 0 });
    expect(st.mode & 0o022).toBe(0);
  });

  test("writeFileAtomic: a constant sh program, path and mode as positional params, content on stdin", async () => {
    const { fs, runner } = fsOver([
      { match: (argv) => argv[0] === "sh" && argv[1] === "-c", result: ok() },
    ]);
    await fs.writeFileAtomic("/opt/recall/.env", "SECRET=x\n", 0o600);
    const call = runner.calls[0]!;
    expect(call.argv.slice(0, 2)).toEqual(["sh", "-c"]);
    expect(call.argv[2]).toContain("mktemp");
    expect(call.argv[2]).toContain('mv -f -- "$t" "$1"');
    expect(call.argv.slice(3)).toEqual(["sh", "/opt/recall/.env", "0600"]);
    expect(call.stdin).toBe("SECRET=x\n");
    expect(call.argv.join(" ")).not.toContain("SECRET"); // never in argv
  });

  test("a failed read throws, naming the path and the exit", async () => {
    const { fs } = fsOver([{ match: ["cat", "--", "/x"], result: { code: 1, stdout: "", stderr: "No such file" } }]);
    await expect(fs.readFile("/x")).rejects.toThrow(/read \/x failed \(exit 1\): No such file/);
  });
});

describe("remote fetch — curl on the far box, config on stdin", () => {
  test("curlConfig carries the url, method, headers and the status marker; HEAD becomes `head`", () => {
    const cfg = curlConfig("https://ghcr.io/v2/", { method: "HEAD", headers: { Authorization: 'Bearer a"b' } });
    expect(cfg).toContain('url = "https://ghcr.io/v2/"');
    expect(cfg).toContain("\nhead\n");
    expect(cfg).toContain('header = "Authorization: Bearer a\\"b"');
    expect(cfg).toContain("write-out");
    expect(curlConfig("http://127.0.0.1:3000/api/health")).toContain('request = "GET"');
  });

  test("the status marker's newline is written as curl's `\\n` escape, never raw", () => {
    // A raw newline ends the quoted value early; curl rejects the config.
    const cfg = curlConfig("http://127.0.0.1:3000/api/health");
    const writeOut = cfg.split("\n").find((line) => line.startsWith("write-out"));
    expect(writeOut).toBe('write-out = "\\n__foxden_status__=%{http_code}"');
    for (const line of cfg.split("\n")) expect(line.startsWith("__foxden_status__")).toBe(false);
  });

  test("resolves ok/status/json from curl's output, and the token never enters argv", async () => {
    const runner = new FakeRunner([
      { match: ["curl", "-K", "-"], result: { code: 0, stdout: '{"ok":true,"version":"abc"}\n__foxden_status__=200', stderr: "" } },
    ]);
    const res = await fetchVia(runner)("http://127.0.0.1:3000/api/health", { headers: { Authorization: "Bearer tok" } });
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: "abc" });
    expect(runner.calls[0]!.argv).toEqual(["curl", "-K", "-"]);
    expect(runner.calls[0]!.stdin).toContain("Bearer tok");
  });

  test("the response headers come back too — the registry digest lives in one, and the config asks curl for them", async () => {
    const out =
      "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.oci.image.index.v1+json\r\nDocker-Content-Digest: sha256:abc\r\n\r\n" +
      '{"manifests":[]}\n__foxden_status__=200';
    const runner = new FakeRunner([{ match: ["curl", "-K", "-"], result: { code: 0, stdout: out, stderr: "" } }]);
    const res = await fetchVia(runner)("https://ghcr.io/v2/o/r/manifests/latest");
    expect(res.headers.get("docker-content-digest")).toBe("sha256:abc");
    expect(await res.json()).toEqual({ manifests: [] });
    expect(runner.calls[0]!.stdin).toContain('dump-header = "-"');
  });

  test("a redirect's block is peeled with the response's; no block at all is all body", () => {
    const two = "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nX-A: 1\r\n\r\nbody";
    expect(splitHeaders(two)).toMatchObject({ body: "body" });
    expect(splitHeaders(two).headers.get("x-a")).toBe("1");
    expect(splitHeaders("plain").body).toBe("plain");
  });

  test("a 401 resolves (not ok) like fetch; a connection failure rejects like fetch", async () => {
    const runner = new FakeRunner([
      { match: ["curl", "-K", "-"], result: { code: 0, stdout: "\n__foxden_status__=401", stderr: "" } },
      { match: ["curl", "-K", "-"], result: { code: 7, stdout: "\n__foxden_status__=000", stderr: "Failed to connect" } },
    ]);
    const f = fetchVia(runner);
    const res = await f("https://ghcr.io/v2/", { method: "HEAD" });
    expect(res.ok).toBe(false);
    expect(res.status).toBe(401);
    await expect(f("http://127.0.0.1:3000/api/health")).rejects.toThrow(/Failed to connect/);
  });
});

describe("--host target resolution", () => {
  test("no --host is this box; the flag and --identity are stripped from the rest", () => {
    expect(splitTarget(["status", "--json"])).toEqual({ hosts: [], rest: ["status", "--json"] });
    expect(splitTarget(["--host", "deploy@h", "--identity", "/k", "app"])).toEqual({
      host: "deploy@h",
      hosts: ["deploy@h"],
      identity: "/k",
      rest: ["app"],
    });
    expect(resolveTarget([], {}, "linux").host).toBeNull();
  });

  test("a repeated --host is refused, never the last one silently taken", () => {
    expect(splitTarget(["--host", "a@one", "--host=b@two", "status"]).hosts).toEqual(["a@one", "b@two"]);
    expect(() => resolveTarget(["--host", "a@one", "--host", "b@two", "status"], {}, "linux")).toThrow(
      'foxden: --host was given 2 times ("a@one", "b@two"); a command operates one box.',
    );
  });

  test("a remote target carries the ssh trio and the host string", async () => {
    const t = resolveTarget(["--host=root@vps:2222", "logs"], {}, "linux");
    expect(t.host).toBe("root@vps:2222");
    expect(t.rest).toEqual(["logs"]);
    expect(t.runner.constructor.name).toBe("SshRunner");
    expect(t.fs.constructor.name).toBe("SshFs");
  });

  test("a malformed host, or --identity without --host, is refused", () => {
    expect(() => resolveTarget(["--host", "-oProxyCommand=x"], {}, "linux")).toThrow(/not \[user@\]host\[:port\]/);
    expect(() => resolveTarget(["--identity", "/k"], {}, "linux")).toThrow(/--identity only means something with --host/);
  });
});

describe("SshRunner session cap", () => {
  /** A local runner that answers after a tick and records how many ssh processes were alive at once. */
  function slowLocal(answer: (remote: string, n: number) => RunResult) {
    let live = 0;
    let peak = 0;
    let n = 0;
    const runner: CommandRunner = {
      async run(argv: string[]): Promise<RunResult> {
        live++;
        peak = Math.max(peak, live);
        const call = n++;
        await new Promise((resolve) => setTimeout(resolve, 5));
        live--;
        const remote = argv.at(-1)!;
        return remote === "id -u" ? { code: 0, stdout: "0\n", stderr: "" } : answer(remote, call);
      },
    };
    return { runner, peak: () => peak, calls: () => n };
  }

  test("never more than MAX_SESSIONS ssh processes at once, however wide the fan-out", async () => {
    const local = slowLocal(() => ({ code: 0, stdout: "ok", stderr: "" }));
    const ssh = new SshRunner(HOST, local.runner);
    const results = await Promise.all(Array.from({ length: 40 }, () => ssh.run(["true"])));
    expect(results.every((r) => r.stdout === "ok")).toBe(true);
    expect(local.peak()).toBeLessThanOrEqual(MAX_SESSIONS);
    expect(local.peak()).toBe(MAX_SESSIONS);
  });

  test("a channel the master refused is retried, not handed back as the command's exit 255", async () => {
    const refused = { code: 255, stdout: "", stderr: "mux_client_request_session: session request failed: Session open refused by peer\n" };
    let tries = 0;
    const local = slowLocal(() => (++tries < 3 ? refused : { code: 0, stdout: "ok", stderr: "" }));
    const res = await new SshRunner(HOST, local.runner).run(["cat", ".env"]);
    expect(res).toEqual({ code: 0, stdout: "ok", stderr: "" });
    expect(tries).toBe(3);
  });

  test("a real 255 from the remote command is not retried", async () => {
    let tries = 0;
    const local = slowLocal(() => (tries++, { code: 255, stdout: "", stderr: "app exited 255\n" }));
    const res = await new SshRunner(HOST, local.runner).run(["false"]);
    expect(res.code).toBe(255);
    expect(tries).toBe(1);
  });
});
