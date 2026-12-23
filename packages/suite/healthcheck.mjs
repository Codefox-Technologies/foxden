/**
 * The suite container's health: healthy once every program the supervisor runs is up and answering its own health
 * check (the status file supervisor.mjs keeps). It names the ones that are not, so `docker inspect` says which
 * product is down rather than only that the container is. When healthy it also names each program's resident memory
 * (supervisor.mjs `memoryReport`, read-only from /proc), so `docker inspect` shows what each product holds.
 *
 *   node healthcheck.mjs [status-file]
 */
import { readFileSync } from "node:fs";

import { memoryReport } from "./supervisor.mjs";

/** The healthy answer: how many programs are up and, where /proc says, how much memory each holds. */
export function healthyLine(doc, report = memoryReport) {
  const count = Object.keys(doc.programs ?? {}).length;
  let rows = [];
  try {
    rows = report(doc).filter((r) => r.rssMb !== null);
  } catch {
    // The memory figures are a courtesy: never a reason to be unhealthy.
  }
  if (rows.length === 0) return `suite health: ${count} programs up`;
  const total = rows.reduce((sum, r) => sum + r.rssMb, 0);
  return `suite health: ${count} programs up, rss ${total} MB (${rows.map((r) => `${r.name} ${r.rssMb}`).join(", ")})`;
}

/** The programs keeping the container from being healthy, from the status document. */
export function unhealthy(doc) {
  return Object.entries(doc.programs ?? {})
    .filter(([, s]) => !((s.phase === "running" && s.ready) || s.phase === "done"))
    .map(([name, s]) => `${name} (${s.phase}${s.phase === "running" ? ", not answering" : ""})`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2] ?? process.env.SUITE_STATUS_FILE ?? "/run/foxden-suite/status.json";
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    console.error(`suite health: no status yet (${err.message})`);
    process.exit(1);
  }
  const down = unhealthy(doc);
  if (down.length > 0) {
    console.error(`suite health: waiting on ${down.join(", ")}`);
    process.exit(1);
  }
  console.log(healthyLine(doc));
}
