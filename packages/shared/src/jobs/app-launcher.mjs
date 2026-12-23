/**
 * Supervises the processes a product's `app` container runs side by side, so they live and die together. SIGTERM
 * or SIGINT goes to every child, and the launcher exits 0 once all have gone. If one child exits on its own, the
 * others are stopped and it exits non-zero, so the restart policy brings them all back.
 * Set `grace` above the longest child's own drain and below the service's stop_grace_period, so Docker never kills
 * the launcher first.
 * Built-ins only: an image runs it with bare `node`.
 */
import { spawn } from "node:child_process";

const SIGNALS = ["SIGTERM", "SIGINT"];

/**
 * Commands are `{ name, command, args, env? }`, `env` laid over the launcher's own. Resolves to the exit code to
 * leave with. `grace` is how long a child gets after SIGTERM before SIGKILL; `signalsFrom` is where SIGTERM and
 * SIGINT are heard.
 */
export function supervise(commands, { grace = 25_000, log = (line) => console.log(line), signalsFrom = process } = {}) {
  return new Promise((resolve) => {
    const children = [];
    let stopping = false;
    let code = 0;
    let killTimer = null;

    const alive = (c) => c.proc.exitCode === null && c.proc.signalCode === null;
    const stop = (why, exitCode) => {
      if (stopping) return;
      stopping = true;
      code = exitCode;
      log(`supervisor: stopping (${why})`);
      for (const c of children) if (alive(c)) c.proc.kill("SIGTERM");
      killTimer = setTimeout(() => {
        for (const c of children) if (alive(c)) c.proc.kill("SIGKILL");
      }, grace);
      killTimer.unref();
    };
    const handlers = SIGNALS.map((sig) => [sig, () => stop(sig, 0)]);
    const finish = () => {
      if (children.some((c) => !c.done)) return;
      if (killTimer) clearTimeout(killTimer);
      for (const [sig, fn] of handlers) signalsFrom.off(sig, fn);
      resolve(code);
    };
    for (const [sig, fn] of handlers) signalsFrom.on(sig, fn);

    for (const spec of commands) {
      const proc = spawn(spec.command, spec.args ?? [], { stdio: "inherit", env: { ...process.env, ...spec.env } });
      const child = { name: spec.name, proc, done: false };
      children.push(child);
      proc.on("error", (err) => {
        log(`supervisor: ${spec.name} could not start: ${err.message}`);
        child.done = true;
        stop(`${spec.name} failed to start`, 1);
        finish();
      });
      proc.on("exit", (exitCode, signal) => {
        child.done = true;
        if (!stopping) log(`supervisor: ${spec.name} exited (${signal ?? exitCode})`);
        stop(`${spec.name} exited`, 1);
        finish();
      });
    }
  });
}

/** Must answer as `workerInApp` in ./worker.ts does; said again because plain Node cannot import TypeScript. */
export function workerInApp(env = process.env) {
  const v = (env.WORKER_IN_APP ?? "").trim().toLowerCase();
  return v === "1" || v === "true";
}

export async function runLauncher(commands, options) {
  const code = await supervise(commands, options);
  process.exit(code);
}
