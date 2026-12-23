import { hostname } from "node:os";
import { sql, db } from "@/db/client";
import { createFennecWorker, drainWithin, startProducers } from "./run";

const workerId = `${hostname()}:${process.pid}`;
const worker = createFennecWorker();
const producers = startProducers();

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  // A second signal means "I meant it": the default SIGINT handler is overridden, so without this a Ctrl-C
  // during a long job would sit through the whole grace window.
  if (shuttingDown) {
    console.warn(`[worker] second ${signal}, exiting now`);
    process.exit(1);
  }
  shuttingDown = true;
  console.log(`[worker] ${signal} received, draining...`);
  worker.stop();
  await producers.stop();
  await drainWithin(loopDone);
  await sql.end({ timeout: 5 });
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// Held so shutdown can wait for the dispatch loop instead of exiting under it.
const loopDone: Promise<void> = worker.loop(db, workerId).catch((err) => {
  console.error("[worker] fatal:", err);
  process.exit(1);
});
