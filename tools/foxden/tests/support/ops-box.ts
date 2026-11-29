/**
 * What the operate-command tests (backup, restore, update, restart, status, logs, support-bundle) share:
 * a runner result in one call, the escape-byte patterns a live frame is read with, an installed Arctic
 * box, and a captured run. Each test file used to spell these out for itself.
 */
import { FakeFs } from "./fake-runner.ts";
import { captureConsole } from "./capture.ts";

/** Recall's install dir and the compose prefix every `docker compose` call there starts with. */
export const INSTALL_DIR = "/opt/recall";
export const COMPOSE_ARGV = ["docker", "compose", "--project-directory", INSTALL_DIR, "-f", `${INSTALL_DIR}/docker-compose.yml`];

export const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
export const failed = (stderr = "", code = 1) => ({ code, stdout: "", stderr });

export { CURSOR_BYTES, SGR } from "./ansi.ts";

/** A box with recall installed: a 0600 `.env` (default `TAG=abc123`, the codefox-recall stack) and,
 * unless `compose: false`, its compose file. */
export function installedFs(envText = "TAG=abc123\nSTACK_NAME=codefox-recall\n", opts: { compose?: boolean } = {}): FakeFs {
  const fs = new FakeFs();
  fs.seed(`${INSTALL_DIR}/.env`, envText, 0o600);
  if (opts.compose !== false) fs.seed(`${INSTALL_DIR}/docker-compose.yml`, "services: {}\n");
  return fs;
}

/** Runs `fn` with stdout and stderr captured (each `console.log` line ends in a newline). */
export async function captured<T>(fn: () => Promise<T>): Promise<{ value: T; out: string; err: string }> {
  const cap = captureConsole({ eol: true });
  try {
    const value = await fn();
    return { value, out: cap.out.join(""), err: cap.err.join("") };
  } finally {
    cap.restore();
  }
}

/** A fetch whose health answers are `answers` in turn (the last repeats), each serving `abc123`. */
export function fetchSequence(answers: boolean[]): typeof fetch {
  let i = 0;
  return (async () => {
    const ok = answers[Math.min(i++, answers.length - 1)]!;
    return { ok, json: async () => ({ ok: true, version: "abc123" }) } as unknown as Response;
  }) as unknown as typeof fetch;
}
