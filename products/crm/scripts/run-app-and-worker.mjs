/**
 * The `app` container's command: the web app and, with WORKER_IN_APP on, the job worker as a second
 * process.
 * Not inside Next's process: the worker drains its job for up to 90 seconds on SIGTERM, and Next's own
 * handler exits as soon as its server has closed. (The suite container turns that handler off:
 * src/worker/in-server.ts.)
 * The two live and die together (packages/shared/src/jobs/app-launcher.mjs), so the restart policy brings
 * both back.
 */
import { fileURLToPath } from "node:url";
import { runLauncher, workerInApp } from "../packages/shared/src/jobs/app-launcher.mjs";

export function commandsFor(env = process.env) {
  const app = { name: "app", command: "node", args: ["server.js"] };
  // `node --import tsx`, not `npx tsx`: npx would stay resident as a third process.
  const worker = { name: "worker", command: "node", args: ["--import", "tsx", "src/worker/index.ts"] };
  return workerInApp(env) ? [app, worker] : [app];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Above the worker's own 90 s drain (SHUTDOWN_GRACE_MS) and below the service's stop_grace_period (120 s),
  // so Docker never kills the launcher first.
  await runLauncher(commandsFor(), { grace: 100_000 });
}
