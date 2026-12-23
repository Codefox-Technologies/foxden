import {
  readCsrcTopologyTrace,
  replayCsrcTopologyTrace,
} from "../worker/csrcTrace.js";

const args = process.argv.slice(2);
const allowIncomplete = args.includes("--allow-incomplete");
const path = args.find((arg) => !arg.startsWith("--"));

if (!path) {
  console.error(
    "Usage: pnpm run trace:replay <trace.jsonl|trace-directory> [--allow-incomplete]",
  );
  process.exitCode = 1;
} else {
  try {
    const trace = readCsrcTopologyTrace(path, { allowIncomplete });
    const replay = replayCsrcTopologyTrace(
      trace,
      {},
      { allowIncomplete },
    );
    const eventCounts = {
      batches: replay.events.filter((event) => event.kind === "batch")
        .length,
      domObservations: replay.events.filter(
        (event) => event.kind === "dom",
      ).length,
      attributionQueries: replay.events.filter(
        (event) => event.kind === "query",
      ).length,
    };
    // Leave out even synthetic ids and labels: this output is kept beside count-only diagnostics.
    console.log(
      JSON.stringify(
        {
          complete: replay.complete,
          eventCounts,
          queries: replay.queries.map((query) => ({
            eventIndex: query.eventIndex,
            attributed: query.attribution !== null,
            lane: query.attribution?.lane ?? null,
            confidence: query.attribution?.confidence ?? null,
            identityPresent: query.identity !== null,
          })),
          diagnostics: replay.diagnostics,
        },
        null,
        2,
      ),
    );
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "CSRC trace replay failed",
    );
    process.exitCode = 1;
  }
}
