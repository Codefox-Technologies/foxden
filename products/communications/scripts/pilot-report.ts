import { formatPilotReport, pilotReport } from "@/lib/ai/pilot-report";
import { config } from "@/lib/config";
import { createDatabase } from "@/lib/db/client";

// Prints content-free pilot counts for the configured database. Window start
// comes from PILOT_SINCE (ISO date or datetime); the default is the last seven days.
const sinceInput = process.env.PILOT_SINCE?.trim();
const since = sinceInput ? new Date(sinceInput) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
if (Number.isNaN(since.getTime())) throw new Error("PILOT_SINCE must be an ISO date or datetime");
const connection = createDatabase(config().DATABASE_URL);
try {
  console.log(formatPilotReport(await pilotReport(connection.db, { since })));
} finally {
  await connection.close();
}
