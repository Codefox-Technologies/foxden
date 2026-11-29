export type KnowledgeAudience = "external" | "internal";
export type KnowledgeState = "draft" | "published" | "withdrawn" | "superseded";
export type KnowledgeChunk = { id: string; versionId: string; ordinal: number; page: number | null; text: string };
export type KnowledgeVersion = { id: string; sourceId: string; number: number; title: string; audience: KnowledgeAudience; state: KnowledgeState; effectiveFrom: string | null; effectiveUntil: string | null; filename: string; mediaType: string; byteLength: number; sha256: string; createdAt: string; publishedAt: string | null };
// One recorded state change of a version: who moved it, when, and the window it carried.
export type KnowledgeVersionEvent = { state: KnowledgeState; actorName: string; at: string; effectiveFrom: string | null; effectiveUntil: string | null };
export type KnowledgeSource = { id: string; inboxId: string; revision: number; title: string; publishedVersion: KnowledgeVersion | null; versions: KnowledgeVersion[]; nextVersionBefore: number | null };
export type KnowledgeSourceSummary = Omit<KnowledgeSource, "versions" | "nextVersionBefore"> & { latestVersion: KnowledgeVersion | null; publishedVersion: KnowledgeVersion | null };
// effectiveFrom/effectiveUntil are the publication window as ISO timestamps, like KnowledgeVersion.
export type KnowledgeEvidence = KnowledgeChunk & { sourceId: string; title: string; versionNumber: number; audience: KnowledgeAudience; effectiveFrom: string; effectiveUntil: string | null };
// A staff search hit: one chunk of a source's published or draft version.
// snippet marks matched words between \u0002 and \u0003; live means the
// assistant may cite it to visitors right now.
export type KnowledgePassage = { chunkId: string; ordinal: number; page: number | null; snippet: string; sourceId: string; inboxId: string; title: string; versionId: string; versionNumber: number; state: KnowledgeState; audience: KnowledgeAudience; effectiveFrom: string | null; effectiveUntil: string | null; matched: number; live: boolean };
export type ImportKnowledgeInput = { inboxId: string; sourceId?: string; expectedRevision?: number; title: string; audience: KnowledgeAudience; filename: string; mediaType: string; bytes: Uint8Array };
export type ExtractedPage = { page: number | null; text: string };
