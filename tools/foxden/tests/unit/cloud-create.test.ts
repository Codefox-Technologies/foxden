/**
 * Renting one server and giving it back, end to end over fakes: the files
 * written (and their modes), Terraform's steps in order with the credential in
 * the environment only, the host key that travels in cloud-init and is
 * trusted before the first connection, the wait for cloud-init, the record at
 * every phase — and the resume that never buys a second server.
 */
import { describe, expect, test } from "bun:test";
import {
  bootProbeArgv,
  CloudError,
  createDisposition,
  createServer,
  destroyServer,
  fullDocument,
  tfvarsFor,
  type CloudDeps,
  type CreateRequest,
  type Progress,
} from "../../src/cloud/create.ts";
import { generateHostKey, generateOperatorKey, trustHostKey } from "../../src/cloud/host-key.ts";
import { digitalocean } from "../../src/cloud/providers/digitalocean.ts";
import { diskFor, estimate, formatUsd, namedType, pickType } from "../../src/cloud/size.ts";
import {
  isServerName,
  listServers,
  parseRecord,
  productsForHost,
  readServer,
  serverDir,
  writeServer,
  type CloudServer,
} from "../../src/cloud/workspace.ts";
import type { CommandRunner, RunOptions, RunResult } from "../../src/ports/runner.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { ok } from "../support/ops-box.ts";

const HOME = "/home/op";
const CLOUD = `${HOME}/.config/foxden/cloud`;
const KNOWN = `${HOME}/.ssh/known_hosts`;
const TOKEN = "dop_v1_SENTINEL00112233445566778899";
const HOST_PUB = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyPublicHalf host key";
const OP_PUB = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOperatorKey foxden box";

interface Call {
  argv: string[];
  opts: RunOptions;
}

/**
 * A machine with `tofu`, `ssh-keygen` and `ssh`: ssh-keygen writes its key pair
 * into the fake fs (as the real one writes the disk); Terraform answers per
 * step from `steps`; the boot probe fails `bootFailures` times first.
 */
function machine(fs: FakeFs, opts: { steps?: Partial<Record<string, RunResult & { chunks?: string[] }>>; bootFailures?: number } = {}) {
  const calls: Call[] = [];
  let boots = 0;
  const runner: CommandRunner = {
    async run(argv, o = {}) {
      calls.push({ argv, opts: o });
      if (argv[0] === "tofu" && argv[1] === "version") return { code: 0, stdout: '{"terraform_version":"1.10.3"}', stderr: "" };
      if (argv[0] === "terraform" && argv[1] === "version") return { code: 1, stdout: "", stderr: "" };
      if (argv[0] === "ssh-keygen" && argv.includes("-f")) {
        const path = argv[argv.indexOf("-f") + 1]!;
        if (argv.includes("-R")) return ok();
        const host = argv.includes("host key");
        fs.seed(path, "-----PRIVATE-----\n", 0o600);
        fs.seed(`${path}.pub`, `${host ? HOST_PUB : OP_PUB}\n`, 0o644);
        return ok();
      }
      if (argv[0] === "ssh") return ++boots > (opts.bootFailures ?? 0) ? ok() : { code: 255, stdout: "", stderr: "Connection refused" };
      if (argv[0] === "tofu") {
        const step = argv[2] === "plan" && argv[3] === "-destroy" ? "plan-destroy" : argv[2]!;
        const scripted = opts.steps?.[step];
        if (scripted?.chunks) for (const c of scripted.chunks) o.onOutput?.(c, "stdout");
        if (scripted) return scripted;
        if (step === "plan") return { code: 0, stdout: "Plan: 5 to add, 0 to change, 0 to destroy.", stderr: "" };
        if (step === "plan-destroy") return { code: 0, stdout: "Plan: 0 to add, 0 to change, 5 to destroy.", stderr: "" };
        if (step === "output") return { code: 0, stdout: JSON.stringify({ ipv4: { value: "203.0.113.7" }, server_id: { value: "4242" } }), stderr: "" };
        return ok();
      }
      throw new Error(`unexpected argv: ${argv.join(" ")}`);
    },
  };
  return { runner, calls, boots: () => boots };
}

function cloudDeps(fs: FakeFs, runner: CommandRunner, events: Progress[] = []): CloudDeps {
  let t = Date.parse("2026-10-02T10:00:00Z");
  return {
    runner,
    fs,
    env: { HOME },
    caps: { platform: "linux", arch: "x64" },
    cloudDir: CLOUD,
    knownHosts: KNOWN,
    now: () => new Date((t += 1000)),
    sleep: async () => undefined,
    progress: (e) => events.push(e),
    waits: { pollMs: 0, giveUpMs: 60_000 },
  };
}

const sized = pickType(digitalocean, { vcpu: 2, ramGb: 4, diskGb: 41 })!;

function request(extra: Partial<CreateRequest> = {}): CreateRequest {
  return {
    provider: digitalocean,
    name: "foxden-fennec",
    region: "fra1",
    sized,
    products: ["fennec"],
    sshKey: null,
    account: { credentials: { DIGITALOCEAN_TOKEN: TOKEN }, secretKeys: ["DIGITALOCEAN_TOKEN"], blank: [], tfVars: {} },
    ...extra,
  };
}

const explain = (output: string) => (/401/.test(output) ? "DigitalOcean did not accept the credentials." : null);

describe("server names and the record", () => {
  test("a name is one lowercase slug every cloud accepts — and never a path", () => {
    for (const ok of ["foxden-fennec", "abc", "a1-b2-c3"]) expect(isServerName(ok)).toBe(true);
    for (const bad of ["ab", "Foxden", "-x-", "x--y", "a/b", "..", "a.b", "1abc", "x".repeat(29), "abc-"]) expect(isServerName(bad)).toBe(false);
    expect(isServerName("x".repeat(28))).toBe(true);
    expect(() => serverDir(CLOUD, "../etc")).toThrow(/not a server name/);
  });

  test("a record round-trips; one that is not ours, or not whole, reads as nothing", () => {
    const record: CloudServer = {
      name: "foxden-fennec", provider: "digitalocean", region: "fra1", type: "s-2vcpu-4gb", diskGb: 80, products: ["fennec"],
      sshKey: "/k", status: "ready", ipv4: "203.0.113.7", serverId: "1", hostKeyPublic: HOST_PUB, estimateMonthlyUsd: 24,
      createdAt: "2026-10-02T00:00:00.000Z", updatedAt: "2026-10-02T00:00:00.000Z", error: "x",
    };
    expect(parseRecord(JSON.stringify(record))).toEqual(record);
    expect(parseRecord("not json")).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record, provider: "ovh" }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record, status: "melted" }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record, name: "../x" }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record, region: 7 }))).toBeNull();
    expect(parseRecord(JSON.stringify({ ...record, ipv4: "1.2.3.4\x1b]0;x\x07" }))?.ipv4).toBe("1.2.3.4");
  });

  test("records are written 0600 and listed by name, skipping what is not a server", async () => {
    const fs = new FakeFs();
    const base = parseRecord(JSON.stringify({ name: "foxden-b", provider: "hetzner", region: "fsn1", type: "cx32", sshKey: "/k", status: "ready" }))!;
    await writeServer(fs, CLOUD, base);
    await writeServer(fs, CLOUD, { ...base, name: "foxden-a" });
    fs.seed(`${CLOUD}/servers/Not_A_Name/server.json`, "{}");
    fs.seed(`${CLOUD}/servers/foxden-c/server.json`, "corrupt");
    expect(fs.modeOf(`${CLOUD}/servers/foxden-a/server.json`)).toBe(0o600);
    expect((await listServers(fs, CLOUD)).map((s) => s.name)).toEqual(["foxden-a", "foxden-b"]);
    expect(await readServer(fs, CLOUD, "foxden-z")).toBeNull();
    expect(await listServers(new FakeFs(), CLOUD)).toEqual([]);
  });
});

describe("productsForHost", () => {
  test("what a rented, running box was sized for — so init does not ask again; nothing for any other host", async () => {
    const fs = new FakeFs();
    const up = parseRecord(JSON.stringify({ name: "foxden-suite", provider: "hetzner", region: "fsn1", type: "cx42", sshKey: "/k", status: "ready", ipv4: "203.0.113.9", products: ["fennec", "management", "corsac"] }))!;
    await writeServer(fs, CLOUD, up);
    await writeServer(fs, CLOUD, { ...up, name: "foxden-old", ipv4: "203.0.113.10", status: "destroyed" });
    expect(await productsForHost(fs, CLOUD, "deploy@203.0.113.9")).toEqual(["fennec", "management", "corsac"]);
    expect(await productsForHost(fs, CLOUD, "deploy@203.0.113.10")).toEqual([]);
    expect(await productsForHost(fs, CLOUD, "root@203.0.113.9")).toEqual([]);
    expect(await productsForHost(new FakeFs(), CLOUD, "deploy@203.0.113.9")).toEqual([]);
  });

  test("with `since`, only a server rented from then on: one rented another day is a box like any other", async () => {
    const fs = new FakeFs();
    const up = parseRecord(JSON.stringify({ name: "foxden-fennec", provider: "hetzner", region: "nbg1", type: "cpx22", sshKey: "/k", status: "ready", ipv4: "203.0.113.9", products: ["fennec"], createdAt: "2026-10-02T10:00:00.000Z" }))!;
    await writeServer(fs, CLOUD, up);
    expect(await productsForHost(fs, CLOUD, "deploy@203.0.113.9", "2026-10-02T09:59:00.000Z")).toEqual(["fennec"]);
    expect(await productsForHost(fs, CLOUD, "deploy@203.0.113.9", "2026-10-03T00:00:00.000Z")).toEqual([]);
  });
});

describe("sizing a server", () => {
  test("the disk rented leaves the demand free after the OS and the filesystem's reserve", () => {
    expect(diskFor({ diskGb: 41 })).toBe(60);
    expect(diskFor({ diskGb: 103 })).toBe(120);
    expect(diskFor({ diskGb: 185 })).toBe(210);
    expect(diskFor({ diskGb: 10 }, 64)).toBe(64);
  });

  test("the cheapest type that covers it, the disk included or priced", () => {
    const provider = {
      types: [
        { name: "small", vcpu: 2, ramGb: 4, cpu: "shared" as const, includedDiskGb: 40, priceMonthlyUsd: 5 },
        { name: "mid", vcpu: 2, ramGb: 4, cpu: "shared" as const, includedDiskGb: 80, priceMonthlyUsd: 8 },
        { name: "big", vcpu: 8, ramGb: 32, cpu: "shared" as const, includedDiskGb: null, priceMonthlyUsd: 50 },
      ],
      pricing: { asOf: "2026-10-02", diskPerGbMonthUsd: 0.1, staticIpMonthlyUsd: 1 },
      minDiskGb: 20,
      regions: [
        { id: "cheap", label: "Cheap", continent: "europe" as const },
        { id: "dear", label: "Dear", continent: "asia" as const, priceFactor: 1.5 },
      ],
    };
    expect(pickType(provider, { vcpu: 2, ramGb: 4, diskGb: 41 })?.type.name).toBe("mid");
    expect(pickType(provider, { vcpu: 2, ramGb: 4, diskGb: 41 })?.estimateMonthlyUsd).toBe(9);
    const big = pickType(provider, { vcpu: 6, ramGb: 12, diskGb: 103 })!;
    expect(big.type.name).toBe("big");
    expect(big.diskGb).toBe(120);
    expect(big.estimateMonthlyUsd).toBe(estimate(provider, big.type, 120));
    expect(big.estimateMonthlyUsd).toBe(63);
    expect(pickType(provider, { vcpu: 64, ramGb: 4, diskGb: 1 })).toBeNull();
    expect(namedType(provider, "small", { diskGb: 41 })?.diskGb).toBe(40);
    expect(namedType(provider, "nope", { diskGb: 41 })).toBeNull();
  });

  test("a region's price factor moves the server and its disk, not the address; a type sold elsewhere is not offered", () => {
    const provider = {
      types: [
        { name: "eu-only", vcpu: 2, ramGb: 4, cpu: "shared" as const, includedDiskGb: 80, priceMonthlyUsd: 10, regions: ["cheap"] },
        { name: "everywhere", vcpu: 2, ramGb: 4, cpu: "shared" as const, includedDiskGb: null, priceMonthlyUsd: 20 },
      ],
      pricing: { asOf: "2026-10-02", diskPerGbMonthUsd: 0.1, staticIpMonthlyUsd: 1 },
      minDiskGb: 20,
      regions: [
        { id: "cheap", label: "Cheap", continent: "europe" as const },
        { id: "dear", label: "Dear", continent: "asia" as const, priceFactor: 1.5 },
      ],
    };
    const demand = { vcpu: 2, ramGb: 4, diskGb: 41 };
    expect(pickType(provider, demand, "cheap")).toMatchObject({ type: { name: "eu-only" }, estimateMonthlyUsd: 11 });
    // Not sold in "dear": the one that is, at 1.5 × (20 + 60 × 0.1) + 1.
    expect(pickType(provider, demand, "dear")).toMatchObject({ type: { name: "everywhere" }, estimateMonthlyUsd: 40 });
    // No region named: the cheapest anywhere — what a "from" price is.
    expect(pickType(provider, demand)?.type.name).toBe("eu-only");
    expect(namedType(provider, "eu-only", demand, "dear")).toBeNull();
    expect(namedType(provider, "eu-only", demand, "cheap")?.estimateMonthlyUsd).toBe(11);
  });

  test("a price is said as an estimate, in words a terminal without unicode can print", () => {
    expect(formatUsd(24)).toBe("about $24/month");
    expect(formatUsd(5.4)).toBe("about $5.40/month");
    expect(formatUsd(168.6)).toBe("about $169/month");
  });
});

describe("keys", () => {
  test("the host key is made here, read back, and its files removed", async () => {
    const fs = new FakeFs();
    const { runner, calls } = machine(fs);
    fs.seed("/d/host-ed25519", "stale");
    const key = await generateHostKey(runner, fs, "/d");
    expect(calls[0]!.argv).toEqual(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "host key", "-f", "/d/host-ed25519"]);
    expect(key.public).toBe(HOST_PUB);
    expect(await fs.exists("/d/host-ed25519")).toBe(false);
    expect(await fs.exists("/d/host-ed25519.pub")).toBe(false);
  });

  test("the operator's key for one server is ed25519 with no passphrase, named after it", async () => {
    const fs = new FakeFs();
    const { runner, calls } = machine(fs);
    await generateOperatorKey(runner, fs, "/d/id_ed25519", "box");
    expect(calls[0]!.argv).toEqual(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "foxden box", "-f", "/d/id_ed25519"]);
    expect(await fs.readFile("/d/id_ed25519.pub")).toContain(OP_PUB);
  });

  test("ssh-keygen failing is said, with its words", async () => {
    const runner: CommandRunner = { run: async () => ({ code: 1, stdout: "", stderr: "Saving key failed" }) };
    await expect(generateHostKey(runner, new FakeFs(), "/d")).rejects.toThrow(/Saving key failed/);
    await expect(generateOperatorKey(runner, new FakeFs(), "/d/k", "box")).rejects.toThrow(/Saving key failed/);
  });

  test("trusting replaces the address's old entry (ssh-keygen -R) and appends ours, 0600", async () => {
    const fs = new FakeFs();
    const { runner, calls } = machine(fs);
    await trustHostKey(runner, fs, KNOWN, "203.0.113.7", HOST_PUB);
    expect(calls).toHaveLength(0);
    expect(await fs.readFile(KNOWN)).toBe("203.0.113.7 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyPublicHalf\n");
    fs.seed(KNOWN, "other.example ssh-ed25519 AAAA", 0o644);
    await trustHostKey(runner, fs, KNOWN, "203.0.113.7", HOST_PUB);
    expect(calls[0]!.argv).toEqual(["ssh-keygen", "-R", "203.0.113.7", "-f", KNOWN]);
    expect(await fs.readFile(KNOWN)).toBe("other.example ssh-ed25519 AAAA\n203.0.113.7 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyPublicHalf\n");
    expect(fs.modeOf(KNOWN)).toBe(0o600);
  });

  test("only an ed25519 public key line is ever written", async () => {
    const fs = new FakeFs();
    await expect(trustHostKey(machine(fs).runner, fs, KNOWN, "1.2.3.4", "ssh-rsa AAAA")).rejects.toThrow(/ssh-ed25519/);
    await expect(trustHostKey(machine(fs).runner, fs, KNOWN, "1.2.3.4", "ssh-ed25519 AAAA\n1.2.3.5 ssh-ed25519 BBBB")).rejects.toThrow();
  });
});

describe("the document and its values", () => {
  test("the common six are declared beside the provider's own; user data is sensitive", () => {
    const doc = fullDocument(digitalocean) as { variable: Record<string, { type: string; sensitive?: boolean }> };
    expect(Object.keys(doc.variable).sort()).toEqual(["disk_gb", "instance_type", "name", "region", "ssh_public_key", "user_data"]);
    expect(doc.variable.user_data!.sensitive).toBe(true);
    expect(doc.variable.disk_gb!.type).toBe("number");
  });

  test("values: the six, then the account's non-secret ids — never one that would shadow the six", () => {
    const spec = { name: "b", region: "r", type: "t", diskGb: 60, sshPublicKey: OP_PUB, userData: "#cloud-config\n" };
    expect(tfvarsFor(spec, { project_id: "p1", name: "evil" })).toEqual({
      name: "b", region: "r", instance_type: "t", disk_gb: 60, ssh_public_key: OP_PUB, user_data: "#cloud-config\n", project_id: "p1",
    });
  });

  test("the boot probe is key-only, never prompts and never trusts a new host key", () => {
    expect(bootProbeArgv("/k", "203.0.113.7")).toEqual([
      "ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=10", "-i", "/k", "--", "deploy@203.0.113.7",
      "test -f /var/lib/cloud/instance/boot-finished",
    ]);
  });
});

describe("createDisposition", () => {
  const base = parseRecord(JSON.stringify({ name: "foxden-fennec", provider: "digitalocean", region: "fra1", type: sized.type.name, sshKey: "/k", status: "failed" }))!;
  const req = { provider: digitalocean, region: "fra1", sized, name: "foxden-fennec" };

  test("nothing there, or given back: a new one", () => {
    expect(createDisposition(null, req)).toEqual({ kind: "new" });
    expect(createDisposition({ ...base, status: "destroyed" }, req)).toEqual({ kind: "new" });
  });

  test("the same server stopped part way: resume it", () => {
    for (const status of ["failed", "creating", "booting"] as const) expect(createDisposition({ ...base, status }, req)).toEqual({ kind: "resume" });
  });

  test("the same server already up: nothing to do", () => {
    expect(createDisposition({ ...base, status: "ready" }, req)).toEqual({ kind: "exists" });
  });

  test("a different server under the name, or one being destroyed: refused, with why", () => {
    expect(createDisposition({ ...base, status: "ready", region: "nyc3" }, req)).toMatchObject({ kind: "refuse", why: expect.stringContaining("already exists") });
    expect(createDisposition({ ...base, region: "nyc3" }, req)).toMatchObject({ kind: "refuse", why: expect.stringContaining("stopped part way") });
    expect(createDisposition({ ...base, status: "destroying" }, req)).toMatchObject({ kind: "refuse", why: expect.stringContaining("was being destroyed") });
  });
});

describe("createServer", () => {
  test("rents it: files first, then init, plan, apply, output; trusted, then waited for", async () => {
    const fs = new FakeFs();
    const events: Progress[] = [];
    const m = machine(fs, {
      bootFailures: 2,
      steps: { apply: { ...ok(), chunks: ["digitalocean_ssh_key.this: Creation complete after 1s [id=1]\n", "digitalocean_droplet.this: Creation complete after 40s [id=4242]\n"] } },
    });
    const server = await createServer(request(), cloudDeps(fs, m.runner, events), explain);
    const dir = `${CLOUD}/servers/foxden-fennec`;

    expect(server).toMatchObject({ name: "foxden-fennec", status: "ready", ipv4: "203.0.113.7", serverId: "4242", sshKey: `${dir}/id_ed25519`, hostKeyPublic: HOST_PUB });
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.status).toBe("ready");

    // Every file the run wrote is private; the plan file (every value) is gone.
    for (const f of ["main.tf.json", "foxden.auto.tfvars.json", "server.json"]) expect(fs.modeOf(`${dir}/${f}`)).toBe(0o600);
    expect(fs.unlinked).toContain(`${dir}/foxden.tfplan`);
    // Plugins from the registry and nowhere else: no implied local mirror can stand in for one, unsigned.
    expect(await fs.readFile(`${CLOUD}/terraformrc`)).toContain("provider_installation {\n  direct {}\n}");

    // The values: the operator's key for the box, the host key travelling in cloud-init.
    const tfvars = JSON.parse(await fs.readFile(`${dir}/foxden.auto.tfvars.json`));
    expect(tfvars).toMatchObject({ name: "foxden-fennec", region: "fra1", instance_type: "s-2vcpu-4gb", disk_gb: 80, ssh_public_key: OP_PUB });
    expect(tfvars.user_data).toContain("#cloud-config");
    expect(tfvars.user_data).toContain(HOST_PUB);
    expect(JSON.parse(await fs.readFile(`${dir}/main.tf.json`)).resource.digitalocean_droplet).toBeDefined();

    // Terraform: the four steps in order, each in the server's directory, the token in env only.
    const tofu = m.calls.filter((c) => c.argv[0] === "tofu" && c.argv[1] !== "version");
    expect(tofu.map((c) => c.argv[2])).toEqual(["init", "plan", "apply", "output"]);
    for (const c of tofu) {
      expect(c.argv[1]).toBe(`-chdir=${dir}`);
      expect(c.opts.env?.DIGITALOCEAN_TOKEN).toBe(TOKEN);
    }
    for (const c of m.calls) expect(c.argv.join(" ")).not.toContain(TOKEN);

    // Trusted by the key it was made with, before the first ssh; then three probes, two refused.
    expect(await fs.readFile(KNOWN)).toBe("203.0.113.7 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyPublicHalf\n");
    expect(m.boots()).toBe(3);
    const firstSsh = m.calls.findIndex((c) => c.argv[0] === "ssh");
    const trusted = m.calls.findIndex((c) => c.argv[0] === "tofu" && c.argv[2] === "output");
    expect(firstSsh).toBeGreaterThan(trusted);

    // The ladder heard every rung start and finish, and each resource as it landed.
    expect(events.filter((e) => e.state === "done").map((e) => e.rung)).toEqual(["terraform", "plan", "apply", "boot"]);
    expect(events).toContainEqual({ rung: "plan", state: "done", text: "5 things to create" });
    expect(events).toContainEqual({ rung: "apply", state: "detail", text: "2 of 5: digitalocean_droplet.this" });
  });

  test("a cloud's first-boot commands ride in cloud-init as argv lists, after the user and the host key", async () => {
    const fs = new FakeFs();
    const withBoot = { ...digitalocean, bootCommands: [["iptables", "-I", "INPUT", "-p", "tcp", "--dport", "80", "-j", "ACCEPT"], ["netfilter-persistent", "save"]] };
    await createServer(request({ provider: withBoot }), cloudDeps(fs, machine(fs).runner), explain);
    const userData: string = JSON.parse(await fs.readFile(`${CLOUD}/servers/foxden-fennec/foxden.auto.tfvars.json`)).user_data;
    expect(userData).toContain('runcmd:\n  - ["iptables","-I","INPUT","-p","tcp","--dport","80","-j","ACCEPT"]\n  - ["netfilter-persistent","save"]');
    expect(userData.indexOf("runcmd:")).toBeGreaterThan(userData.indexOf("ssh_keys:"));
    // None asked for, none written.
    const plain = new FakeFs();
    await createServer(request(), cloudDeps(plain, machine(plain).runner), explain);
    expect(JSON.parse(await plain.readFile(`${CLOUD}/servers/foxden-fennec/foxden.auto.tfvars.json`)).user_data).not.toContain("runcmd");
  });

  test("the operator's own key, when named, is used and never regenerated", async () => {
    const fs = new FakeFs();
    fs.seed("/home/op/.ssh/mine.pub", "ssh-ed25519 AAAAmine me\n");
    const m = machine(fs);
    const server = await createServer(request({ sshKey: "/home/op/.ssh/mine" }), cloudDeps(fs, m.runner), explain);
    expect(server.sshKey).toBe("/home/op/.ssh/mine");
    expect(m.calls.some((c) => c.argv.includes("foxden foxden-fennec"))).toBe(false);
    expect(JSON.parse(await fs.readFile(`${CLOUD}/servers/foxden-fennec/foxden.auto.tfvars.json`)).ssh_public_key).toBe("ssh-ed25519 AAAAmine me");
  });

  test("a named key with no .pub is refused before anything is spent", async () => {
    const fs = new FakeFs();
    const m = machine(fs);
    const err = await createServer(request({ sshKey: "/home/op/.ssh/nope" }), cloudDeps(fs, m.runner), explain).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudError);
    expect((err as CloudError).exitCode).toBe(2);
    expect(m.calls.some((c) => c.argv[0] === "tofu" && c.argv[2] === "apply")).toBe(false);
  });

  test("a failure is recorded in words, and a re-run resumes on the same files — same host key, nothing bought twice", async () => {
    const fs = new FakeFs();
    const failing = machine(fs, { steps: { apply: { code: 1, stdout: "", stderr: "│ Error: POST https://api.digitalocean.com/v2/droplets: 401 Unable to authenticate you" } } });
    const err = await createServer(request(), cloudDeps(fs, failing.runner), explain).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudError);
    expect((err as CloudError).message).toBe("DigitalOcean did not accept the credentials.");
    expect((err as CloudError).detail).toContain("401");
    const failed = (await readServer(fs, CLOUD, "foxden-fennec"))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toBe("DigitalOcean did not accept the credentials.");
    const tfvarsBefore = await fs.readFile(`${CLOUD}/servers/foxden-fennec/foxden.auto.tfvars.json`);

    const retry = machine(fs);
    const server = await createServer(request(), cloudDeps(fs, retry.runner), explain);
    expect(server.status).toBe("ready");
    expect(server.error).toBeUndefined();
    expect(server.createdAt).toBe(failed.createdAt);
    // No new host key, no new operator key: the box Terraform finishes is the one the first run began.
    expect(retry.calls.some((c) => c.argv[0] === "ssh-keygen" && !c.argv.includes("-R"))).toBe(false);
    expect(await fs.readFile(`${CLOUD}/servers/foxden-fennec/foxden.auto.tfvars.json`)).toBe(tfvarsBefore);
  });

  test("already up with the same choices: returned as it is, nothing run", async () => {
    const fs = new FakeFs();
    await createServer(request(), cloudDeps(fs, machine(fs).runner), explain);
    const again = machine(fs);
    expect((await createServer(request(), cloudDeps(fs, again.runner), explain)).status).toBe("ready");
    expect(again.calls).toHaveLength(0);
  });

  test("a different server under a taken name is refused, exit 2, nothing run", async () => {
    const fs = new FakeFs();
    await createServer(request(), cloudDeps(fs, machine(fs).runner), explain);
    const again = machine(fs);
    const err = await createServer(request({ region: "nyc3" }), cloudDeps(fs, again.runner), explain).catch((e: unknown) => e);
    expect((err as CloudError).exitCode).toBe(2);
    expect((err as CloudError).message).toContain("already exists");
    expect(again.calls).toHaveLength(0);
  });

  test("no IPv4 in the outputs is a failure, not a box at an empty address", async () => {
    const fs = new FakeFs();
    const m = machine(fs, { steps: { output: { code: 0, stdout: JSON.stringify({ server_id: { value: "1" } }), stderr: "" } } });
    await expect(createServer(request(), cloudDeps(fs, m.runner), explain)).rejects.toThrow(/no IPv4/);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.status).toBe("failed");
  });

  test("a box that never finishes starting is given up on, and the record says so", async () => {
    const fs = new FakeFs();
    const m = machine(fs, { bootFailures: 1_000 });
    const deps = { ...cloudDeps(fs, m.runner), waits: { pollMs: 0, giveUpMs: 5_000 } };
    await expect(createServer(request(), deps, explain)).rejects.toThrow(/gave up waiting for 203\.0\.113\.7/);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.status).toBe("failed");
  });

  test("a probe that times out is a box still booting", async () => {
    const fs = new FakeFs();
    const m = machine(fs);
    let first = true;
    const runner: CommandRunner = {
      run: async (argv, o) => {
        if (argv[0] === "ssh" && first) {
          first = false;
          throw new Error("timed out");
        }
        return m.runner.run(argv, o);
      },
    };
    expect((await createServer(request(), cloudDeps(fs, runner), explain)).status).toBe("ready");
  });
});

describe("destroyServer", () => {
  test("destroys, forgets the address in known_hosts, and keeps the record as destroyed", async () => {
    const fs = new FakeFs();
    const up = await createServer(request(), cloudDeps(fs, machine(fs).runner), explain);
    fs.seed(KNOWN, "203.0.113.7 ssh-ed25519 AAAA\n", 0o600);
    const m = machine(fs, { steps: { apply: { ...ok(), chunks: ["digitalocean_droplet.this: Destruction complete after 20s\n"] } } });
    const events: Progress[] = [];
    const gone = await destroyServer({ provider: digitalocean, server: up, account: request().account }, cloudDeps(fs, m.runner, events), explain);
    expect(gone.status).toBe("destroyed");
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.status).toBe("destroyed");
    // Planned, read, then applied — and the plan file, every value in it, removed.
    const tofu = m.calls.filter((c) => c.argv[0] === "tofu" && c.argv[1] !== "version").map((c) => c.argv.slice(2, 4).join(" "));
    expect(tofu).toEqual(["init -input=false", "plan -destroy", "apply -input=false"]);
    expect(m.calls.find((c) => c.argv.includes("-destroy"))!.opts.env?.DIGITALOCEAN_TOKEN).toBe(TOKEN);
    expect(fs.unlinked).toContain(`${CLOUD}/servers/foxden-fennec/foxden.tfplan`);
    expect(m.calls.some((c) => c.argv.join(" ") === `ssh-keygen -R 203.0.113.7 -f ${KNOWN}`)).toBe(true);
    expect(events).toContainEqual({ rung: "apply", state: "detail", text: "1 removed: digitalocean_droplet.this" });
  });

  test("a failed destroy stays `destroying`, so a create cannot resume it back", async () => {
    const fs = new FakeFs();
    const up = await createServer(request(), cloudDeps(fs, machine(fs).runner), explain);
    const m = machine(fs, { steps: { apply: { code: 1, stdout: "", stderr: "Error: 401 Unauthorized" } } });
    await expect(destroyServer({ provider: digitalocean, server: up, account: request().account }, cloudDeps(fs, m.runner), explain)).rejects.toThrow(CloudError);
    const after = (await readServer(fs, CLOUD, "foxden-fennec"))!;
    expect(after.status).toBe("destroying");
    expect(after.error).toBe("DigitalOcean did not accept the credentials.");
    expect(createDisposition(after, { provider: digitalocean, region: "fra1", sized, name: "foxden-fennec" }).kind).toBe("refuse");
  });
});

describe("the account behind it: never a second server, never a server forgotten while it bills", () => {
  const DIR = `${CLOUD}/servers/foxden-fennec`;
  /** Terraform's own record: `made` things exist (as far as the last run knew). */
  function stateWith(fs: FakeFs, made: number): void {
    const resources = Array.from({ length: made }, (_, i) => ({ mode: "managed", type: `digitalocean_thing_${i}`, name: "this", instances: [{}] }));
    fs.seed(`${DIR}/terraform.tfstate`, JSON.stringify({ version: 4, resources: [{ mode: "data", type: "digitalocean_account", name: "this", instances: [{}] }, ...resources] }), 0o600);
  }
  async function upServer(fs: FakeFs): Promise<CloudServer> {
    const up = await createServer(request(), cloudDeps(fs, machine(fs).runner), explain);
    stateWith(fs, 4);
    fs.seed(KNOWN, "203.0.113.7 ssh-ed25519 AAAA\n", 0o600);
    return up;
  }

  test("destroy: credentials that find none of it (another account's) are refused — nothing removed, nothing forgotten", async () => {
    const fs = new FakeFs();
    const up = await upServer(fs);
    const m = machine(fs, { steps: { "plan-destroy": { code: 0, stdout: "No changes. No objects need to be destroyed.", stderr: "" } } });
    const err = await destroyServer({ provider: digitalocean, server: up, account: request().account }, cloudDeps(fs, m.runner), explain).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudError);
    expect((err as CloudError).exitCode).toBe(2);
    expect((err as CloudError).message).toContain("finds none of the 4 things foxden made for foxden-fennec");
    expect(m.calls.some((c) => c.argv[0] === "tofu" && c.argv[2] === "apply")).toBe(false);
    expect(m.calls.some((c) => c.argv[0] === "ssh-keygen" && c.argv.includes("-R"))).toBe(false);
    // Still up, as far as foxden knows: it is, in the account it was rented in.
    expect((await readServer(fs, CLOUD, "foxden-fennec"))).toMatchObject({ status: "ready" });
    expect(fs.unlinked).toContain(`${DIR}/foxden.tfplan`);
  });

  test("destroy --forget: the person says it was deleted by hand, and it is forgotten", async () => {
    const fs = new FakeFs();
    const up = await upServer(fs);
    const m = machine(fs, { steps: { "plan-destroy": { code: 0, stdout: "No changes. No objects need to be destroyed.", stderr: "" } } });
    const gone = await destroyServer({ provider: digitalocean, server: up, account: request().account, forget: true }, cloudDeps(fs, m.runner), explain);
    expect(gone.status).toBe("destroyed");
  });

  test("destroy that fails before Terraform removes anything leaves the record as it was", async () => {
    const fs = new FakeFs();
    const up = await upServer(fs);
    const m = machine(fs, { steps: { init: { code: 1, stdout: "", stderr: "Error: Failed to query available provider packages" } } });
    await expect(destroyServer({ provider: digitalocean, server: up, account: request().account }, cloudDeps(fs, m.runner), explain)).rejects.toThrow(CloudError);
    const after = (await readServer(fs, CLOUD, "foxden-fennec"))!;
    expect(after.status).toBe("ready");
    expect(after.error).toBeUndefined();
  });

  test("a resume that cannot see what the last run made is refused before a second server is bought", async () => {
    const fs = new FakeFs();
    // Made, then given up on while it booted: a server stands behind the record.
    await createServer(request(), cloudDeps(fs, machine(fs, { bootFailures: 1_000 }).runner), explain).catch(() => undefined);
    stateWith(fs, 4);
    // These credentials see nothing of it: Terraform would make all four again.
    const m = machine(fs, { steps: { plan: { code: 0, stdout: "Plan: 4 to add, 0 to change, 0 to destroy.", stderr: "" } } });
    const err = await createServer(request(), cloudDeps(fs, m.runner), explain).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CloudError);
    expect((err as CloudError).exitCode).toBe(2);
    expect((err as CloudError).message).toContain("cannot find 4 of the 4 things foxden made for foxden-fennec");
    expect(m.calls.some((c) => c.argv[0] === "tofu" && c.argv[2] === "apply")).toBe(false);
    expect(fs.unlinked).toContain(`${DIR}/foxden.tfplan`);
  });

  test("a resume that sees what it made goes on, making only what is missing", async () => {
    const fs = new FakeFs();
    await createServer(request(), cloudDeps(fs, machine(fs, { steps: { apply: { code: 1, stdout: "", stderr: "Error: 500" } } }).runner), explain).catch(() => undefined);
    stateWith(fs, 2);
    const m = machine(fs, { steps: { plan: { code: 0, stdout: "Plan: 2 to add, 0 to change, 0 to destroy.", stderr: "" } } });
    expect((await createServer(request(), cloudDeps(fs, m.runner), explain)).status).toBe("ready");
  });

  test("a plan that fails leaves no plan file behind: it would hold every value, the host key among them", async () => {
    const fs = new FakeFs();
    const m = machine(fs, { steps: { plan: { code: 1, stdout: "", stderr: "Error: 401 Unable to authenticate you" } } });
    await createServer(request(), cloudDeps(fs, m.runner), explain).catch(() => undefined);
    expect(fs.unlinked).toContain(`${DIR}/foxden.tfplan`);
  });

  test("a resume takes the account's ids afresh — a corrected project reaches the document — and keeps the host key", async () => {
    const fs = new FakeFs();
    const wrong = { ...request().account, tfVars: { project_id: "wrong-project" } };
    await createServer(request({ account: wrong }), cloudDeps(fs, machine(fs, { steps: { plan: { code: 1, stdout: "", stderr: "Error: 403" } } }).runner), explain).catch(() => undefined);
    const before = JSON.parse(await fs.readFile(`${DIR}/foxden.auto.tfvars.json`));
    expect(before.project_id).toBe("wrong-project");
    await createServer(request({ account: { ...wrong, tfVars: { project_id: "right-project" } } }), cloudDeps(fs, machine(fs).runner), explain);
    const after = JSON.parse(await fs.readFile(`${DIR}/foxden.auto.tfvars.json`));
    expect(after).toEqual({ ...before, project_id: "right-project" });
  });
});

describe("the key the box trusts", () => {
  const DIR = `${CLOUD}/servers/foxden-fennec`;

  test("a resume keeps the key it began with; another --ssh-key is refused, not silently ignored", async () => {
    const fs = new FakeFs();
    fs.seed("/home/op/.ssh/work.pub", "ssh-ed25519 AAAAwork me\n");
    fs.seed("/home/op/.ssh/other.pub", "ssh-ed25519 AAAAother me\n");
    await createServer(request({ sshKey: "/home/op/.ssh/work" }), cloudDeps(fs, machine(fs, { steps: { apply: { code: 1, stdout: "", stderr: "Error: 500" } } }).runner), explain).catch(() => undefined);
    const err = await createServer(request({ sshKey: "/home/op/.ssh/other" }), cloudDeps(fs, machine(fs).runner), explain).catch((e: unknown) => e);
    expect((err as CloudError).message).toContain("was started with the key /home/op/.ssh/work");
    expect((await createServer(request(), cloudDeps(fs, machine(fs).runner), explain)).sshKey).toBe("/home/op/.ssh/work");
  });

  test("a new server under a given-back name takes this request's key, not the old record's", async () => {
    const fs = new FakeFs();
    fs.seed("/home/op/.ssh/old.pub", "ssh-ed25519 AAAAold me\n");
    fs.seed("/home/op/.ssh/new.pub", "ssh-ed25519 AAAAnew me\n");
    const first = await createServer(request({ sshKey: "/home/op/.ssh/old" }), cloudDeps(fs, machine(fs).runner), explain);
    await destroyServer({ provider: digitalocean, server: first, account: request().account }, cloudDeps(fs, machine(fs).runner), explain);
    expect((await createServer(request({ sshKey: "/home/op/.ssh/new" }), cloudDeps(fs, machine(fs).runner), explain)).sshKey).toBe("/home/op/.ssh/new");
    await destroyServer({ provider: digitalocean, server: (await readServer(fs, CLOUD, "foxden-fennec"))!, account: request().account }, cloudDeps(fs, machine(fs).runner), explain);
    // And with none named, a key made for it alone — never the operator's from last time.
    expect((await createServer(request(), cloudDeps(fs, machine(fs).runner), explain)).sshKey).toBe(`${DIR}/id_ed25519`);
  });

  test("an operator's key whose .pub has gone is refused — never deleted and made again in its place", async () => {
    const fs = new FakeFs();
    fs.seed("/home/op/.ssh/work", "PRIVATE-OPERATOR-KEY", 0o600);
    fs.seed("/home/op/.ssh/work.pub", "ssh-ed25519 AAAAwork me\n");
    await createServer(request({ sshKey: "/home/op/.ssh/work" }), cloudDeps(fs, machine(fs, { steps: { apply: { code: 1, stdout: "", stderr: "Error: 500" } } }).runner), explain).catch(() => undefined);
    await fs.unlink("/home/op/.ssh/work.pub");
    fs.unlinked.length = 0;
    const m = machine(fs);
    const err = await createServer(request(), cloudDeps(fs, m.runner), explain).catch((e: unknown) => e);
    expect((err as CloudError).message).toContain("no public key at /home/op/.ssh/work.pub");
    expect(await fs.readFile("/home/op/.ssh/work")).toBe("PRIVATE-OPERATOR-KEY");
    expect(fs.unlinked).not.toContain("/home/op/.ssh/work");
    expect(m.calls.some((c) => c.argv[0] === "ssh-keygen" && c.argv.includes("/home/op/.ssh/work"))).toBe(false);
  });
});
