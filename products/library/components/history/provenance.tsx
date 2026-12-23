import type { ReactNode } from "react";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import type { VersionRow } from "@/lib/pages/queries";
import { isAiWrite } from "@/lib/history/history";

/**
 * An AI's write, an import, a folder sync and a PDF export are machine lines. A person's own edit, a
 * restore, an accepted suggestion and a rename are a person's.
 */
const MACHINE: Partial<Record<VersionRow["channel"], string>> = { sync: "Folder sync", render: "PDF export" };

/** A version an import wrote, and nothing else: "From git" where it kept its commit, else "Copied in". */
type Made = Pick<VersionRow, "channel" | "mcpSessionId"> & { sourceCommit?: string | null };
const copied = (v: Made) => (v.sourceCommit ? "From git" : "Copied in");

/**
 * Null when a person wrote it. An AI write names its client when known ("Written by Claude"), never the
 * channel it came through.
 */
export function machineWord(v: Made, client?: string | null): string | null {
  if (isAiWrite(v)) return `Written by ${client ?? "an AI"}`;
  return v.channel === "import" ? copied(v) : (MACHINE[v.channel] ?? null);
}

/** Null for a person's version. `compact` is a span, for inside a line of its own. */
export function VersionMachineLine({ version, client, when, dateTime, compact = false, children }: { version: Made & Pick<VersionRow, "authors">; client?: string | null; when?: ReactNode; dateTime?: string; compact?: boolean; children?: ReactNode }) {
  const word = machineWord(version, client);
  if (!word) return null;
  const who = version.authors.map(authorLabel).join(", ");
  const what = who || children != null ? (
    <span>
      {who && `${isAiWrite(version) ? "for" : version.channel === "import" ? "written by" : "by"} ${who}`}
      {who && children != null && " · "}
      {children}
    </span>
  ) : undefined;
  return (
    <MachineLine by={word} when={when} dateTime={dateTime} compact={compact}>
      {what}
    </MachineLine>
  );
}

/**
 * Drops a git author's address and the "(imported)" Library adds: "Sam <sam@example.com> (imported)" reads
 * "Sam".
 */
export function authorLabel(author: string): string {
  return author.replace(/ \(imported\)$/, "").replace(/\s*<[^<>]*>\s*/g, " ").trim() || author;
}

/** Drops an import's "(git author: Sam <sam@example.com>)" and any other address in angle brackets. */
export function noteLabel(note: string): string {
  return note.replace(/\s*\(git author:[^)]*\)/g, "").replace(/\s*<[^<>\s]+@[^<>\s]+>/g, "").trim();
}

export function madeBy(v: Made & Pick<VersionRow, "authors">): { label: string; who: string[] } {
  const who = v.authors.map(authorLabel);
  // An import's author wrote the words; whoever ran it is on the version's record, never named as if they imported.
  const label = isAiWrite(v) ? "Written by an AI for" : v.channel === "import" ? `${copied(v)}, written by` : v.channel === "sync" ? "Synced by" : v.channel === "render" ? "Exported by" : "Edited by";
  return { label, who };
}
