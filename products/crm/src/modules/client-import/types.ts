/**
 * JSON a person edits between `plan` and `apply`: a group's `companyId` and `dealId`; a file's `action`,
 * `kind`, `audience`, `confidential`, `title`, `status`, `companyId` and `dealId`; a decision's `record`;
 * a proposal's `accept`. Everything else is what the planner saw, kept so `apply` can tell what changed
 * since.
 */

export const PLAN_FORMAT = "fennec-client-import-plan";
export const PLAN_VERSION = 1;

type Action = "import" | "skip" | "refuse";
type Audience = "internal" | "client";

export interface PlanCandidate {
  id: string;
  name: string;
  how: string;
}

export interface PlanFile {
  /** Relative to the group's folder, with `/` separators; a folder taken whole ends in `/`. */
  path: string;
  action: Action;
  /** A stable id (`credential-name`, `source-tree`, `duplicate`, `import`). */
  rule: string;
  reason: string;
  sizeBytes?: number;
  sha256?: string;
  /** For a folder taken whole; counted, never read. */
  fileCount?: number;
  /** For a folder refused whole; named and never opened. */
  credentialFiles?: string[];
  title?: string;
  kind?: string;
  /** A `kind` that differs is a person's correction and is sent as chosen. */
  guessedKind?: string;
  audience?: Audience;
  confidential?: boolean;
  confidentialReason?: string;
  status?: "approved" | "sent" | "received";
  /** A Markdown or text file whose words are this document's text, the file itself being its rendering. */
  textFrom?: string;
  /** Set when the folder itself was not matched. */
  matchedBy?: string;
  /** A person's override of the group's, for this file alone. */
  companyId?: string | null;
  dealId?: string | null;
  /** By its checksum or its source. */
  existingDocumentId?: string;
  /**
   * The path of the chain's first file, whose document this file becomes a version of. Delete it to import
   * the file as a document of its own.
   */
  versionOf?: string;
  /** Oldest first by date modified: 1 is the file the document starts from. */
  versionRank?: number;
}

export interface PlanDecision {
  /** The file it was read from, relative to the group's folder, and its place in it. */
  from: string;
  index: number;
  topics: string[];
  topicsGuessed: boolean;
  /** Correct `topics` where this is wrong. */
  topicMapping: Array<{ from: string; to: string; how: string }>;
  decision: string;
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  source: string;
  scope: "deal" | "company" | "global";
  /** False when something a person must supply is missing. */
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
  /** An instance's address, or a company list file for an offline plan. */
  against: string;
  instance: { maxBytes: number; documentKinds: string[]; decisionTopics: Array<{ value: string; label: string | null }> };
  roots: string[];
  groups: PlanGroup[];
}
