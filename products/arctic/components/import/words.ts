import type { ImportState, MeetingImport } from "@/lib/types";
import { ORIGIN_META } from "@/lib/import/origin";

/** `uploadPercent` is the browser's own count, ahead of the server's. */
export function importStateWords(state: ImportState, uploadPercent?: number): string {
  switch (state) {
    case "uploading":
      return uploadPercent === undefined ? "Uploading" : `Uploading ${uploadPercent}%`;
    case "queued":
      return "Waiting to start";
    case "converting":
      return "Converting";
    case "transcribing":
      return "Transcribing";
    case "done":
      return "Done";
    case "failed":
      return "Failed";
  }
}

export function percentOf(done: number | undefined, total: number | undefined): number | undefined {
  if (done === undefined || !total || total <= 0) return undefined;
  return Math.min(100, Math.floor((done / total) * 100));
}

export function importSourceLine(imp: Pick<MeetingImport, "kind">): string {
  return `${imp.kind === "drive" || imp.kind === "link" ? "Imported from " : ""}${ORIGIN_META[imp.kind].label}`;
}
