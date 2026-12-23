import type { Meeting } from "@/lib/types";

/** Client-safe. */
export type MeetingOrigin = "notetaker" | "upload" | "recording" | "drive" | "link" | "tab";

/** `label` is the long form, `short` fits a chip. */
export const ORIGIN_META: Record<MeetingOrigin, { label: string; short: string }> = {
  notetaker: { label: "Recorded by the notetaker", short: "Notetaker" },
  upload: { label: "Uploaded file", short: "Uploaded" },
  recording: { label: "Recorded here", short: "Recorded" },
  drive: { label: "Google Drive", short: "Drive" },
  link: { label: "Web link", short: "Link" },
  tab: { label: "Transcribed from a browser tab", short: "Browser tab" },
};

export function meetingOrigin(m: Pick<Meeting, "source" | "import">): MeetingOrigin {
  if (m.source === "tab") return "tab";
  const imp = m.import;
  if (m.source !== "import" || !imp) return "notetaker";
  return imp.kind;
}
