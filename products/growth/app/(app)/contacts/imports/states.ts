import type { ImportState } from "@/lib/db/schema";

export const IMPORT_STATE: Record<ImportState, { label: string; tone: "quiet" | "info" | "success" | "danger" }> = {
  draft: { label: "Waiting for its columns", tone: "quiet" },
  queued: { label: "Starting", tone: "info" },
  running: { label: "Importing", tone: "info" },
  done: { label: "Done", tone: "success" },
  failed: { label: "Stopped", tone: "danger" },
};
