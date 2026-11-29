import type { ImportState, MeetingImport } from "@/lib/types";
import { meetingOrigin, ORIGIN_META } from "@/lib/import/origin";

/** An import's step in words. `uploadPercent` is the browser's own count, which runs ahead of the server's. */
export function importStateWords(state: ImportState, uploadPercent?: number): string {
  switch (state) {
    case "uploading":
      return uploadPercent === undefined ? "Uploading" : `Uploading ${uploadPercent}%`;
    case "queued":
      return "Waiting to start";
    case "fetching":
      return "Downloading";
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

/** The quiet line on a finished import: where the recording came from. Words come from `ORIGIN_META`. */
export function importSourceLine(imp: Pick<MeetingImport, "kind" | "sourceUrl" | "sourceKey">): string {
  const origin = meetingOrigin({ source: "import", import: imp as MeetingImport });
  switch (origin) {
    case "upload":
    case "recording":
      return ORIGIN_META[origin].label;
    case "web":
      return "Imported from a web link";
    default:
      return `Imported from ${ORIGIN_META[origin].label}`;
  }
}
