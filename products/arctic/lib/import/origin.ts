import type { ImportSourceKind, Meeting } from "@/lib/types";

/** Where a meeting came from, for the flag on its row and the Source filter. Client-safe. */
export type MeetingOrigin = "notetaker" | "upload" | "recording" | "drive" | "youtube" | "vimeo" | "loom" | "web";

/** `label` is the long form (titles, headers), `short` fits a chip. */
export const ORIGIN_META: Record<MeetingOrigin, { label: string; short: string }> = {
  notetaker: { label: "Recorded by the notetaker", short: "Notetaker" },
  upload: { label: "Uploaded file", short: "Uploaded" },
  recording: { label: "Recorded in Arctic", short: "Recorded" },
  drive: { label: "Google Drive", short: "Drive" },
  youtube: { label: "YouTube", short: "YouTube" },
  vimeo: { label: "Vimeo", short: "Vimeo" },
  loom: { label: "Loom", short: "Loom" },
  web: { label: "Web link", short: "Link" },
};

const HOSTED: ReadonlyArray<{ origin: "youtube" | "vimeo" | "loom"; hosts: readonly string[] }> = [
  { origin: "youtube", hosts: ["youtube.com", "youtu.be"] },
  { origin: "vimeo", hosts: ["vimeo.com"] },
  { origin: "loom", hosts: ["loom.com"] },
];

function hostedOrigin(imp: { sourceKey?: string; sourceUrl?: string }): MeetingOrigin {
  for (const { origin } of HOSTED) if (imp.sourceKey?.startsWith(`${origin}:`)) return origin;
  if (imp.sourceUrl) {
    try {
      const host = new URL(imp.sourceUrl).hostname.replace(/^www\./, "");
      for (const { origin, hosts } of HOSTED) {
        if (hosts.some((h) => host === h || host.endsWith(`.${h}`))) return origin;
      }
    } catch {
      // Not a URL: a plain web link.
    }
  }
  return "web";
}

export function meetingOrigin(m: Pick<Meeting, "source" | "import">): MeetingOrigin {
  const imp = m.import;
  if (m.source !== "import" || !imp) return "notetaker";
  switch (imp.kind) {
    case "upload":
      return "upload";
    case "recording":
      return "recording";
    case "drive":
      return "drive";
    case "link":
      return hostedOrigin(imp);
  }
}

/** The Source filter: notetaker, any import, or one way of importing. */
export const SOURCE_FILTERS = ["notetaker", "imported", "upload", "recording", "drive", "link"] as const;
export type SourceFilter = (typeof SOURCE_FILTERS)[number];

export function isSourceFilter(v: unknown): v is SourceFilter {
  return typeof v === "string" && (SOURCE_FILTERS as readonly string[]).includes(v);
}

export const SOURCE_FILTER_LABEL: Record<SourceFilter, string> = {
  notetaker: "Notetaker",
  imported: "Imported",
  upload: "Uploaded",
  recording: "Recorded in Arctic",
  drive: "Google Drive",
  link: "Link",
};

export function matchesSourceFilter(m: Pick<Meeting, "source" | "import">, f: SourceFilter): boolean {
  const imported = m.source === "import" && !!m.import;
  if (f === "notetaker") return !imported;
  if (!imported) return false;
  if (f === "imported") return true;
  return m.import?.kind === (f satisfies ImportSourceKind);
}
