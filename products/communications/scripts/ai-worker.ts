import { config } from "@/lib/config";
import { createDatabase } from "@/lib/db/client";
import { startWorkerLoops } from "@/lib/worker/loops";
import { rename, unlink, writeFile } from "node:fs/promises";

// The separate `worker` container's entry. The loops themselves are lib/worker/loops.ts, which the app can also run
// in its own process (WORKER_IN_APP); what is here is what only a process of its own does: the signals and the
// 50-second exit timer, the heartbeat file its healthcheck reads, and the database it opens and closes.
const database = createDatabase(config().DATABASE_URL);
const heartbeat = process.env.COMMUNICATIONS_AI_WORKER_HEARTBEAT ?? "/tmp/communications-ai-worker-heartbeat";
async function markReady(): Promise<void> {
  const temporary = `${heartbeat}.${process.pid}`;
  await writeFile(temporary, `${Date.now()}\n`, { mode: 0o600 });
  await rename(temporary, heartbeat);
}
const once = process.argv.includes("--once");
const loops = startWorkerLoops({ db: database.db, once, onTurn: markReady });
let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
function stop() {
  loops.stop();
  shutdownTimer ??= setTimeout(() => process.exit(1), 50_000);
  shutdownTimer.unref();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
try {
  await loops.done;
} finally {
  if (shutdownTimer) clearTimeout(shutdownTimer);
  await unlink(heartbeat).catch(() => undefined);
  await database.close();
}
