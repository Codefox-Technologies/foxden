/**
 * `foxden cloud` as a person and a script meet it: the wizard's questions in
 * order (and nothing asked that a flag answered), every refusal with its exit
 * code and its `→` line, the one confirm before money is spent and the typed
 * name before a server is deleted, the box saved after, and `--json` as one
 * document every time.
 */
import "../support/pin-terminal.ts";
import { describe, expect, test } from "bun:test";
import { addressMode, run } from "../../src/commands/cloud.ts";
import { digitalocean } from "../../src/cloud/providers/digitalocean.ts";
import { listServers, readServer, writeServer } from "../../src/cloud/workspace.ts";
import { readBoxes, saveBox } from "../../src/connection.ts";
import type { CommandRunner, RunOptions } from "../../src/ports/runner.ts";
import { scriptedAsk } from "../../src/term/ask.ts";
import { fakeHosted, ISSUER, resolvingTo, SECRET } from "../support/fake-hosted.ts";
import { FakeFs } from "../support/fake-runner.ts";
import { CLOUD, cloud, HOME, machine, OFF, pipe, record, tty } from "../support/cloud-harness.ts";

// A test run is not Codefox's release build, so it names its console (FL-33).
const ENV = { HOME, FOXDEN_ISSUER: "https://admin.test" };
const TOKEN = "dop_v1_SENTINEL00112233445566778899";

/** The rent every older case is about, with the address its words were written for: the own-domain end screen. */
const CREATE = ["create", "--provider", "digitalocean", "--region", "fra1", "--products", "fennec", "--address", "own"];

describe("create, from a script", () => {
  test("nothing said: every missing piece in one refusal, nothing run", async () => {
    const m = machine(new FakeFs());
    const got = await cloud(["create", "--json"], { runner: m.runner, fs: new FakeFs() });
    expect(got.code).toBe(2);
    const error = got.doc!.error as string;
    expect(error).toContain("--products");
    expect(error).toContain("--provider");
    expect(m.calls).toHaveLength(0);
  });

  test("options alone mean create", async () => {
    const got = await cloud(["--provider", "digitalocean", "--json"], { fs: new FakeFs() });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("--region");
  });

  test("a wrong region, an unknown cloud, a type too small: each named, nothing rented", async () => {
    const region = await cloud(["create", "--provider", "digitalocean", "--region", "mars1", "--products", "fennec", "--json"], { fs: new FakeFs() });
    expect(region.code).toBe(2);
    expect(region.doc?.error).toContain('no region "mars1"');
    expect((await cloud(["create", "--provider", "ovh", "--json"], { fs: new FakeFs() })).doc?.error).toContain('no cloud called "ovh"');
    const small = await cloud([...CREATE.slice(0, 5), "--products", "fennec,corsac", "--type", "s-2vcpu-4gb", "--json"], { fs: new FakeFs() });
    expect(small.code).toBe(2);
    expect(small.doc?.error).toContain("smaller than");
    expect(small.doc?.rented).toBe(false);
  });

  test("Arctic named onto a burstable type is refused with the reason, nothing rented", async () => {
    const got = await cloud(["create", "--provider", "aws", "--region", "eu-central-1", "--products", "arctic", "--type", "t3a.large", "--address", "own", "--json"], { fs: new FakeFs() });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("t3a.large is burstable");
    expect(got.doc?.rented).toBe(false);
  });

  test("Arctic and shared products have one reviewable rental plan", async () => {
    const fs = new FakeFs();
    const m = machine(fs);
    const got = await cloud([...CREATE.slice(0, 5), "--products", "arctic,fennec", "--address", "own", "--dry-run", "--json"], { fs, runner: m.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ dryRun: true, plan: { name: "foxden-suite" } });
    expect(fs.atomicWrites).toEqual([]);
  });

  test("no credential: named by its variable, with where to get it", async () => {
    const got = await cloud([...CREATE, "--json"], { fs: new FakeFs() });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("DIGITALOCEAN_TOKEN");
    expect(got.doc?.hints).toEqual(expect.arrayContaining([expect.stringContaining("foxden cloud providers digitalocean")]));
  });

  test("everything said but consent: refused at 2 with the plan, nothing run", async () => {
    const fs = new FakeFs();
    const m = machine(fs);
    const got = await cloud([...CREATE, "--json"], { fs, runner: m.runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN } });
    expect(got.code).toBe(2);
    expect(got.doc).toMatchObject({ ok: false, needsConfirmation: true, plan: { provider: "digitalocean", type: "s-2vcpu-4gb", estimateMonthlyUsd: 24 } });
    expect(m.calls).toHaveLength(0);
  });

  test("--dry-run: the plan and what credentials it would ask for; nothing written or run", async () => {
    const fs = new FakeFs();
    const m = machine(fs);
    const got = await cloud([...CREATE, "--dry-run", "--json"], { fs, runner: m.runner });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ dryRun: true, plan: { name: "foxden-fennec", region: "fra1", diskGb: 80 }, missingCredentials: ["DIGITALOCEAN_TOKEN"] });
    expect(m.calls).toHaveLength(0);
    expect(fs.atomicWrites).toEqual([]);
    const human = await cloud([...CREATE, "--dry-run"], { fs, runner: m.runner });
    expect(human.err).toContain("dry run; nothing was rented");
    expect(human.err).toContain("would ask for DIGITALOCEAN_TOKEN");
  });

  test("offline: refused before anything, exit 3", async () => {
    const got = await cloud([...CREATE, "--json"], { fs: new FakeFs(), env: { ...ENV, FOXDEN_OFFLINE: "1" } });
    expect(got.code).toBe(3);
    expect(got.doc?.error).toContain("offline");
  });

  test("--yes rents it, saves it as the active box, and says what is next", async () => {
    const fs = new FakeFs();
    const m = machine(fs);
    const got = await cloud([...CREATE, "--yes", "--json"], { fs, runner: m.runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, caps: pipe("--yes", "--json") });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ rented: true, connected: true, box: "foxden-fennec", host: "deploy@203.0.113.7" });
    const boxes = await readBoxes(fs, ENV, pipe());
    expect(boxes.active).toBe("foxden-fennec");
    expect(boxes.boxes[0]).toMatchObject({ host: "deploy@203.0.113.7", identity: `${CLOUD}/servers/foxden-fennec/id_ed25519` });
    for (const c of m.calls) expect(c.argv.join(" ")).not.toContain(TOKEN);
    // Nothing was typed, so nothing was saved.
    expect(await fs.exists(`${CLOUD}/credentials/digitalocean.env`)).toBe(false);

    const human = await cloud([...CREATE, "--name", "foxden-two", "--yes", "--no-connect"], { fs, runner: machine(fs).runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, caps: pipe("--yes") });
    expect(human.code).toBe(0);
    expect(human.err).toContain("Rented foxden-two at 203.0.113.7");
    // Not saved as the box: the hint says which box, or init would install on whatever box is saved.
    expect(human.err).toContain(`→ foxden init --host deploy@203.0.113.7 --identity ${CLOUD}/servers/foxden-two/id_ed25519 --products fennec`);
    expect(human.err).not.toContain("Saved as");
    expect((await readBoxes(fs, ENV, pipe())).boxes.map((b) => b.name)).toEqual(["foxden-fennec"]);
  });

  test("a credentials file: used, and refused when others can change it", async () => {
    const fs = new FakeFs();
    fs.seed("/home/op/do.env", `DIGITALOCEAN_TOKEN=${TOKEN}\n`, 0o600);
    const ok = await cloud([...CREATE, "--credentials-file", "~/do.env", "--dry-run", "--json"], { fs });
    expect(ok.doc).toMatchObject({ dryRun: true, missingCredentials: [] });
    fs.seed("/home/op/do.env", `DIGITALOCEAN_TOKEN=${TOKEN}\n`, 0o666);
    const bad = await cloud([...CREATE, "--credentials-file", "/home/op/do.env", "--yes", "--json"], { fs, caps: pipe("--yes", "--json") });
    expect(bad.code).toBe(2);
    expect(bad.doc?.error).toContain("can be changed by other users");
    // The fix is a → line, so a script reading `hints` gets it too.
    expect(bad.doc?.hints).toContain("chmod 600 /home/op/do.env   let only you change it");
    const missing = await cloud([...CREATE, "--credentials-file", "/nope.env", "--yes", "--json"], { fs, caps: pipe("--yes", "--json") });
    expect(missing.doc?.error).toContain('no credentials file at "/nope.env"');
  });

  test("a failed run: the card names the step, says what the cloud said, and how to go on", async () => {
    const fs = new FakeFs();
    const got = await cloud([...CREATE, "--yes", "--json"], { fs, runner: machine(fs, { applyFails: true }).runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, caps: pipe("--yes", "--json") });
    expect(got.code).toBe(1);
    expect(got.doc).toMatchObject({ ok: false, rented: false, server: { status: "failed" } });
    expect(got.doc?.error).toContain("did not accept the credentials");
    expect(got.doc?.hints).toEqual(expect.arrayContaining([expect.stringContaining("foxden cloud create --name foxden-fennec"), expect.stringContaining("foxden cloud destroy foxden-fennec")]));
    expect((await readBoxes(fs, ENV, pipe())).boxes).toEqual([]);
  });

  test("no ssh-keygen on this machine: exit 3, and what to install", async () => {
    const fs = new FakeFs();
    const got = await cloud([...CREATE, "--yes", "--json"], { fs, runner: machine(fs, { noSshKeygen: true }).runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, caps: pipe("--yes", "--json") });
    expect(got.code).toBe(3);
    expect(got.doc?.error).toContain("ssh-keygen is not installed on this machine");
  });
});

describe("create, the rest of what a script can get wrong", () => {
  test("an unknown type, a tier no product has, a name no cloud takes, a key with no .pub: all at once", async () => {
    const got = await cloud(
      ["create", "--provider", "digitalocean", "--region", "fra1", "--products", "fennec", "--type", "huge-1", "--tier", "galactic", "--name", "Bad_Name", "--ssh-key", "/home/op/.ssh/none", "--json"],
      { fs: new FakeFs(), env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN } },
    );
    expect(got.code).toBe(2);
    const error = got.doc!.error as string;
    expect(error).toContain("things to settle first");
    expect(error).toContain('no server type "huge-1"');
    expect(error).toContain('--tier "galactic"');
    expect(error).toContain('--name "Bad_Name" must be 3-28');
    expect(error).toContain('no public key at "/home/op/.ssh/none.pub"');
  });

  test("an --ssh-key that is neither ed25519 nor RSA is refused before plan: AWS and Azure would refuse it at apply", async () => {
    const fs = new FakeFs();
    fs.seed("/home/op/.ssh/id_ecdsa.pub", "ecdsa-sha2-nistp256 AAAAE2VjZHNh op@laptop\n");
    fs.seed("/home/op/.ssh/id_rsa.pub", "ssh-rsa AAAAB3NzaC1yc2E op@laptop\n");
    const ecdsa = await cloud([...CREATE, "--ssh-key", "~/.ssh/id_ecdsa", "--dry-run", "--json"], { fs, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN } });
    expect(ecdsa.code).toBe(2);
    expect(ecdsa.doc?.error).toContain('"/home/op/.ssh/id_ecdsa.pub" is not one ssh-ed25519 or ssh-rsa key');
    expect(ecdsa.doc?.error).toContain("leave --ssh-key out");
    const rsa = await cloud([...CREATE, "--ssh-key", "~/.ssh/id_rsa", "--dry-run", "--json"], { fs, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN } });
    expect(rsa.code).toBe(0);
  });

  test("a sign-in foxden hands over blanks the shell's rival variables, secret or not; the shell's own leaves them", async () => {
    const ocid = (kind: string) => `ocid1.${kind}.oc1..aaaaaaaa${"fake".repeat(13)}`;
    const signIn = [
      `OCI_TENANCY_OCID=${ocid("tenancy")}`,
      `OCI_USER_OCID=${ocid("user")}`,
      "OCI_FINGERPRINT=12:34:56:78:90:ab:cd:ef:12:34:56:78:90:ab:cd:ef",
      "OCI_PRIVATE_KEY_PATH=/home/op/.oci/foxden.pem",
      `OCI_COMPARTMENT_OCID=${ocid("tenancy")}`,
    ];
    const ORACLE = ["create", "--provider", "oracle", "--region", "eu-frankfurt-1", "--products", "fennec", "--address", "own", "--yes", "--json"];
    const planEnv = async (env: Record<string, string>, file: string | null) => {
      const fs = new FakeFs();
      if (file !== null) fs.seed("/home/op/oci.env", file, 0o600);
      const { runner, calls } = machine(fs);
      const args = file === null ? ORACLE : [...ORACLE, "--credentials-file", "/home/op/oci.env"];
      const got = await cloud(args, { fs, runner, env: { ...ENV, ...env }, caps: pipe(...args) });
      expect(got.code).toBe(0);
      return calls.find((c) => c.argv[0] === "tofu" && c.argv[2] === "plan")!.opts.env!;
    };
    const filed = await planEnv({ OCI_AUTH: "InstancePrincipal" }, `${signIn.join("\n")}\n`);
    expect(filed.OCI_AUTH).toBe("");
    expect(filed.OCI_PRIVATE_KEY).toBe("");
    const shell = await planEnv({ OCI_AUTH: "InstancePrincipal", ...Object.fromEntries(signIn.map((l) => l.split("="))) }, null);
    expect(shell.OCI_AUTH).toBeUndefined();
  });

  test("--type alone sizes it, with no products — and a name that says so", async () => {
    const got = await cloud(["create", "--provider", "digitalocean", "--region", "fra1", "--type", "s-4vcpu-8gb", "--dry-run", "--json"], { fs: new FakeFs() });
    expect(got.doc).toMatchObject({ dryRun: true, plan: { type: "s-4vcpu-8gb", products: [], name: "foxden-server" } });
  });

  test("Arctic's fleet tier sizes for four bots", async () => {
    const base = await cloud(["create", "--provider", "digitalocean", "--region", "fra1", "--products", "arctic", "--dry-run", "--json"], { fs: new FakeFs() });
    const fleet = await cloud(["create", "--provider", "digitalocean", "--region", "fra1", "--products", "arctic", "--tier", "fleet", "--dry-run", "--json"], { fs: new FakeFs() });
    expect((base.doc!.plan as { vcpu: number }).vcpu).toBe(2);
    expect((fleet.doc!.plan as { vcpu: number }).vcpu).toBeGreaterThanOrEqual(6);
  });

  test("a selection too big for one of this cloud's servers names the clouds that have one", async () => {
    const got = await cloud(["create", "--provider", "digitalocean", "--region", "fra1", "--products", "fennec,corsac,pampas,culpeo", "--dry-run", "--json"], { fs: new FakeFs() });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toMatch(/no single server big enough .* in fra1; .*have one/);
  });

  test("a credentials file others can read is used, with a warning to chmod it", async () => {
    const fs = new FakeFs();
    fs.seed("/home/op/do.env", `DIGITALOCEAN_TOKEN=${TOKEN}\n`, 0o644);
    const got = await cloud([...CREATE, "--credentials-file", "/home/op/do.env", "--dry-run"], { fs });
    expect(got.code).toBe(0);
    expect(got.err).toContain("other users can read it.\n  → chmod 600 /home/op/do.env   let only you read it");
    expect(got.err).not.toContain(TOKEN);
  });

  test("a word after a verb that takes none is refused", async () => {
    expect((await cloud(["create", "now", "--json"], { fs: new FakeFs() })).doc?.error).toContain('unexpected extra argument "now"');
  });
});

describe("destroy", () => {
  async function upServer(fs: FakeFs): Promise<void> {
    await writeServer(fs, CLOUD, record());
    fs.seed(`${CLOUD}/servers/foxden-fennec/id_ed25519`, "PRIVATE", 0o600);
    fs.seed(`${CLOUD}/servers/foxden-fennec/id_ed25519.pub`, "ssh-ed25519 AAAAop");
    await saveBox(fs, ENV, { host: "deploy@203.0.113.7", identity: `${CLOUD}/servers/foxden-fennec/id_ed25519`, name: "foxden-fennec", connectedAt: "2026-10-02T10:00:00Z" }, pipe());
  }

  test("off a terminal without --yes: refused at 2, nothing run", async () => {
    const fs = new FakeFs();
    await upServer(fs);
    const m = machine(fs);
    const got = await cloud(["destroy", "foxden-fennec", "--json"], { fs, runner: m.runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN } });
    expect(got.code).toBe(2);
    expect(got.doc).toMatchObject({ needsConfirmation: true });
    expect(m.calls).toHaveLength(0);
  });

  test("--yes: given back, its box forgotten, its own key removed", async () => {
    const fs = new FakeFs();
    await upServer(fs);
    const m = machine(fs);
    const got = await cloud(["destroy", "foxden-fennec", "--yes", "--json"], { fs, runner: m.runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, caps: pipe("--yes", "--json") });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ destroyed: true, forgotBox: true, server: { status: "destroyed" } });
    expect((await readBoxes(fs, ENV, pipe())).boxes).toEqual([]);
    expect(await fs.exists(`${CLOUD}/servers/foxden-fennec/id_ed25519`)).toBe(false);
    expect(m.calls.filter((c) => c.argv[0] === "tofu" && c.argv[1] !== "version").map((c) => c.argv.slice(2, 4).join(" "))).toEqual(["init -input=false", "plan -destroy", "apply -input=false"]);
    // Again: nothing to do.
    const again = await cloud(["destroy", "foxden-fennec", "--yes", "--json"], { fs, runner: m.runner, caps: pipe("--yes", "--json") });
    expect(again.doc).toMatchObject({ destroyed: true, already: true });
  });

  test("on a terminal: pick it, type its name to delete it; a wrong name deletes nothing", async () => {
    const fs = new FakeFs();
    await upServer(fs);
    const m = machine(fs);
    const wrong = await cloud(["destroy"], { fs, runner: m.runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, ask: scriptedAsk(["foxden-fennec", "foxden-fenec"]), caps: tty("destroy") });
    expect(wrong.code).toBe(0);
    expect(wrong.err).toContain("not deleted");
    expect(m.calls).toHaveLength(0);
    const ask = scriptedAsk(["foxden-fennec"]);
    const right = await cloud(["destroy", "foxden-fennec"], { fs, runner: m.runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, ask, caps: tty("destroy", "foxden-fennec") });
    expect(right.code).toBe(0);
    expect(ask.asked[0]).toMatchObject({ kind: "text", message: "Type foxden-fennec to delete it" });
    expect(right.err).toContain("backup");
    expect(right.err).toContain("Gave back foxden-fennec");
  });

  test("an unknown name, or nothing to destroy, is said with what there is", async () => {
    const fs = new FakeFs();
    expect((await cloud(["destroy", "--json"], { fs })).doc?.error).toContain("nothing to destroy");
    await upServer(fs);
    const which = await cloud(["destroy", "--json"], { fs });
    expect(which.doc?.error).toContain("foxden-fennec");
    const unknown = await cloud(["destroy", "nope-nope", "--json"], { fs });
    expect(unknown.code).toBe(2);
    expect(unknown.doc?.error).toContain('no server called "nope-nope"');
  });

  test("no credential for the cloud it lives in: refused, naming the variable", async () => {
    const fs = new FakeFs();
    await upServer(fs);
    const got = await cloud(["destroy", "foxden-fennec", "--yes", "--json"], { fs, caps: pipe("--yes", "--json") });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("DIGITALOCEAN_TOKEN");
  });

  test("a failed destroy says how to finish it", async () => {
    const fs = new FakeFs();
    await upServer(fs);
    const failing: CommandRunner = {
      run: async (argv, o) => (argv[0] === "tofu" && argv[2] === "apply" ? { code: 1, stdout: "", stderr: "Error: 500 internal" } : machine(fs).runner.run(argv, o)),
    };
    const got = await cloud(["destroy", "foxden-fennec", "--yes", "--json"], { fs, runner: failing, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, caps: pipe("--yes", "--json") });
    expect(got.code).toBe(1);
    expect(got.doc?.hints).toEqual([expect.stringContaining("foxden cloud destroy foxden-fennec")]);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.status).toBe("destroying");
  });
});

describe("what the review found: running it again, and the files it is handed", () => {
  const FAILS_AT_BOOT = (fs: FakeFs) => {
    const m = machine(fs);
    return { ...m, runner: { run: async (argv: string[], o?: RunOptions) => (argv[0] === "ssh" ? { code: 255, stdout: "", stderr: "refused" } : m.runner.run(argv, o)) } as CommandRunner };
  };

  test("the same command after a failure finishes that server — never a second one under a new name", async () => {
    const fs = new FakeFs();
    const env = { ...ENV, DIGITALOCEAN_TOKEN: TOKEN };
    const first = await cloud([...CREATE, "--yes", "--json"], { fs, runner: FAILS_AT_BOOT(fs).runner, env, caps: pipe("--yes", "--json"), waits: { pollMs: 0, giveUpMs: 0 } });
    expect(first.code).toBe(1);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.status).toBe("failed");
    const again = await cloud([...CREATE, "--yes", "--json"], { fs, runner: machine(fs).runner, env, caps: pipe("--yes", "--json") });
    expect(again.code).toBe(0);
    expect(again.doc).toMatchObject({ rented: true, server: { name: "foxden-fennec", status: "ready" } });
    expect((await listServers(fs, CLOUD)).map((s) => s.name)).toEqual(["foxden-fennec"]);
  });

  test("`create --name X`, the hint a failure prints, resumes X from its own record: no other flag needed", async () => {
    const fs = new FakeFs();
    // Stopped before any file went to the cloud: no host key yet, so nothing it began with is lost.
    await writeServer(fs, CLOUD, record({ status: "failed", ipv4: null, serverId: null, hostKeyPublic: null }));
    const got = await cloud(["create", "--name", "foxden-fennec", "--address", "own", "--yes", "--json"], { fs, runner: machine(fs).runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, caps: pipe("--yes", "--json") });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ rented: true, server: { name: "foxden-fennec", provider: "digitalocean", region: "fra1", type: "s-2vcpu-4gb", products: ["fennec"] } });
  });

  test("a server already up under that name: said, exit 0, nothing asked or run — and no 'Rented'", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record());
    const m = machine(fs);
    const got = await cloud([...CREATE, "--name", "foxden-fennec", "--yes", "--json"], { fs, runner: m.runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, caps: pipe("--yes", "--json") });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ rented: false, already: true, server: { name: "foxden-fennec" } });
    expect(m.calls).toHaveLength(0);
  });

  test("a name taken by another server is refused before the price — and never with a hint to destroy it", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record());
    const m = machine(fs);
    const got = await cloud(["create", "--provider", "digitalocean", "--region", "lon1", "--products", "fennec", "--name", "foxden-fennec", "--yes", "--json"], { fs, runner: m.runner, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN }, caps: pipe("--yes", "--json") });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("foxden-fennec already exists");
    expect(JSON.stringify(got.doc)).not.toContain("cloud destroy");
    expect(m.calls).toHaveLength(0);
  });

  test("destroy that finds none of it says both readings, and --forget is the person's answer", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record());
    fs.seed(`${CLOUD}/servers/foxden-fennec/terraform.tfstate`, JSON.stringify({ resources: [{ mode: "managed", instances: [{}] }, { mode: "managed", instances: [{}] }] }), 0o600);
    const blind: CommandRunner = {
      run: async (argv, o) => (argv[0] === "tofu" && argv[3] === "-destroy" ? { code: 0, stdout: "No changes. No objects need to be destroyed.", stderr: "" } : machine(fs).runner.run(argv, o)),
    };
    const env = { ...ENV, DIGITALOCEAN_TOKEN: TOKEN };
    const refused = await cloud(["destroy", "foxden-fennec", "--yes", "--json"], { fs, runner: blind, env, caps: pipe("--yes", "--json") });
    expect(refused.code).toBe(2);
    expect(refused.doc?.error).toContain("finds none of the 2 things");
    expect(refused.doc?.hints).toEqual([expect.stringContaining("with the credentials of the DigitalOcean account it was rented in"), expect.stringContaining("--forget   only if you deleted it yourself")]);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.status).toBe("ready");
    const forgotten = await cloud(["destroy", "foxden-fennec", "--forget", "--yes", "--json"], { fs, runner: blind, env, caps: pipe("--yes", "--json") });
    expect(forgotten.code).toBe(0);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.status).toBe("destroyed");
    // --forget is destroy's alone.
    expect((await cloud([...CREATE, "--forget", "--json"], { fs })).doc?.error).toContain("--forget does not apply to `cloud create`");
  });

  test("keep it? keeps only what was typed — not a secret the shell or a file already holds", async () => {
    const fs = new FakeFs();
    // Scaleway: the keys come from the shell, only the Project ID is typed.
    const env = { ...ENV, SCW_ACCESS_KEY: `SCW${"A".repeat(17)}`, SCW_SECRET_KEY: "11111111-2222-3333-4444-555555555555" };
    const ask = scriptedAsk([["fennec"], "66666666-7777-8888-9999-000000000000", true, "address", "rent"]);
    // A Codefox that gives names out, so the plan draws the free address to switch to, then refuses the claim.
    const fetch = fakeHosted({ claim: { status: 503, body: { error: "not_configured", message: "Hosted names are not configured here." } } }).fetch;
    const got = await cloud(["create", "--provider", "scaleway"], { fs, runner: machine(fs).runner, env, ask, caps: tty("create", "--provider", "scaleway"), init: async () => 0, fetch });
    expect(got.code).toBe(0);
    const saved = await fs.readFile(`${CLOUD}/credentials/scaleway.env`);
    expect(saved).toContain("SCW_DEFAULT_PROJECT_ID=66666666-7777-8888-9999-000000000000");
    expect(saved).not.toContain("SCW_SECRET_KEY");
    expect(saved).not.toContain("SCW_ACCESS_KEY");
  });

  test("--identity and --product mean something else elsewhere: refused here, with the option that does it", async () => {
    const identity = await cloud([...CREATE, "--identity", "/home/op/.ssh/id_ed25519", "--json"], { fs: new FakeFs() });
    expect(identity.code).toBe(2);
    expect(identity.doc?.error).toContain("--identity is not one of cloud's options");
    expect(identity.doc?.hints).toEqual([expect.stringContaining("--ssh-key <file>")]);
    expect((await cloud([...CREATE, "--product=corsac", "--json"], { fs: new FakeFs() })).doc?.hints).toEqual([expect.stringContaining("--products <a,b>")]);
  });

  test("nowhere big enough on the cloud named: no empty region menu, the sizing refusal instead", async () => {
    const ask = scriptedAsk([["fennec", "corsac", "pampas", "culpeo", "admin"]]);
    const got = await cloud(["create", "--provider", "digitalocean"], { fs: new FakeFs(), ask, caps: tty("create", "--provider", "digitalocean") });
    expect(got.code).toBe(2);
    expect(ask.asked.map((a) => a.kind)).toEqual(["multiselect"]);
    expect(got.err).toContain("no single server big enough");
  });

  test("a key file handed over as --credentials-file: said once, and not one line of it repeated", async () => {
    const fs = new FakeFs();
    const pem = "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSj==\\n-----END PRIVATE KEY-----\\n";
    fs.seed("/home/op/key.json", JSON.stringify({ type: "service_account", private_key: pem }), 0o644);
    const got = await cloud(["create", "--provider", "gcp", "--region", "europe-west3", "--products", "fennec", "--credentials-file", "/home/op/key.json", "--yes", "--json"], { fs });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("/home/op/key.json is JSON (a key file?), not KEY=value lines");
    expect(JSON.stringify(got.doc) + got.err).not.toContain("MIIEvQ");
    // Nor from a malformed line of an env file.
    fs.seed("/home/op/bad.env", "SECRETPART-abc=def\nnot a line\n", 0o600);
    const bad = await cloud([...CREATE, "--credentials-file", "/home/op/bad.env", "--yes", "--json"], { fs });
    expect(bad.doc?.error).toContain("line 1, line 2: not KEY=value");
    expect(JSON.stringify(bad.doc)).not.toContain("SECRETPART");
  });

  test("a credentials file another user owns is refused: they could choose whose account it names", async () => {
    const fs = new FakeFs();
    fs.seed("/srv/shared/do.env", `DIGITALOCEAN_TOKEN=${TOKEN}\n`, 0o644, 1001);
    Object.assign(fs, { ownedByOther: async (path: string) => path === "/srv/shared/do.env" });
    const got = await cloud([...CREATE, "--credentials-file", "/srv/shared/do.env", "--yes", "--json"], { fs });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("belongs to another user on this machine");
  });

  test("an --ssh-key .pub with two keys in it is refused: the server trusts exactly one", async () => {
    const fs = new FakeFs();
    fs.seed("/home/op/.ssh/two.pub", "ssh-ed25519 AAAAone a\nssh-ed25519 AAAAtwo b\n");
    const got = await cloud([...CREATE, "--ssh-key", "/home/op/.ssh/two", "--dry-run", "--json"], { fs, env: { ...ENV, DIGITALOCEAN_TOKEN: TOKEN } });
    expect(got.code).toBe(2);
    expect(got.doc?.error).toContain("is not one ssh-ed25519 or ssh-rsa key");
  });
});

describe("a free address from Codefox", () => {
  // The free address is only ever asked for: `--address hosted` is what these tests are about.
  const HOSTED = ["create", "--provider", "digitalocean", "--region", "fra1", "--products", "fennec", "--address", "hosted"];
  const FQDN = "foxden-fennec-k7qa.hosted.codefox.ai";
  const env = { ...ENV, DIGITALOCEAN_TOKEN: TOKEN };
  const yes = (...more: string[]) => pipe("--yes", ...more);
  const ssh = (m: ReturnType<typeof machine>) => m.calls.filter((c) => c.argv[0] === "ssh" && !c.argv.at(-1)!.startsWith("test -f"));
  const tofu = (m: ReturnType<typeof machine>) => m.calls.filter((c) => c.argv[0] === "tofu" && c.argv[1] !== "version");
  const ADDRESS = { label: "foxden-fennec-k7qa", fqdn: FQDN, ipv4: "203.0.113.7", releaseSecret: SECRET, issuer: ISSUER, at: "2026-10-02T10:05:00.000Z" };

  test("a script, by default: rented, named, and the name resolves — the release secret kept, never shown", async () => {
    const fs = new FakeFs();
    const m = machine(fs);
    const svc = fakeHosted();
    const resolver = resolvingTo("203.0.113.7");
    const got = await cloud([...HOSTED, "--yes", "--json"], { fs, runner: m.runner, caps: yes("--json"), fetch: svc.fetch, resolve: resolver.resolve, env: { ...env, FOXDEN_ISSUER: ISSUER } });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ ok: true, rented: true, connected: true, address: "hosted", domain: FQDN, resolved: true, server: { address: { fqdn: FQDN } } });
    expect(got.doc).not.toHaveProperty("addressError");
    expect(JSON.stringify(got.doc)).not.toContain(SECRET);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.address).toMatchObject({ fqdn: FQDN, releaseSecret: SECRET, issuer: ISSUER });
    // What was sent: the server's local name and its IP, nothing about the cloud account.
    expect(svc.calls[0]).toMatchObject({ method: "POST", path: "/api/cli/hosted-names", body: { name: "foxden-fennec", ipv4: "203.0.113.7" } });
    expect(JSON.stringify(svc.calls)).not.toContain(TOKEN);
    // The responder: started, then stopped, after the rent and never before; then the box is set to renew the name.
    const step = (script: string) => (script.includes("pkill") ? "stop" : script.includes("foxden-hosted-renew") ? "renewer" : "start");
    expect(ssh(m).map((c) => step(c.argv.at(-1)!))).toEqual(["start", "stop", "renewer"]);
    expect(got.doc).toMatchObject({ renewing: true });
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.address?.renewing).toBeString();
    // The secret reaches the box on stdin only, never on a command line.
    expect(ssh(m).every((c) => !c.argv.join(" ").includes(SECRET))).toBe(true);
    expect(resolver.asked).toEqual([FQDN]);
  });

  test("a name that does not resolve yet, or a responder that would not stop: given all the same, and said", async () => {
    const fs = new FakeFs();
    const base = machine(fs);
    const stuck: CommandRunner = { run: async (argv, o) => (argv[0] === "ssh" && argv.at(-1)!.includes("pkill") ? { code: 1, stdout: "", stderr: "" } : base.runner.run(argv, o)) };
    const got = await cloud([...HOSTED, "--yes", "--json"], { fs, runner: stuck, env, caps: yes("--json"), fetch: fakeHosted().fetch, resolve: async () => null, dnsWaits: { pollMs: 0, giveUpMs: 0 } });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ domain: FQDN, resolved: false, port80Free: false });
    const fs2 = new FakeFs();
    const m2 = machine(fs2);
    const stuck2: CommandRunner = { run: async (argv, o) => (argv[0] === "ssh" && argv.at(-1)!.includes("pkill") ? { code: 1, stdout: "", stderr: "" } : m2.runner.run(argv, o)) };
    const human = await cloud([...HOSTED, "--yes"], { fs: fs2, runner: stuck2, env, caps: yes(), fetch: fakeHosted().fetch, resolve: async () => null, dnsWaits: { pollMs: 0, giveUpMs: 0 } });
    expect(human.err).toContain("It does not resolve from here yet. DNS can take a few minutes; give it that long before installing.");
    expect(human.err).toContain("Codefox's check may hold port 80 on it for up to 10 minutes; install after that.");
  });

  test("--dry-run and --json carry address; a dry run asks Codefox nothing", async () => {
    const svc = fakeHosted();
    const hosted = await cloud([...HOSTED, "--dry-run", "--json"], { fs: new FakeFs(), fetch: svc.fetch });
    expect(hosted.doc).toMatchObject({ dryRun: true, plan: { address: "hosted" } });
    const own = await cloud([...HOSTED, "--address", "own", "--dry-run", "--json"], { fs: new FakeFs(), fetch: svc.fetch });
    expect(own.doc).toMatchObject({ dryRun: true, plan: { address: "own" } });
    const consent = await cloud([...HOSTED, "--json"], { fs: new FakeFs(), env, fetch: svc.fetch });
    expect(consent.doc).toMatchObject({ needsConfirmation: true, plan: { address: "hosted" } });
    expect(svc.calls).toEqual([]);
  });

  test("with no --address, nothing is sent to Codefox: the default is your own domain", async () => {
    const fs = new FakeFs();
    const m = machine(fs);
    const svc = fakeHosted();
    const base = HOSTED.slice(0, -2);
    const got = await cloud([...base, "--yes", "--json"], { fs, runner: m.runner, env, caps: yes("--json"), fetch: svc.fetch });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ rented: true, address: "own", domain: null });
    expect(svc.calls).toEqual([]);
    expect(ssh(m)).toEqual([]);
    const human = await cloud([...base, "--name", "foxden-two", "--yes"], { fs, runner: machine(fs).runner, env, caps: yes(), fetch: svc.fetch });
    expect(human.err).toContain("address: your own domain");
    expect(human.err).toContain("point your domain at 203.0.113.7");
    expect(human.err).not.toContain("hosted.codefox.ai");
    // The plan names the free one as the other choice, and what that costs: the eight a week, and the IP sent.
    const dry = await cloud([...base, "--dry-run", "--json"], { fs: new FakeFs(), fetch: svc.fetch });
    expect(dry.doc).toMatchObject({ dryRun: true, plan: { address: "own" } });
    expect(svc.calls).toEqual([]);
  });

  test("the plan offers the free address only where Codefox gives names out, so a public build never rents into a failed address", async () => {
    const base = HOSTED.slice(0, -2);
    const plan = async (over: { env?: Record<string, string>; giving?: boolean }) => {
      const svc = fakeHosted({ giving: over.giving });
      const ask = scriptedAsk(["cancel"]);
      const fs = new FakeFs();
      const m = machine(fs);
      const got = await cloud(base, { fs, runner: m.runner, env: over.env ?? env, ask, caps: tty(...base), fetch: svc.fetch });
      expect(got.code).toBe(0);
      expect(tofu(m)).toEqual([]);
      return { options: ask.asked.at(-1)?.options ?? [], calls: svc.calls };
    };
    // Codefox's own build, while Codefox gives names out: the choice is drawn, after one question to the service.
    const giving = await plan({ giving: true });
    expect(giving.options).toContain("address");
    expect(giving.calls).toEqual([expect.objectContaining({ method: "GET", path: "/api/cli/hosted-names" })]);
    // The same build while it gives none: no such choice.
    expect((await plan({ giving: false })).options).not.toContain("address");
    // A build from the public copy names no Codefox console (FL-33): no choice, and nobody is asked.
    const { FOXDEN_ISSUER: _named, ...unnamed } = env;
    const publicBuild = await plan({ env: unnamed });
    expect(publicBuild.options).not.toContain("address");
    expect(publicBuild.calls).toEqual([]);

    // A server up with no address is not asked "Its web address?" either: the run says what it has, and asks nothing.
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record());
    const svc = fakeHosted();
    const again = await cloud(["create", "--name", "foxden-fennec"], { fs, runner: machine(fs).runner, env: unnamed, ask: scriptedAsk([]), caps: tty("create", "--name", "foxden-fennec"), fetch: svc.fetch });
    expect(again.code).toBe(0);
    expect(again.err).toContain("foxden-fennec is already up at 203.0.113.7; nothing to rent.");
    expect(svc.calls).toEqual([]);
  });

  test("--address own: nothing sent to Codefox, the own-domain end screen", async () => {
    const fs = new FakeFs();
    const m = machine(fs);
    const svc = fakeHosted();
    const got = await cloud([...HOSTED, "--address", "own", "--yes", "--json"], { fs, runner: m.runner, env, caps: yes("--json"), fetch: svc.fetch });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ rented: true, address: "own", domain: null });
    expect(svc.calls).toEqual([]);
    expect(ssh(m)).toEqual([]);
    const human = await cloud([...HOSTED, "--address", "own", "--name", "foxden-two", "--yes"], { fs, runner: machine(fs).runner, env, caps: yes(), fetch: svc.fetch });
    expect(human.err).toContain("point your domain at 203.0.113.7");
    expect(human.err).toContain("address: your own domain (you point it at the server); nothing is sent to Codefox");
    expect(human.err).not.toContain("--domain");
  });

  test("an --address foxden does not know is refused, quoted; it is create's alone", async () => {
    const bad = await cloud([...HOSTED, "--address", "maybe", "--json"], { fs: new FakeFs() });
    expect(bad.code).toBe(2);
    expect(bad.doc?.error).toContain('--address "maybe" is not an address foxden knows: hosted (a free one from Codefox) or own (your domain)');
    expect((await cloud(["destroy", "foxden-fennec", "--address", "own", "--json"], { fs: new FakeFs() })).doc?.error).toContain("--address does not apply to `cloud destroy`");
    expect((await cloud(["list", "--address", "own", "--json"], { fs: new FakeFs() })).doc?.error).toContain("--address does not apply to `cloud list`");
  });

  test("offline means own; --address hosted offline is refused at 2, before anything is asked or sent", async () => {
    expect(addressMode(undefined, true)).toEqual({ mode: "own" });
    // Online or not, the default is the operator's own domain: the free address is only ever asked for.
    expect(addressMode(undefined, false)).toEqual({ mode: "own" });
    expect(addressMode("hosted", false)).toEqual({ mode: "hosted" });
    expect(addressMode("own", true)).toEqual({ mode: "own" });
    const svc = fakeHosted();
    const m = machine(new FakeFs());
    const both = await cloud([...HOSTED, "--address", "hosted", "--offline", "--json"], { fs: new FakeFs(), runner: m.runner, fetch: svc.fetch });
    expect(both.code).toBe(2);
    expect(both.doc?.error).toContain("--address hosted asks Codefox for a free address over the network, and foxden is offline");
    expect(both.doc?.hints).toEqual(["unset FOXDEN_OFFLINE, then run this again"]);
    const env1 = await cloud([...HOSTED, "--address", "hosted", "--json"], { fs: new FakeFs(), runner: m.runner, fetch: svc.fetch, env: { ...ENV, FOXDEN_OFFLINE: "1" } });
    expect(env1.code).toBe(2);
    // Offline alone is renting's refusal, as before: the cloud needs the network too.
    expect((await cloud([...HOSTED.slice(0, -2), "--offline", "--json"], { fs: new FakeFs(), runner: m.runner, fetch: svc.fetch })).code).toBe(3);
    expect(svc.calls).toEqual([]);
    expect(m.calls).toEqual([]);
  });

  for (const [code, said] of [
    ["not_configured", "Codefox is not giving out free addresses right now"],
    ["capacity", "Codefox has given out all the free addresses it gives in a week"],
  ] as const) {
    test(`the service says ${code}: said plainly, the own-domain end screen, exit 0, and the document says so`, async () => {
      const fs = new FakeFs();
      const svc = fakeHosted({ claim: { status: 503, body: { error: code, message: "Not today." } } });
      const got = await cloud([...HOSTED, "--yes", "--json"], { fs, runner: machine(fs).runner, env, caps: yes("--json"), fetch: svc.fetch });
      expect(got.code).toBe(0);
      expect(got.doc).toMatchObject({ ok: true, rented: true, connected: true, address: "hosted", domain: null, addressError: { code, detail: "Not today." } });
      const message = (got.doc!.addressError as { message: string }).message;
      expect(message).toBe(`foxden cloud: foxden-fennec is up, but it has no free address; ${said}.\n  Codefox said: "Not today."\n  → foxden cloud create --name foxden-fennec --address hosted   ask for the free address again`);
      expect(got.err).toContain(message);
      // The server is up and saved whatever the address did.
      expect((await readServer(fs, CLOUD, "foxden-fennec"))?.status).toBe("ready");
      expect((await readBoxes(fs, ENV, pipe())).active).toBe("foxden-fennec");
      const human = await cloud([...HOSTED, "--name", "foxden-two", "--yes"], { fs, runner: machine(fs).runner, env, caps: yes(), fetch: svc.fetch });
      expect(human.code).toBe(0);
      expect(human.err).toContain(said);
      expect(human.err).toContain("ask for the free address again\n\nNext, point your domain at 203.0.113.7");
      expect(human.err).toMatch(/→ foxden init --products fennec +install on it/);
      expect(human.err).not.toContain("--domain");
    });
  }

  test("a server up with no address: the same create asks again for the address — and nothing else", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record());
    fs.seed(`${HOME}/.ssh/known_hosts`, "");
    const m = machine(fs);
    const svc = fakeHosted();
    const got = await cloud([...HOSTED, "--name", "foxden-fennec", "--yes", "--json"], { fs, runner: m.runner, env, caps: yes("--json"), fetch: svc.fetch, resolve: resolvingTo("203.0.113.7").resolve });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ rented: false, already: true, address: "hosted", domain: FQDN });
    expect(tofu(m)).toEqual([]);
    expect(ssh(m)).toHaveLength(3);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.address?.fqdn).toBe(FQDN);
    // `create --name <name>`, the hint the failure prints, does it on its own: the record says the rest.
    const fs2 = new FakeFs();
    await writeServer(fs2, CLOUD, record());
    const hint = await cloud(["create", "--name", "foxden-fennec", "--address", "hosted"], { fs: fs2, runner: machine(fs2).runner, env, caps: pipe(), fetch: fakeHosted().fetch, resolve: resolvingTo("203.0.113.7").resolve });
    expect(hint.code).toBe(0);
    expect(hint.err).toContain("foxden-fennec was already up at 203.0.113.7; nothing was rented.");
    expect(hint.err).toContain(`Its address is ${FQDN}`);
    expect(hint.err).toContain(`--domain ${FQDN}`);
    // And once it has one, the same command has nothing to do.
    const again = await cloud([...HOSTED, "--name", "foxden-fennec", "--yes", "--json"], { fs, runner: m.runner, env, caps: yes("--json"), fetch: svc.fetch });
    expect(again.doc).toMatchObject({ rented: false, already: true, domain: FQDN });
    expect(svc.calls.filter((c) => c.path === "/api/cli/hosted-names")).toHaveLength(1);
  });

  test("a server whose box does not renew its name (attack window: a deleted server's name outliving it): the same create installs the renewer, and nothing else", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ address: ADDRESS }));
    fs.seed(`${HOME}/.ssh/known_hosts`, "");
    const m = machine(fs);
    const svc = fakeHosted();
    const got = await cloud([...HOSTED, "--name", "foxden-fennec", "--yes", "--json"], { fs, runner: m.runner, env, caps: yes("--json"), fetch: svc.fetch });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ rented: false, already: true, domain: FQDN, renewing: true });
    expect(tofu(m)).toEqual([]);
    expect(svc.calls).toEqual([]);
    expect(ssh(m)).toHaveLength(1);
    expect(ssh(m)[0]!.argv.at(-1)).toContain("systemctl enable --now foxden-hosted-renew.timer");
    expect(ssh(m)[0]!.opts?.stdin).toBe(`${SECRET}\n`);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.address?.renewing).toBeString();
    // Once it renews, the same command has nothing to do.
    const again = await cloud([...HOSTED, "--name", "foxden-fennec", "--yes", "--json"], { fs, runner: m.runner, env, caps: yes("--json"), fetch: svc.fetch });
    expect(again.doc).toMatchObject({ rented: false, already: true, domain: FQDN });
    expect(ssh(m)).toHaveLength(1);
  });

  test("…a dry run says it would ask, and asks nothing; the active box needs no --host on the install line", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record());
    const svc = fakeHosted();
    const dry = await cloud([...HOSTED, "--name", "foxden-fennec", "--dry-run", "--json"], { fs, fetch: svc.fetch });
    expect(dry.doc).toMatchObject({ dryRun: true, rented: false, already: true, address: "hosted", domain: null });
    const said = await cloud([...HOSTED, "--name", "foxden-fennec", "--dry-run"], { fs, fetch: svc.fetch });
    expect(said.err).toContain("(a run would ask Codefox for its free address); dry run, nothing changed");
    expect(svc.calls).toEqual([]);
    await saveBox(fs, ENV, { host: "deploy@203.0.113.7", identity: `${CLOUD}/servers/foxden-fennec/id_ed25519`, name: "foxden-fennec", connectedAt: "2026-10-02T10:00:00Z" }, pipe());
    const got = await cloud(["create", "--name", "foxden-fennec", "--address", "hosted"], { fs, runner: machine(fs).runner, env, caps: pipe(), fetch: svc.fetch, resolve: resolvingTo("203.0.113.7").resolve });
    expect(got.err).toMatch(new RegExp(`→ foxden init --products fennec --domain ${FQDN.replace(/\./g, "\\.")} +install on it`));
    expect(got.err).not.toContain("--host deploy@");
  });

  test("…and when that fails again it is said, exit 0, in the document", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record());
    const got = await cloud([...HOSTED, "--name", "foxden-fennec", "--yes", "--json"], { fs, runner: machine(fs).runner, env, caps: yes("--json"), fetch: OFF() });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ rented: false, already: true, domain: null, addressError: { code: "not_configured" } });
    expect(got.err).toContain("→ foxden cloud create --name foxden-fennec --address hosted   ask for the free address again");
  });

  test("destroy releases it once the server is gone — with the secret, to the issuer that gave it", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ address: ADDRESS }));
    const m = machine(fs);
    const svc = fakeHosted();
    const got = await cloud(["destroy", "foxden-fennec", "--yes", "--json"], { fs, runner: m.runner, env, caps: yes("--json"), fetch: svc.fetch });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ destroyed: true, released: true, server: { status: "destroyed" } });
    expect(svc.calls).toEqual([expect.objectContaining({ method: "DELETE", path: "/api/cli/hosted-names/foxden-fennec-k7qa", authorization: `Bearer ${SECRET}` })]);
    // After the server: Terraform's apply came first.
    expect(tofu(m).at(-1)!.argv[2]).toBe("apply");
    const after = (await readServer(fs, CLOUD, "foxden-fennec"))!;
    expect(after.status).toBe("destroyed");
    expect(after.address).toBeUndefined();
    const human = await cloud(["destroy", "foxden-fennec", "--yes"], { fs, caps: yes(), fetch: svc.fetch });
    expect(human.err).toContain("already given back; nothing to do");
  });

  test("a release that fails: warned, exit 0, the secret kept — and destroy again releases only the name", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ address: ADDRESS }));
    const svc = fakeHosted({ release: [{ status: 502, body: { error: "dns_failed", message: "GoDaddy answered 500." } }, { status: 200, body: { released: true } }] });
    const got = await cloud(["destroy", "foxden-fennec", "--yes", "--json"], { fs, runner: machine(fs).runner, env, caps: yes("--json"), fetch: svc.fetch });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ destroyed: true, released: false, addressError: { code: "dns_failed" } });
    expect(got.err).toContain(`foxden cloud: ${FQDN} still points at 203.0.113.7, which foxden-fennec no longer holds; Codefox could not write the address's DNS records.`);
    expect(got.err).toContain("→ foxden cloud destroy foxden-fennec   release the name (the server is already gone)");
    expect(JSON.stringify(got.doc)).not.toContain(SECRET);
    const kept = (await readServer(fs, CLOUD, "foxden-fennec"))!;
    expect(kept.status).toBe("destroyed");
    expect(kept.address?.releaseSecret).toBe(SECRET);
    // The list says so, and how to finish.
    const listed = await cloud(["list"], { fs });
    expect(listed.out).toContain(FQDN);
    expect(listed.out).toContain("not released yet");
    expect(listed.out).toContain(`→ foxden cloud destroy foxden-fennec   release ${FQDN}`);
    // Again: no credentials, no Terraform, no consent asked — only the name.
    const m = machine(fs);
    const again = await cloud(["destroy", "foxden-fennec", "--json"], { fs, runner: m.runner, caps: pipe("--json"), fetch: svc.fetch });
    expect(again.code).toBe(0);
    expect(again.doc).toMatchObject({ destroyed: true, already: true, released: true });
    expect(m.calls).toEqual([]);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.address).toBeUndefined();
    expect(svc.calls.map((c) => c.method)).toEqual(["DELETE", "DELETE"]);
  });

  test("FOXDEN_ISSUER at plain http: nothing is sent there, and the rent falls back to your own domain", async () => {
    const fs = new FakeFs();
    const svc = fakeHosted();
    const m = machine(fs);
    const got = await cloud([...HOSTED, "--yes", "--json"], { fs, runner: m.runner, env: { ...env, FOXDEN_ISSUER: "http://admin.test" }, caps: yes("--json"), fetch: svc.fetch });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ rented: true, domain: null, addressError: { code: "issuer" } });
    expect((got.doc!.addressError as { message: string }).message).toContain('FOXDEN_ISSUER is "http://admin.test", and a free address is asked for only over https');
    expect(svc.calls).toEqual([]);
    expect(ssh(m)).toEqual([]);
  });

  test("destroy again failing to release is that command's failure: exit 1, the secret still kept", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ status: "destroyed", address: ADDRESS }));
    const svc = fakeHosted({ release: { status: 503, body: { error: "not_configured" } } });
    const got = await cloud(["destroy", "foxden-fennec", "--json"], { fs, caps: pipe("--json"), fetch: svc.fetch });
    expect(got.code).toBe(1);
    expect(got.doc).toMatchObject({ ok: false, released: false, addressError: { code: "not_configured" } });
    expect(got.doc?.hints).toEqual(["foxden cloud destroy foxden-fennec   release the name (the server is already gone)"]);
    expect((await readServer(fs, CLOUD, "foxden-fennec"))?.address?.releaseSecret).toBe(SECRET);
    const human = await cloud(["destroy", "foxden-fennec"], { fs, caps: pipe(), fetch: fakeHosted().fetch });
    expect(human.code).toBe(0);
    expect(human.err).toContain(`Released ${FQDN}; foxden-fennec was already given back.`);
  });

  test("--forget releases it too: the server was deleted by hand, the name was not", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ address: ADDRESS }));
    fs.seed(`${CLOUD}/servers/foxden-fennec/terraform.tfstate`, JSON.stringify({ resources: [{ mode: "managed", instances: [{}] }] }), 0o600);
    const blind: CommandRunner = {
      run: async (argv, o) => (argv[0] === "tofu" && argv[3] === "-destroy" ? { code: 0, stdout: "No changes. No objects need to be destroyed.", stderr: "" } : machine(fs).runner.run(argv, o)),
    };
    const svc = fakeHosted();
    const got = await cloud(["destroy", "foxden-fennec", "--forget", "--yes", "--json"], { fs, runner: blind, env, caps: yes("--json"), fetch: svc.fetch });
    expect(got.code).toBe(0);
    expect(got.doc).toMatchObject({ destroyed: true, released: true });
    expect(svc.calls).toHaveLength(1);
  });

  test("a name whose address was never released is not reused — the default moves on, and naming it is refused", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ status: "destroyed", address: ADDRESS }));
    const dry = await cloud([...HOSTED, "--dry-run", "--json"], { fs });
    expect(dry.doc).toMatchObject({ plan: { name: "foxden-fennec-2" } });
    const named = await cloud([...HOSTED, "--name", "foxden-fennec", "--dry-run", "--json"], { fs });
    expect(named.code).toBe(2);
    expect(named.doc?.error).toContain(`the last foxden-fennec was given back, but its free address ${FQDN} was not released yet`);
    expect(named.doc?.hints).toEqual(["foxden cloud destroy foxden-fennec   release it"]);
  });

  test("list: each address by its server; --json never carries a release secret", async () => {
    const fs = new FakeFs();
    await writeServer(fs, CLOUD, record({ address: ADDRESS }));
    await writeServer(fs, CLOUD, record({ name: "foxden-own", ipv4: "198.51.100.4" }));
    const human = await cloud(["list"], { fs });
    expect(human.out).toContain("Their free addresses, from Codefox");
    expect(human.out).toMatch(new RegExp(`foxden-fennec\\s+${FQDN.replace(/\./g, "\\.")}`));
    expect(human.out).not.toContain("not released");
    const json = await cloud(["list", "--json"], { fs });
    expect(JSON.stringify(json.doc)).not.toContain(SECRET);
    expect((json.doc!.servers as Array<{ address?: { fqdn: string } }>)[0]!.address?.fqdn).toBe(FQDN);
  });

});
