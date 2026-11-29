/**
 * What the control service's tests share: a box with Admin, Fennec and Corsac installed, a runner that stands in
 * for this binary (it answers each `foxden` command with a document the test chose and records what it was handed),
 * and a signed request.
 */
import { sign } from "../../src/control/auth.ts";
import type { ControlRequest } from "../../src/control/contract.ts";
import type { CommandRunner, RunOptions, RunResult } from "../../src/ports/runner.ts";
import { FakeFs } from "./fake-runner.ts";

export const BIN = "/usr/local/bin/foxden";
export const KEY = "5eed".repeat(16);
export const NOW = 1_800_000_000_000;

/** Fennec is paired with Admin (issuer, origin, feed secret); Corsac is not. */
export function controlBox(extra: { fennec?: string; corsac?: string; admin?: string } = {}): FakeFs {
  const fs = new FakeFs();
  fs.seed("/opt/codefox-auth/.env", `APP_ORIGIN=https://admin.example.com\nAPP_SECRET=${"s".repeat(64)}\n${extra.admin ?? ""}`, 0o600);
  fs.seed(
    "/opt/codefox-crm/.env",
    "APP_ORIGIN=https://crm.example.com\nCODEFOX_AUTH_ISSUER=https://admin.example.com\nCODEFOX_AUTH_ORIGIN=https://admin.example.com\n" +
      `CODEFOX_AUTH_FEED_SECRET=${"f".repeat(64)}\n${extra.fennec ?? ""}`,
    0o600,
  );
  fs.seed("/opt/corsac/.env", `BASE_URL=https://sign.example.com\n${extra.corsac ?? ""}`, 0o600);
  return fs;
}

export interface FoxdenCall {
  /** The words after the binary. */
  words: string[];
  stdin: string | undefined;
  env: Record<string, string> | undefined;
  timeoutMs: number | undefined;
}

export type Answer = { code?: number; doc?: Record<string, unknown>; stdout?: string; stderr?: string } | Error;

/**
 * A runner that is `foxden` on the box. `answer` sees the words after the binary and its mode flags (`--agent`,
 * `--yes`) and says what the command printed; every other argv is a test bug and throws.
 */
export function foxden(answer: (words: string[], call: FoxdenCall) => Answer | Promise<Answer>) {
  const calls: FoxdenCall[] = [];
  const runner: CommandRunner = {
    async run(argv: string[], opts: RunOptions = {}): Promise<RunResult> {
      if (argv[0] !== BIN) throw new Error(`control test: unexpected command ${JSON.stringify(argv)}`);
      const call: FoxdenCall = { words: argv.slice(1), stdin: opts.stdin, env: opts.env, timeoutMs: opts.timeoutMs };
      calls.push(call);
      const got = await answer(argv.slice(1).filter((w) => w !== "--agent" && w !== "--yes"), call);
      if (got instanceof Error) throw got;
      return { code: got.code ?? 0, stdout: got.stdout ?? (got.doc ? `${JSON.stringify({ v: 1, ok: true, ...got.doc })}\n` : ""), stderr: got.stderr ?? "" };
    },
  };
  return { runner, calls };
}

let counter = 0;

/** A request signed with `key`, at `at`, under a nonce nobody has used. */
export function signed(method: string, path: string, body: unknown = undefined, opts: { key?: string; at?: number; nonce?: string } = {}): ControlRequest {
  const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  const time = String(Math.floor((opts.at ?? NOW) / 1000));
  const nonce = opts.nonce ?? (++counter).toString(16).padStart(32, "0");
  return {
    method,
    path,
    body: text,
    headers: { "x-foxden-time": time, "x-foxden-nonce": nonce, "x-foxden-signature": sign(opts.key ?? KEY, method, path, time, nonce, text) },
  };
}
