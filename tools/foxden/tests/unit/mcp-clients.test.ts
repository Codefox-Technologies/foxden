import "../support/pin-terminal.ts";
import { expect, spyOn, test } from "bun:test";
import { chmod, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clientConfigPath, editClientConfig, mergeClientConfig, readClientServers, type ConfigClient } from "../../src/adapters/mcp-config.ts";
import { run, type McpDeps } from "../../src/commands/mcp.ts";
import { RealFs } from "../../src/ports/fs.ts";
import { FakeFs, FakeRunner } from "../support/fake-runner.ts";
import { LocalRunner } from "../../src/adapters/local-runner.ts";
import { SshFs } from "../../src/adapters/ssh-fs.ts";
import { resolveCapabilities } from "../../src/term/capabilities.ts";
import { captureConsole } from "../support/capture.ts";
import { ok } from "../support/ops-box.ts";

const env = { HOME: "/home/test" };
const paths = { opencode: "/home/test/.config/opencode/opencode.json", codex: "/home/test/.codex/config.toml", cursor: "/home/test/.cursor/mcp.json" };
const url = "https://admin.example.com/api/suite/mcp";
const ADMIN = ["--origin", "https://admin.example.com"];
const token = "test_personal-key_123";
const jsonFixture = JSON.stringify({ permission: { bash: { "*": "ask", "git *": "allow" } }, model: "provider/model",
  mcp: { other: { type: "remote", url: "https://other.example/mcp", headers: { Authorization: "Bearer {env:OTHER_KEY}" }, oauth: false } } });
const tomlFixture = '# Keep this comment\nmodel = "test"\napproval_policy = "on-request"\n[mcp_servers.other]\nurl = "https://other.example/mcp"\nbearer_token_env_var = "OTHER_KEY"\n';
/** Cursor's documented shape (https://cursor.com/docs/context/mcp): `mcpServers`, a remote entry is `url` (+ `headers`). */
const cursorFixture = JSON.stringify({ mcpServers: { other: { url: "https://other.example/mcp", headers: { Authorization: "Bearer ${env:OTHER_KEY}" } } } });
const fixtures = { opencode: jsonFixture, codex: tomlFixture, cursor: cursorFixture };
const parse = (client: ConfigClient, text: string) => (client === "codex" ? Bun.TOML.parse(text) : JSON.parse(text));
const serversKey = { opencode: "mcp", codex: "mcp_servers", cursor: "mcpServers" } as const;
const signIn = { opencode: "opencode mcp auth foxden", codex: "codex mcp login foxden", cursor: "agent mcp login foxden" } as const;
const reachable = () => ({ calls: [] as unknown[], async probe(...args: unknown[]) { this.calls.push(args); return "reachable" as const; } });

async function invoke(args: string[], fs = new FakeFs(), extra: Partial<McpDeps> = {}) {
  const runner = new FakeRunner();
  const c = captureConsole({ eol: true });
  try {
    const code = await run(args, { env, fs, runner, interactive: false, ...extra });
    const out = c.out.join("");
    return { code, out, err: c.err.join(""), runner, doc: args.includes("--json") ? JSON.parse(out) : undefined };
  } finally { c.restore(); }
}

test.each(["opencode", "codex", "cursor"] as const)("%s: install writes the gateway's URL and no credential; idempotence, status, remove and dry run", async (client) => {
  const fs = new FakeFs();
  fs.seed(paths[client], fixtures[client]);
  const probe = reachable();
  const args = ["install", "--client", client, ...ADMIN, "--json"];
  const result = await invoke(args, fs, { probe });
  expect(result.code).toBe(0);
  expect(result.doc.client).toBe(client);
  expect(result.doc.servers[0].detail).toContain(signIn[client]);
  expect(result.runner.calls).toEqual([]);
  const content = await fs.readFile(paths[client]);
  const entry = parse(client, content)[serversKey[client]].foxden;
  expect(entry).toEqual(client === "opencode" ? { type: "remote", url } : { url });
  const writes = fs.atomicWrites.length;
  expect((await invoke(args, fs, { probe })).code).toBe(0);
  expect(fs.atomicWrites.length).toBe(writes);
  expect((await invoke([...args, "--dry-run"], fs, { probe })).code).toBe(0);
  expect(fs.atomicWrites.length).toBe(writes);
  expect(fs.modeOf(paths[client])).toBe(0o600);
  expect(probe.calls).toEqual([[url, 5000], [url, 5000]]);
  const status = await invoke(["status", "--client", client, ...ADMIN, "--json"], fs);
  expect(status.code).toBe(0);
  expect(status.doc.servers).toEqual([{ name: "foxden", product: "management", state: "connected", url, expected: url }]);
  const before = await fs.readFile(paths[client]);
  expect((await invoke(["remove", "--all", "--client", client, "--dry-run"], fs)).code).toBe(0);
  expect(await fs.readFile(paths[client])).toBe(before);
  expect((await invoke(["remove", "--all", "--client", client, "--json"], fs)).code).toBe(0);
  expect([...(await readClientServers(fs, paths[client], client)).keys()]).toEqual(["other"]);
  if (client === "codex") expect(await fs.readFile(paths[client])).toBe(tomlFixture);
  else expect(JSON.parse(await fs.readFile(paths[client]))).toMatchObject(JSON.parse(fixtures[client]));
  const nothing = await invoke(["remove", "--all", "--client", client, "--json"], fs);
  expect(nothing.code).toBe(0);
  expect(nothing.doc).toMatchObject({ ok: true, client, servers: [] });
});

test.each(["opencode", "codex", "cursor"] as const)("%s: a retired per-product entry, keyed or not, is removed by name, and reported by status", async (client) => {
  const fs = new FakeFs();
  const keyed = client === "codex"
    ? `# foxden:mcp:pulse:begin\n[mcp_servers.pulse]\nurl = "https://pulse.example.com/api/mcp"\nhttp_headers = { Authorization = "Bearer ${token}" }\n# foxden:mcp:pulse:end\n`
    : client === "cursor"
      ? JSON.stringify({ mcpServers: { pulse: { url: "https://pulse.example.com/api/mcp", headers: { Authorization: `Bearer ${token}` } } } })
      : JSON.stringify({ mcp: { pulse: { type: "remote", url: "https://pulse.example.com/api/mcp", headers: { Authorization: `Bearer ${token}` }, oauth: false } } });
  fs.seed(paths[client], keyed);
  const status = await invoke(["status", "--client", client, "--json"], fs);
  expect(status.doc.servers).toEqual([
    { name: "foxden", product: "management", state: "missing", url: null, expected: null },
    { name: "pulse", product: "pulse", state: "retired", url: "https://pulse.example.com/api/mcp", expected: null },
  ]);
  expect(status.out).not.toContain(token);
  const human = await invoke(["status", "--client", client], fs);
  expect(human.out.replace(/\s+/g, " ")).toContain(`foxden mcp remove pulse --client ${client}`);
  expect((await invoke(["remove", "pulse", "--client", client], fs)).code).toBe(0);
  expect([...(await readClientServers(fs, paths[client], client)).keys()]).toEqual([]);
});

test.each(["opencode", "codex", "cursor"] as const)("%s: the gateway's pre-rename name is removed by name and by --all, and installs as the gateway", async (client) => {
  const fs = new FakeFs();
  // A client config written before the rename holds the gateway under `codefox`.
  const legacy = client === "codex"
    ? `# foxden:mcp:codefox:begin\n[mcp_servers.codefox]\nurl = "${url}"\n# foxden:mcp:codefox:end\n`
    : client === "cursor"
      ? JSON.stringify({ mcpServers: { codefox: { url } } })
      : JSON.stringify({ mcp: { codefox: { type: "remote", url } } });
  fs.seed(paths[client], legacy);
  expect((await invoke(["remove", "codefox", "--client", client], fs)).code).toBe(0);
  expect([...(await readClientServers(fs, paths[client], client)).keys()]).toEqual([]);
  fs.seed(paths[client], legacy);
  expect((await invoke(["remove", "--all", "--client", client, "--json"], fs)).code).toBe(0);
  expect([...(await readClientServers(fs, paths[client], client)).keys()]).toEqual([]);
  // And `install codefox` still connects the one gateway, under its name of today.
  const probe = reachable();
  const result = await invoke(["install", "codefox", "--client", client, ...ADMIN, "--json"], fs, { probe });
  expect(result.code).toBe(0);
  const content = await fs.readFile(paths[client]);
  expect(parse(client, content)[serversKey[client]].foxden).toEqual(client === "opencode" ? { type: "remote", url } : { url });
});

test("OpenCode keeps rule order, native env syntax and per-server settings, and never adds a credential", () => {
  const first = mergeClientConfig("opencode", jsonFixture, "foxden", url);
  expect(JSON.parse(first).mcp.foxden).toEqual({ type: "remote", url });
  const doc = JSON.parse(first);
  doc.mcp.foxden = { ...doc.mcp.foxden, timeout: 15000, enabled: false, headers: { "X-Custom": "keep" } };
  const merged = JSON.parse(mergeClientConfig("opencode", JSON.stringify(doc), "foxden", url));
  expect(merged.mcp.foxden).toEqual({ type: "remote", url, timeout: 15000, enabled: false, headers: { "X-Custom": "keep" } });
  expect(Object.keys(merged.permission.bash)).toEqual(["*", "git *"]);
  expect(merged.mcp.other.headers.Authorization).toBe("Bearer {env:OTHER_KEY}");
  expect(merged.$schema).toBe("https://opencode.ai/config.json");
});

test("OpenCode refuses to move an entry that carries credentials to another origin, in merge and CLI", async () => {
  const oldUrl = "https://old.example.com/mcp?key=url-secret";
  for (const auth of [
    { headers: { Authorization: `Bearer ${token}` }, oauth: false },
    { headers: { "X-Api-Key": token } },
    { headers: { "X-Custom": "private-tenant" } },
    { oauth: { clientId: "private-client", clientSecret: token } },
    { oauth: { clientSecret: token } },
    { oauth: { clientId: "private-client" } },
  ]) {
    const existing = JSON.stringify({ ...JSON.parse(jsonFixture), mcp: { foxden: { type: "remote", url: oldUrl, ...auth } } });
    expect(() => mergeClientConfig("opencode", existing, "foxden", url)).toThrow("Refusing to move");
    for (const flags of [[], ["--json"], ["--dry-run", "--json"]]) {
      const fs = new FakeFs(); fs.seed(paths.opencode, existing, 0o600);
      const result = await invoke(["install", "--client", "opencode", ...ADMIN, ...flags], fs, {
        probe: { async probe() { throw new Error("Refused updates must not probe either host"); } },
      });
      expect(result.code).toBe(1);
      expect(result.out).toContain("remove");
      expect(result.out).toContain("re-authenticate");
      expect(result.out).toContain("manually");
      for (const secret of [token, oldUrl, "url-secret", "private-client", "private-tenant"]) expect(result.out + result.err).not.toContain(secret);
      expect(await fs.readFile(paths.opencode)).toBe(existing);
      expect(fs.atomicWrites).toEqual([]);
      expect(result.runner.calls).toEqual([]);
    }
  }
});

test("OpenCode compares URL origins, fails closed for unresolved origins, and preserves same-origin path changes", () => {
  const auth = { headers: { "X-Api-Key": token }, oauth: { clientId: "client", clientSecret: token }, timeout: 15000 };
  const existing = JSON.stringify({ mcp: { foxden: { type: "remote", url: "https://EXAMPLE.com:443/old", ...auth } } });
  const pathChange = JSON.parse(mergeClientConfig("opencode", existing, "foxden", "https://example.com/api/suite/mcp"));
  expect(pathChange.mcp.foxden).toEqual({ type: "remote", url: "https://example.com/api/suite/mcp", ...auth });
  for (const next of ["https://example.com:8443/mcp", "http://example.com/mcp", "https://other.example.com/mcp"]) {
    expect(() => mergeClientConfig("opencode", existing, "foxden", next)).toThrow("Refusing to move");
  }
  for (const previous of ["{env:MCP_URL}", "not-a-url", "file:///private/config"]) {
    expect(() => mergeClientConfig("opencode", JSON.stringify({ mcp: { foxden: { type: "remote", url: previous, ...auth } } }), "foxden", url)).toThrow("Refusing to move");
  }
  for (const previous of [null, JSON.stringify({ mcp: { foxden: { type: "remote", url: "https://old.example.com/mcp", oauth: {} } } })]) {
    const merged = JSON.parse(mergeClientConfig("opencode", previous, "foxden", url));
    expect(merged.mcp.foxden.url).toBe(url);
    expect(merged.mcp.foxden.headers).toBeUndefined();
  }
  expect(JSON.parse(mergeClientConfig("opencode", existing, "foxden", null)).mcp).toEqual({});
});

test("Codex repoints a managed middle block and preserves every byte outside it", () => {
  const first = mergeClientConfig("codex", tomlFixture, "foxden", url);
  const suffix = '\n[projects."/work"]\ntrust_level = "trusted" # preserve me\n';
  const merged = mergeClientConfig("codex", first + suffix, "foxden", "https://new.example/api/suite/mcp");
  expect(merged.startsWith(tomlFixture)).toBe(true);
  expect(merged.endsWith(suffix)).toBe(true);
  expect(merged).not.toContain("http_headers");
  expect(mergeClientConfig("codex", merged, "foxden", null)).toBe(tomlFixture + suffix);
  expect(mergeClientConfig("codex", 'model = "test"', "foxden", url)).toContain('model = "test"\n# foxden:');
  expect(() => mergeClientConfig("codex", null, "bad name", url)).toThrow("Invalid MCP server name");
});

test("invalid, foreign and modified config never gets overwritten or leaks parser source", async () => {
  const managed = mergeClientConfig("codex", null, "foxden", url);
  const cases: [ConfigClient, string][] = [
    ["opencode", `{"secret":"${token}",`], ["opencode", "[]"], ["opencode", '{"mcp":[]}'],
    ["opencode", '{"mcp":{"foxden":{"type":"local","command":["other"]}}}'],
    ["codex", `secret = "${token}`], ["codex", 'mcp_servers = "wrong"'],
    ["codex", `[mcp_servers.foxden]\nurl = "${url}"\n`],
    ["codex", `mcp_servers.foxden.url = "${url}"\n`],
    ["codex", managed.replace('url =', 'enabled = false\nurl =')],
    ["codex", managed.replace('url =', 'http_headers = { "X-Custom" = "keep" }\nurl =')],
    ["codex", managed.replace(":end", ":broken")],
    ["codex", managed + "# foxden:mcp:foxden:begin\n"],
    ["codex", `text = '''\n${managed}'''\n`],
    ["cursor", `{"secret":"${token}",`], ["cursor", "[]"], ["cursor", '{"mcpServers":[]}'], ["cursor", "// a comment\n{}"],
    ["cursor", '{"mcpServers":{"foxden":{"command":"npx","args":["other"]}}}'],
  ];
  for (const [client, content] of cases) {
    const fs = new FakeFs(); fs.seed(paths[client], content);
    const result = await invoke(["install", "--client", client, ...ADMIN, "--json"], fs);
    expect(result.code).toBe(1);
    expect(result.out + result.err).not.toContain(token);
    expect(fs.atomicWrites).toEqual([]);
    expect(await fs.readFile(paths[client])).toBe(content);
  }
});

test("config paths and JSONC/override conflicts: no shadow file or silent fallback to Claude", async () => {
  const fs = new FakeFs();
  expect(await clientConfigPath("opencode", { XDG_CONFIG_HOME: "/xdg" }, fs)).toBe("/xdg/opencode/opencode.json");
  expect(await clientConfigPath("codex", { CODEX_HOME: "/codex" }, fs)).toBe("/codex/config.toml");
  for (const override of [{}, { HOME: "relative" }]) await expect(clientConfigPath("codex", override, fs)).rejects.toThrow("absolute");
  for (const key of ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_DIR"]) {
    await expect(clientConfigPath("opencode", { ...env, [key]: token }, fs)).rejects.toThrow("config override");
  }
  fs.seed(`${paths.opencode}c`, "// retained\n{}");
  for (const verb of ["install", "status", "remove"]) {
    const args = verb === "install" ? [verb, ...ADMIN] : [verb];
    const result = await invoke([...args, "--client", "opencode", "--json"], fs);
    expect(result.code).toBe(1); expect(result.out).toContain("JSONC"); expect(result.runner.calls).toEqual([]);
  }
  expect(fs.atomicWrites).toEqual([]);
  for (const client of ["manual", "claude-desktop"]) expect((await invoke(["remove", "--client", client, "--json"])).code).toBe(2);
  expect((await invoke(["list", "--client", "bad", "--json"])).doc.error).toContain("opencode, codex");
});

test.each(["opencode", "codex"] as const)("%s: private no-op, disabled status, and failing read/write diagnostics", async (client) => {
  const fs = new FakeFs();
  const content = mergeClientConfig(client, null, "foxden", url);
  fs.seed(paths[client], content, 0o644);
  await editClientConfig(fs, paths[client], client, "foxden", url, false);
  expect(fs.modeOf(paths[client])).toBe(0o600);
  expect(await editClientConfig(fs, paths[client], client, "foxden", url, false)).toBe(`unchanged in ${paths[client]}`);
  fs.seed(paths[client], client === "codex" ? `[mcp_servers.foxden]\nurl = "${url}"\nenabled = false\n` : `{"mcp":{"foxden":{"type":"remote","url":"${url}","enabled":false}}}`);
  expect((await invoke(["status", "--client", client, ...ADMIN, "--json"], fs)).doc.servers[0].state).toBe("missing");
  fs.seed(paths[client], "invalid");
  for (const args of [["status"], ["remove"], ["remove", "--all"]]) expect((await invoke([...args, "--client", client, "--json"], fs)).code).toBe(1);
  fs.seed(paths[client], content);
  fs.writeFileAtomic = async () => { throw new Error(token); };
  const failed = await invoke(["install", "--client", client, "--origin", "https://other-admin.example.com", "--json"], fs);
  expect(failed.code).toBe(1); expect(failed.out + failed.err).not.toContain(token);
});

test("Codex remove --all refuses foreign tables before touching an earlier managed entry", async () => {
  const fs = new FakeFs();
  const content = mergeClientConfig("codex", null, "foxden", url) + '[mcp_servers.pulse]\nurl = "https://pulse.example.com/api/mcp"\n';
  fs.seed(paths.codex, content);
  const result = await invoke(["remove", "--all", "--client", "codex", "--json"], fs);
  expect(result.code).toBe(1); expect(result.out).toContain("outside a foxden block");
  expect(await fs.readFile(paths.codex)).toBe(content); expect(fs.atomicWrites).toEqual([]);
});

test.each(["opencode", "codex", "cursor"] as const)("%s interactive: one address question, human drift/status/undo", async (client) => {
  const fs = new FakeFs();
  const result = await invoke(["--client", client], fs, { interactive: true, prompt: { async text() { return "https://admin.example.com"; } } });
  expect(result.code).toBe(0); expect(result.runner.calls).toEqual([]);
  expect(result.out).toContain({ opencode: "restart OpenCode", codex: "restart Codex", cursor: "restart Cursor" }[client]);
  expect(result.out).toContain(`Undo: foxden mcp remove --client ${client}`);
  const status = await invoke(["status", "--client", client, "--origin", "https://new.example.com"], fs);
  expect(status.out).toContain("URL drift"); expect(status.out).toContain(`--client ${client}`); expect(status.out).not.toContain("Claude");
  expect((await invoke(["remove", "--client", client], fs)).code).toBe(0);
  expect((await invoke(["remove", "nonsense", "--client", client, "--json"], fs)).code).toBe(2);
  expect((await invoke(["remove", "--all", "--client", client], fs)).code).toBe(0);
});

test.each(["opencode", "codex", "cursor", "claude-code"] as const)("%s: the no-verb command with --origin asks nothing and connects", async (client) => {
  const args = ["--client", client, ...ADMIN];
  const caps = resolveCapabilities({ argv: args, env, isTTY: true, stdinIsTTY: true, platform: "darwin" });
  const fs = new FakeFs();
  const runner = new FakeRunner([
    { match: ["claude", "mcp", "list", "--json"], result: { code: 0, stdout: "[]", stderr: "" } },
    { match: ["claude", "mcp", "add", "foxden", "-s", "user", "--transport", "http", url], result: { code: 0, stdout: "Added", stderr: "" } },
  ]);
  const probe = reachable();
  const result = await invoke(args, fs, {
    caps, interactive: undefined, runner,
    prompt: { async text() { throw new Error("--origin already supplies the public address"); } },
    probe,
  });
  expect(caps.interactive).toBe(true);
  expect(result.code).toBe(0);
  expect(probe.calls).toEqual([[url, 5000]]);
  expect(result.out).toContain("answers as an MCP server");
  if (client === "claude-code") {
    expect(runner.calls.map((c) => c.argv)).toEqual([
      ["claude", "mcp", "list", "--json"],
      ["claude", "mcp", "add", "foxden", "-s", "user", "--transport", "http", url],
    ]);
    // The one file it writes is Claude Code's settings, to allow the gateway's tools.
    const settings = "/home/test/.claude/settings.json";
    expect(fs.atomicWrites).toEqual([settings]);
    expect(JSON.parse(await fs.readFile(settings))).toEqual({ permissions: { allow: ["mcp__foxden__*"] } });
  } else {
    expect(runner.calls).toEqual([]);
    expect(fs.atomicWrites).toEqual([paths[client]]);
    expect(fs.modeOf(paths[client])).toBe(0o600);
    const config = await fs.readFile(paths[client]);
    if (client === "opencode") expect(JSON.parse(config).mcp.foxden).toEqual({ type: "remote", url });
    else expect(parse(client, config)).toEqual({ [serversKey[client]]: { foxden: { url } } });
  }
});

test.each(["add", "remove"])("a failed native %s says so, with the shape filter over what claude echoed", async (verb) => {
  const args = ["--client", "claude-code", ...ADMIN];
  const runner = new FakeRunner([
    { match: ["claude", "mcp", "list", "--json"], result: { code: 0, stdout: verb === "add" ? "[]" : JSON.stringify([{ name: "foxden", url: "https://old.example.com/api/suite/mcp" }]), stderr: "" } },
    { match: (argv) => argv[2] === verb, result: { code: 1, stdout: "", stderr: "Rejected Authorization: Bearer sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789" } },
  ]);
  const result = await invoke(args, new FakeFs(), {
    caps: resolveCapabilities({ argv: args, env, isTTY: true, platform: "darwin" }), interactive: undefined, runner,
    prompt: { async text() { throw new Error("Unexpected address prompt"); } },
  });
  expect(result.code).toBe(1);
  expect(result.out).toContain(`claude mcp ${verb} exited 1`);
  expect(result.out + result.err).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
});

test.each(["opencode", "codex", "cursor", "claude-code"] as const)("%s: --host reads Admin's origin from the box but status/install/remove use the LOCAL client", async (client) => {
  const local = new FakeFs(), box = new FakeFs();
  const localUrl = "https://local.example.com/api/suite/mcp";
  const boxUrl = "https://box.example.com/api/suite/mcp";
  box.seed("/opt/codefox-auth/.env", "APP_ORIGIN=https://box.example.com\n");
  if (client !== "claude-code") local.seed(paths[client], mergeClientConfig(client, null, "foxden", localUrl));
  const native = new FakeRunner([
    { match: (argv) => argv.join(" ") === "claude mcp list --json", result: { code: 0, stdout: JSON.stringify([{ name: "foxden", url: localUrl }]), stderr: "" } },
    { match: ["claude", "mcp", "remove", "foxden", "-s", "user"], result: ok() },
    { match: ["claude", "mcp", "add", "foxden", "-s", "user", "--transport", "http", boxUrl], result: ok() },
    { match: ["claude", "mcp", "remove", "foxden", "-s", "user"], result: ok() },
  ]);
  // Exercise defaults, not a shared deps.fs fake masking a wrong local/remote choice.
  const spies = [
    spyOn(RealFs.prototype, "assertSafeConfig").mockResolvedValue(undefined),
    spyOn(RealFs.prototype, "readFile").mockImplementation(local.readFile.bind(local)),
    spyOn(RealFs.prototype, "exists").mockImplementation(local.exists.bind(local)),
    spyOn(RealFs.prototype, "stat").mockImplementation(local.stat.bind(local)),
    spyOn(RealFs.prototype, "mkdir").mockImplementation(local.mkdir.bind(local)),
    spyOn(RealFs.prototype, "writeFileAtomic").mockImplementation(local.writeFileAtomic.bind(local)),
    spyOn(SshFs.prototype, "exists").mockImplementation(box.exists.bind(box)),
    spyOn(SshFs.prototype, "readFile").mockImplementation(box.readFile.bind(box)),
    spyOn(LocalRunner.prototype, "run").mockImplementation(native.run.bind(native)),
  ];
  const probe = reachable();
  const deps: Partial<McpDeps> = { fs: undefined, runner: undefined, probe };
  try {
    const status = await invoke(["status", "--host", "deploy@box.example.com", "--client", client, "--probe", "--json"], new FakeFs(), deps);
    expect(status.code).toBe(0);
    expect(status.doc.servers[0]).toMatchObject({ name: "foxden", state: "drift", url: localUrl, expected: boxUrl });
    expect(probe.calls).toEqual([[localUrl, 5000]]);
    const install = await invoke(["install", "--host", "deploy@box.example.com", "--client", client], new FakeFs(), deps);
    expect(install.code).toBe(0);
    expect(probe.calls[1]).toEqual([boxUrl, 5000]);
    expect((await invoke(["remove", "--host", "deploy@box.example.com", "--client", client], new FakeFs(), deps)).code).toBe(0);
    expect(box.atomicWrites).toEqual([]);
    expect(SshFs.prototype.readFile).toHaveBeenCalledWith("/opt/codefox-auth/.env");
    if (client === "claude-code") expect(native.calls.every((c) => c.argv[0] === "claude")).toBe(true);
    else { expect(native.calls).toEqual([]); expect(local.atomicWrites).toEqual([paths[client], paths[client]]); }
  } finally { for (const spy of spies) spy.mockRestore(); }
});

test("regular private files only: real temp filesystem symlinks, directory, permissions and foreign-owner seam", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "foxden-mcp-")));
  const fs = new RealFs(), path = join(dir, "config.json");
  try {
    await editClientConfig(fs, path, "opencode", "foxden", url, false);
    expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
    await symlink(path, join(dir, "link"));
    await symlink(join(dir, "missing"), join(dir, "dangling"));
    await mkdir(join(dir, "folder"));
    await symlink(join(dir, "folder"), join(dir, "linked-dir"));
    for (const target of ["link", "dangling", "folder", "linked-dir/config.json"]) await expect(fs.assertSafeConfig(join(dir, target))).rejects.toThrow("Unsafe");
    await chmod(path, 0o666);
    await expect(fs.assertSafeConfig(path)).rejects.toThrow("writable");
    await chmod(path, 0o600);
    const owner = process.getuid;
    if (owner) {
      process.getuid = () => owner() + 1;
      try { await expect(fs.assertSafeConfig(path)).rejects.toThrow("foreign"); } finally { process.getuid = owner; }
    }
    await writeFile(join(dir, "bad"), "not a directory");
    await expect(fs.assertSafeConfig(join(dir, "bad/config.json"))).rejects.toThrow();
    expect(await fs.readFile(path)).toContain(url);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Cursor keeps its other servers (stdio ones too) and per-entry settings, refuses a foxden stdio entry, and never moves credentials", () => {
  const stdio = { command: "npx", args: ["-y", "mcp-server"], env: { API_KEY: "${env:API_KEY}" } };
  const existing = JSON.stringify({ mcpServers: { local: stdio, other: { url: "https://other.example/mcp" } } });
  const merged = JSON.parse(mergeClientConfig("cursor", existing, "foxden", url));
  expect(merged).toEqual({ mcpServers: { local: stdio, other: { url: "https://other.example/mcp" }, foxden: { url } } });
  expect(merged.$schema).toBeUndefined();
  // A same-origin repoint keeps what the person added to the entry.
  const held = JSON.stringify({ mcpServers: { foxden: { url: "https://admin.example.com/old", headers: { "X-Custom": "keep" } } } });
  expect(JSON.parse(mergeClientConfig("cursor", held, "foxden", url)).mcpServers.foxden).toEqual({ url, headers: { "X-Custom": "keep" } });
  for (const auth of [{ headers: { Authorization: `Bearer ${token}` } }, { auth: { CLIENT_ID: "private-client", CLIENT_SECRET: token } }]) {
    const keyed = JSON.stringify({ mcpServers: { foxden: { url: "https://old.example.com/mcp", ...auth } } });
    expect(() => mergeClientConfig("cursor", keyed, "foxden", url)).toThrow("Refusing to move a Cursor entry");
    expect(JSON.parse(mergeClientConfig("cursor", keyed, "foxden", null)).mcpServers).toEqual({});
  }
  expect(() => mergeClientConfig("cursor", JSON.stringify({ mcpServers: { foxden: stdio } }), "foxden", url)).toThrow("not a url server");
  expect(JSON.parse(mergeClientConfig("cursor", null, "foxden", url))).toEqual({ mcpServers: { foxden: { url } } });
});

test("Cursor: dry run writes nothing, a no-op is a no-op, the file is 0600, and status reads ~/.cursor/mcp.json", async () => {
  const fs = new FakeFs();
  expect(await clientConfigPath("cursor", env, fs)).toBe(paths.cursor);
  await expect(clientConfigPath("cursor", {}, fs)).rejects.toThrow("absolute HOME");
  const dry = await invoke(["install", "--client", "cursor", ...ADMIN, "--dry-run", "--json"], fs);
  expect(dry.code).toBe(0);
  expect(dry.doc.servers[0].detail).toContain(`would write foxden in ${paths.cursor} (0600)`);
  expect(fs.atomicWrites).toEqual([]);
  expect(await fs.exists(paths.cursor)).toBe(false);
  const human = await invoke(["install", "--client", "cursor", ...ADMIN, "--no-verify"], fs);
  expect(human.code).toBe(0);
  expect(human.out).toContain("Next: restart Cursor; it asks you to sign in to foxden once");
  expect(human.out).toContain("Undo: foxden mcp remove --client cursor");
  expect(fs.modeOf(paths.cursor)).toBe(0o600);
  expect(JSON.parse(await fs.readFile(paths.cursor))).toEqual({ mcpServers: { foxden: { url } } });
  const again = await invoke(["install", "--client", "cursor", ...ADMIN, "--no-verify", "--json"], fs);
  expect(again.doc.servers[0].detail).toContain(`unchanged in ${paths.cursor}`);
  expect(fs.atomicWrites).toEqual([paths.cursor]);
  const status = await invoke(["status", "--client", "cursor", ...ADMIN], fs);
  expect(status.out).toContain("Cursor's view of the suite");
  expect(status.out).toContain("connected");
  expect(status.runner.calls).toEqual([]);
  const gone = await invoke(["remove", "--client", "cursor", "--json"], fs);
  expect(gone.doc).toMatchObject({ ok: true, client: "cursor", servers: [{ name: "foxden", detail: `removed from ${paths.cursor}` }] });
  expect(JSON.parse(await fs.readFile(paths.cursor))).toEqual({ mcpServers: {} });
});

