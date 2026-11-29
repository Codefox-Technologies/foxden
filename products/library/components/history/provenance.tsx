import type { ReactNode } from "react";
import { MachineLine } from "@/packages/brand/react/MachineLine";
import type { VersionRow } from "@/lib/pages/queries";
import { isAiWrite } from "@/lib/history/history";

/**
 * Who wrote a version, as Library records it (§6.4), in den canon v9's voice for what a machine produced
 * (§7.6, the machine line): an AI's (through MCP, or carrying an MCP session), an import (git, a client's
 * folder, a mirror's commit), a folder sync, a PDF export. A person's own edit, a restore, an accepted
 * suggestion and a rename are a person's, so they are not machine lines.
 */
const MACHINE: Partial<Record<VersionRow["channel"], string>> = { sync: "Folder sync", render: "PDF export" };

/** A version an import wrote, and nothing else (den-library G4): "From git" where it kept its commit, else "Copied in". */
type Made = Pick<VersionRow, "channel" | "mcpSessionId"> & { sourceCommit?: string | null };
const copied = (v: Made) => (v.sourceCommit ? "From git" : "Copied in");

/**
 * The machine's word for this version, or null when a person wrote it. An AI write says who wrote it, its client
 * when that is known ("Written by Claude"), never the channel it came through.
 */
export function machineWord(v: Made, client?: string | null): string | null {
  if (isAiWrite(v)) return `Written by ${client ?? "an AI"}`;
  return v.channel === "import" ? copied(v) : (MACHINE[v.channel] ?? null);
}

/**
 * A machine-written version's line: the machine, then on whose behalf (an AI writes for the person whose key
 * it holds; anything else by its author) and anything the screen adds, then when. Null for a person's.
 * `compact` is the one-line form, a span, for inside a line of its own.
 */
export function VersionMachineLine({ version, client, when, dateTime, compact = false, children }: { version: Made & Pick<VersionRow, "authors">; /** The AI session's client, for an AI write. */ client?: string | null; when?: ReactNode; dateTime?: string; compact?: boolean; children?: ReactNode }) {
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
 * An author as a reader sees them: a git author's address and the "(imported)" Library adds are dropped
 * ("Sam <sam@example.com> (imported)" reads "Sam"), since the line around it already says it came in from git.
 */
export function authorLabel(author: string): string {
  return author.replace(/ \(imported\)$/, "").replace(/\s*<[^<>]*>\s*/g, " ").trim() || author;
}

/**
 * A version's note as a reader sees it: an import's "(git author: Sam <sam@example.com>)" is dropped (the row
 * names its author beside it), and any other address in angle brackets with it.
 */
export function noteLabel(note: string): string {
  return note.replace(/\s*\(git author:[^)]*\)/g, "").replace(/\s*<[^<>\s]+@[^<>\s]+>/g, "").trim();
}

/**
 * Who made a version, as a record's key facts say it (den canon v9, 4.1): the fact's label, "Edited by" for a person,
 * "Written by an AI for", "Copied in, written by", and the people under it. An imported author's "(imported)" is dropped there,
 * since the label already says so.
 */
export function madeBy(v: Made & Pick<VersionRow, "authors">): { label: string; who: string[] } {
  const who = v.authors.map(authorLabel);
  // An import's author wrote the words; whoever ran it is on the version's record, never named as if they imported.
  const label = isAiWrite(v) ? "Written by an AI for" : v.channel === "import" ? `${copied(v)}, written by` : v.channel === "sync" ? "Synced by" : v.channel === "render" ? "Exported by" : "Edited by";
  return { label, who };
}
