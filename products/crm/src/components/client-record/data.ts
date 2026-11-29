import { humanizeOption } from "@/modules/leads/constants";
import type { documentsCard } from "@/modules/client-record/documents";
import type { listDecisions } from "@/modules/client-record/decisions";
import type { OptionItem } from "@/modules/settings/option-lists";

/**
 * The client record's cards, as plain data a client component can take
 * names for kinds and topics as their option lists give them,
 * dates as ISO text, and nothing a card does not draw. Pure, so it is tested
 * on its own; the pages call it with what they read.
 */

export interface Option {
  value: string;
  label: string;
}

/** A list's names by key, archived options included, so a record holding one still reads its name. */
type Names = ReadonlyMap<string, string>;

export const namesOf = (items: readonly OptionItem[]): Names => new Map(items.map((i) => [i.key, i.label]));

/** A kind's or a topic's name: the label on its option, else the key tidied. */
export const nameOf = (names: Names | undefined, value: string): string => names?.get(value) ?? humanizeOption(value);

/** What a picker offers: the active options, in the instance's order. */
export const pickerOptions = (items: readonly OptionItem[]): Option[] => items.filter((i) => i.active).map((i) => ({ value: i.key, label: i.label }));

interface Finding {
  kind: string;
  line: number;
}

/** Why a version made its document confidential, in a sentence; null when the scan found nothing. */
export function findingsLine(findings: readonly Finding[] | null | undefined): string | null {
  if (!findings || findings.length === 0) return null;
  const kinds = [...new Set(findings.map((f) => f.kind.replace(/-/g, " ")))];
  const lines = [...new Set(findings.map((f) => f.line))].slice(0, 5);
  return `Holds what looks like a credential (${kinds.join(", ")}, line${lines.length === 1 ? "" : "s"} ${lines.join(", ")}), so it was made confidential and internal.`;
}

export interface VersionItem {
  id: string;
  version: number;
  fileName: string | null;
  contentType: string;
  sizeBytes: number;
  extraction: string;
  textChars: number;
  findings: Finding[] | null;
  note: string | null;
  createdAt: string;
  createdByName: string | null;
  createdByAgent: boolean;
}

export interface SendItem {
  id: string;
  version: number;
  channel: string;
  recipient: string;
  sentAt: string;
  sentByName: string | null;
}

export interface DocumentItem {
  id: string;
  dealId: string | null;
  kind: string;
  kindLabel: string;
  kindInferred: boolean;
  title: string;
  audience: "internal" | "client";
  confidential: boolean;
  status: "draft" | "approved" | "sent" | "received" | "retired";
  approvedVersionId: string | null;
  /** Newest first; the first is the latest. */
  versions: VersionItem[];
  /** Newest first. */
  sends: SendItem[];
  /** Its page in Library, once it moved there. */
  movedTo: string | null;
}

type CardRow = Awaited<ReturnType<typeof documentsCard>>[number];

export function documentItems(rows: readonly CardRow[], kinds: Names | undefined): DocumentItem[] {
  return rows.map((row) => ({
    id: row.id,
    dealId: row.dealId,
    kind: row.kind,
    kindLabel: nameOf(kinds, row.kind),
    kindInferred: row.kindInferred,
    title: row.title,
    audience: row.audience,
    confidential: row.confidential,
    status: row.status,
    approvedVersionId: row.approvedVersionId,
    versions: row.versions.map((v) => ({
      id: v.id,
      version: v.version,
      fileName: v.fileName,
      contentType: v.contentType,
      sizeBytes: v.sizeBytes,
      extraction: v.extraction,
      textChars: v.textChars,
      findings: v.credentialFindings,
      note: v.note,
      createdAt: new Date(v.createdAt).toISOString(),
      createdByName: v.createdByName,
      createdByAgent: v.createdByAgent,
    })),
    sends: row.sends.map((s) => ({
      id: s.id,
      version: s.version,
      channel: s.channel,
      recipient: s.recipient,
      sentAt: new Date(s.sentAt).toISOString(),
      sentByName: s.sentByName,
    })),
    movedTo: row.movedTo,
  }));
}

export interface DecisionItem {
  id: string;
  scope: "deal" | "company" | "global";
  topics: Option[];
  decision: string;
  reason: string | null;
  decidedBy: string;
  decidedAt: string;
  source: string | null;
  /** The source as a link, when it is a web address. */
  sourceHref: string | null;
  recordedByName: string | null;
  supersededBy: string | null;
  /** Still in force: neither replaced by a later decision nor retired with its deal. */
  current: boolean;
}

/** A source that is a web address, as a link; anything else stays words. */
export function sourceHref(source: string | null): string | null {
  if (!source) return null;
  try {
    const url = new URL(source.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

type DecisionRow = Awaited<ReturnType<typeof listDecisions>>["rows"][number];

export function decisionItems(rows: readonly DecisionRow[], topics: Names | undefined): DecisionItem[] {
  return rows.map((row) => ({
    id: row.id,
    scope: row.scope,
    topics: row.topics.map((t) => ({ value: t, label: nameOf(topics, t) })),
    decision: row.decision,
    reason: row.reason,
    decidedBy: row.decidedBy,
    decidedAt: new Date(row.decidedAt).toISOString(),
    source: row.source,
    sourceHref: sourceHref(row.source),
    recordedByName: row.recordedByName,
    supersededBy: row.supersededBy,
    current: !row.supersededAt,
  }));
}
