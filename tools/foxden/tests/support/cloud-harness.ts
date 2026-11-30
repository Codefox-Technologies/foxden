/**
 * What the `foxden cloud` tests share: a machine with `tofu`, `ssh-keygen` and `ssh` faked (ssh-keygen writes its
 * key pair into the fake fs, as the real one writes the disk), the command run with its console captured and its
 * `--json` document parsed, and a server record to seed. No test reaches the network: a run that asks for a free
 * address without its own fake meets a service that is not switched on, as one with no configuration answers.
 */
import { run } from "../../src/commands/cloud.ts";
import type { CloudServer } from "../../src/cloud/workspace.ts";
import { RunnerError, type CommandRunner, type RunOptions, type RunResult } from "../../src/ports/runner.ts";
import { resolveCapabilities, type Capabilities } from "../../src/term/capabilities.ts";
import { asciify } from "../../src/term/render.ts";
import { captureConsole } from "./capture.ts";
import { fakeHosted } from "./fake-hosted.ts";
import { FakeFs } from "./fake-runner.ts";

export const HOME = "/home/op";
export const CLOUD = `${HOME}/.config/foxden/cloud`;
export const OK: RunResult = { code: 0, stdout: "", stderr: "" };
export const strip = (s: string): string => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

export const pipe = (...argv: string[]): Capabilities => resolveCapabilities({ argv, env: {}, isTTY: false });
export const tty = (...argv: string[]): Capabilities => resolveCapabilities({ argv, env: {}, isTTY: true, columns: 100 });
export const OFF = () => fakeHosted({ giving: false, claim: { status: 503, body: { error: "not_configured", message: "Hosted names are not configured here." } } }).fetch;

export interface Call {
  argv: string[];
  opts: RunOptions;
}

export function machine(fs: FakeFs, opts: { applyFails?: boolean; noSshKeygen?: boolean } = {}) {
  const calls: Call[] = [];
  const runner: CommandRunner = {
    async run(argv, o = {}) {
      calls.push({ argv, opts: o });
      if (argv[0] === "tofu" && argv[1] === "version") return { code: 0, stdout: '{"terraform_version":"1.10.3"}', stderr: "" };
      if (argv[0] === "ssh-keygen") {
        if (opts.noSshKeygen) throw new RunnerError("failed to spawn", argv, "spawn", { code: "ENOENT" });
        if (argv.includes("-R")) return OK;
        const path = argv[argv.indexOf("-f") + 1]!;
        fs.seed(path, "PRIVATE\n", 0o600);
        fs.seed(`${path}.pub`, argv.includes("host key") ? "ssh-ed25519 AAAAhost host key\n" : "ssh-ed25519 AAAAop foxden\n");
        return OK;
      }
      if (argv[0] === "ssh") return OK;
      if (argv[0] === "tofu") {
        const step = argv[2];
        if (step === "plan" && argv[3] === "-destroy") return { code: 0, stdout: "Plan: 0 to add, 0 to change, 4 to destroy.", stderr: "" };
        if (step === "plan") return { code: 0, stdout: "Plan: 4 to add, 0 to change, 0 to destroy.", stderr: "" };
        if (step === "apply" && opts.applyFails) return { code: 1, stdout: "", stderr: "│ Error: 401 Unable to authenticate you" };
        if (step === "output") return { code: 0, stdout: JSON.stringify({ ipv4: { value: "203.0.113.7" }, server_id: { value: "42" } }), stderr: "" };
        return OK;
      }
      throw new Error(`unexpected argv: ${argv.join(" ")}`);
    },
  };
  /** The environment Terraform ran `step` with: what the plugin reads. */
  const envOf = (step: string) => calls.find((c) => c.argv[0] === "tofu" && c.argv[2] === step)!.opts.env!;
  return { runner, calls, envOf };
}

export interface Ran {
  code: number;
  out: string;
  err: string;
  doc: Record<string, unknown> | null;
}

export async function cloud(args: string[], deps: Parameters<typeof run>[1] = {}): Promise<Ran> {
  const io = captureConsole();
  let code: number;
  try {
    code = await run(args, {
      env: { HOME },
      caps: pipe(...args),
      terminal: { caps: pipe(...args), write: () => {}, allowMotion: false },
      sleep: async () => undefined,
      waits: { pollMs: 0, giveUpMs: 60_000 },
      fetch: OFF(),
      resolve: async () => null,
      dnsWaits: { pollMs: 0, giveUpMs: 0 },
      ...deps,
    });
  } finally {
    io.restore();
  }
  const out = strip(io.out.join(""));
  const first = out.trim().split("\n")[0] ?? "";
  let doc: Record<string, unknown> | null = null;
  try {
    doc = first.startsWith("{") ? (JSON.parse(first) as Record<string, unknown>) : null;
  } catch {
    doc = null;
  }
  return { code, out, err: strip(io.err.join("")), doc };
}

/** One server rented on DigitalOcean, up and ready. */
export function record(extra: Partial<CloudServer> = {}): CloudServer {
  return {
    name: "foxden-fennec",
    provider: "digitalocean",
    region: "fra1",
    type: "s-2vcpu-4gb",
    diskGb: 80,
    products: ["fennec"],
    sshKey: `${CLOUD}/servers/foxden-fennec/id_ed25519`,
    status: "ready",
    ipv4: "203.0.113.7",
    serverId: "42",
    hostKeyPublic: "ssh-ed25519 AAAAhost host key",
    estimateMonthlyUsd: 24,
    createdAt: "2026-10-02T10:00:00.000Z",
    updatedAt: "2026-10-02T10:00:00.000Z",
    ...extra,
  };
}

/** A fake disk holding exactly these files. */
export function seeded(files: Record<string, string>, mode?: number): FakeFs {
  const fs = new FakeFs();
  for (const [path, text] of Object.entries(files)) fs.seed(path, text, mode);
  return fs;
}

/** Prints on a terminal without unicode: folds to plain ASCII. */
export function foldable(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(asciify({ unicode: false }, text));
}

/** A Terraform document as a test reads it: any path into it, held to shape by the assertion that reads it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Tf = any;
