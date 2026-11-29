/**
 * The import plan: what `plan` writes and `apply` carries out.
 * It is JSON a person reads and edits between the two, so every field a
 * person may change is plain: a group's `companyId` and `dealId`, and a
 * file's `action`, `kind`, `audience`, `confidential`, `title`, `status`,
 * `companyId` and `dealId`; a decision's `record`; a proposal's `accept`.
 * Everything else is what the planner saw, kept so `apply` can tell what
 * changed since.
 */

export const PLAN_FORMAT = "fennec-client-import-plan";
export const PLAN_VERSION = 1;

export type Action = "import" | "skip" | "refuse";
export type Audience = "internal" | "client";

export interface PlanCandidate {
  id: string;
  name: string;
  how: string;
}

export interface PlanFile {
  /** Relative to the group's folder, with `/` separators; a folder taken whole ends in `/`. */
  path: string;
  action: Action;
  /** The rule that decided, a stable id (`credential-name`, `source-tree`, `duplicate`, `import`...). */
  rule: string;
  reason: string;
  sizeBytes?: number;
  sha256?: string;
  /** For a folder taken whole: how many files it holds (counted, never read). */
  fileCount?: number;
  /** For a folder refused whole: credential files found by name while counting it, named and never opened. */
  credentialFiles?: string[];
  title?: string;
  kind?: string;
  /** The kind the planner guessed; a `kind` that differs is a person's correction and is sent as chosen. */
  guessedKind?: string;
  audience?: Audience;
  confidential?: boolean;
  confidentialReason?: string;
  status?: "approved" | "sent" | "received";
  /** A Markdown or text file whose words are this document's text, the file itself being its rendering. */
  textFrom?: string;
  /** How this file was matched to the group's company, when the folder was not. */
  matchedBy?: string;
  /** A person's override of the group's company or deal, for this file alone. */
  companyId?: string | null;
  dealId?: string | null;
  /** What the record already holds for this file (by its checksum or its source), when it does. */
  existingDocumentId?: string;
  /**
   * A variant of another file in this folder (`deck-v2.pdf` of `deck.pdf`): the path of the chain's first file,
   * whose document this file becomes a version of. Delete it to import the file as a document of its own.
   */
  versionOf?: string;
  /** Its place in the chain, oldest first by date modified: 1 is the file the document starts from. */
  versionRank?: number;
}

export interface PlanDecision {
  /** The file it was read from, relative to the group's folder, and its place in it. */
  from: string;
  index: number;
  topics: string[];
  topicsGuessed: boolean;
  /** How each topic the file named (or the decision's words) was put on this instance's list: correct `topics` where it is wrong. */
  topicMapping: Array<{ from: string; to: string; how: string }>;
  decision: string;
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  source: string;
  scope: "deal" | "company" | "global";
  /** Whether `apply` records it. False when something a person must supply is missing. */
  record: boolean;
  note?: string;
}

export interface PlanProposal {
  type: "nda_signed";
  /** The signed agreement, relative to the group's folder. */
  file: string;
  dealId: string | null;
  happenedAt: string;
  evidence: string;
  /** Never done unless a person sets this to true. */
  accept: false | true;
  note?: string;
}

export interface PlanGroup {
  /** The folder the person pointed at, absolute. */
  root: string;
  /** This group's folder, relative to the root ("" for the root itself). */
  folder: string;
  companyId: string | null;
  companyName: string | null;
  match: string;
  candidates: PlanCandidate[];
  dealId: string | null;
  dealTitle: string | null;
  dealMatch: string;
  dealCandidates?: Array<{ id: string; title: string }>;
  files: PlanFile[];
  decisions: PlanDecision[];
  proposals: PlanProposal[];
}

export interface Plan {
  format: typeof PLAN_FORMAT;
  version: typeof PLAN_VERSION;
  createdAt: string;
  /** Where the companies came from: an instance's MCP URL, or a company list file for an offline plan. */
  against: string;
  instance: { maxBytes: number; documentKinds: string[]; decisionTopics: Array<{ value: string; label: string | null }> };
  roots: string[];
  groups: PlanGroup[];
}
