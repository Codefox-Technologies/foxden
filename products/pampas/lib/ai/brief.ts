import { createHash } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod/v3";
import { clampForModel, type LlmClient } from "@codefox/shared/ai";
import { dataBlock, type AnswerRow } from "@/lib/ai/boundary";
import { BRIEF_HEADINGS, BRIEF_SECTIONS } from "@/lib/ai/brief-shape";
import { verifyCitations } from "@/lib/ai/cite";
import { PROMPT_VERSION, SYSTEM } from "@/lib/ai/prompts/brief";
import type { AiRunKey } from "@/lib/ai/runs";
import { themeSchema } from "@/lib/ai/summarise";
import { gatewayRefusal } from "@/lib/ai/words";

// Re-exported so server-side consumers and the tests keep one import; the
// client card imports the shape module directly (see brief-shape.ts).
export { BRIEF_HEADINGS, BRIEF_SECTIONS };

const VALUE_MAX_CHARS = 2_000;

const sectionSchema = z.object({
  text: z.string().trim().max(2_000),
  claims: z.array(themeSchema).max(12).default([]),
}).strict();

/** Key insertion order is intentional: it is also the specification's display order. */
export const briefArtifactSchema = z.object({
  situation: sectionSchema,
  outcomeSought: sectionSchema,
  constraints: sectionSchema,
  risks: sectionSchema,
  unknowns: sectionSchema,
  recommendedNextStep: sectionSchema,
}).strict();

export type BriefSections = z.infer<typeof briefArtifactSchema>;
export type BriefArtifact = BriefSections & { responseId: string };

const EMPTY_SECTIONS: BriefSections = {
  situation: { text: "", claims: [] },
  outcomeSought: { text: "", claims: [] },
  constraints: { text: "", claims: [] },
  risks: { text: "", claims: [] },
  unknowns: { text: "", claims: [] },
  recommendedNextStep: { text: "", claims: [] },
};

export interface ParsedBrief {
  artifact: BriefArtifact;
  dropped: number;
  malformed: boolean;
}

type StoredBrief = ParsedBrief;

export type BriefResult =
  | ({ status: "ready"; cached: boolean; markdown: string } & StoredBrief)
  | { status: "unavailable"; reason: string };

export interface BriefOptions {
  client?: LlmClient;
  force?: boolean;
  /** The Pampas user the call is for, whom Codefox Admin meters it on. Nothing else about them leaves. */
  externalUserId?: string;
}

const claimJsonSchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    responseId: { type: "string" },
    fieldKey: { type: "string" },
    quote: { type: "string" },
  },
  required: ["text", "responseId", "fieldKey"],
  additionalProperties: false,
};

const sectionJsonSchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    claims: { type: "array", maxItems: 12, items: { $ref: "#/$defs/claim" } },
  },
  required: ["text", "claims"],
  additionalProperties: false,
};

export const responseBriefSchema = {
  name: "response_brief",
  schema: {
    type: "object",
    properties: {
      situation: sectionJsonSchema,
      outcomeSought: sectionJsonSchema,
      constraints: sectionJsonSchema,
      risks: sectionJsonSchema,
      unknowns: sectionJsonSchema,
      recommendedNextStep: sectionJsonSchema,
    },
    required: [...BRIEF_SECTIONS],
    additionalProperties: false,
    $defs: { claim: claimJsonSchema },
  },
};

/** A brief has a response scope, not a synthetic ResponseFilter. */
export function briefScopeHash(responseId: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["brief", responseId]))
    .digest("hex")
    .slice(0, 32);
}

function emptyArtifact(responseId: string): BriefArtifact {
  return { ...EMPTY_SECTIONS, responseId };
}

/** Parse and verify model output without touching the network or database. */
export function briefFromCompletion(text: string, rows: AnswerRow[], responseId: string): ParsedBrief {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { artifact: emptyArtifact(responseId), dropped: 0, malformed: true };
  }

  const parsed = briefArtifactSchema.safeParse(value);
  if (!parsed.success) return { artifact: emptyArtifact(responseId), dropped: 0, malformed: true };

  let dropped = 0;
  const verified = Object.fromEntries(BRIEF_SECTIONS.map((key) => {
    const result = verifyCitations(parsed.data[key].claims, rows);
    dropped += result.dropped;
    return [key, { ...parsed.data[key], claims: result.kept }];
  })) as BriefSections;
  return { artifact: { ...verified, responseId }, dropped, malformed: false };
}

function markdownText(value: string): string {
  const escaped = value
    .replace(/\r?\n/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  // Keep respondent-supplied fake headings/list markers inside the paragraph
  // started by this renderer, both here and in a copied CommonMark document.
  return /^(#|[-*+])\s/.test(escaped) ? `\u200b${escaped}` : escaped;
}

/**
 * Render the brief in its fixed Pulse Discovery order, safe for Markdown
 * display or plain-text delivery. This export path is the ONLY escaper: the
 * artifact keeps raw text, and the card renders those raw fields itself.
 */
export function briefToMarkdown(artifact: BriefArtifact): string {
  const blocks = BRIEF_SECTIONS.map((key) => {
    const section = artifact[key];
    const lines = [`# ${BRIEF_HEADINGS[key]}`];
    if (section.text) lines.push("", markdownText(section.text));
    for (const claim of section.claims) {
      const citation = `${claim.responseId} / ${claim.fieldKey}`;
      lines.push("", `- ${markdownText(claim.text)} (${markdownText(citation)})`);
      if (claim.quote) lines.push(`- “${markdownText(claim.quote)}”`);
    }
    return lines.join("\n");
  });
  return [...blocks, `Originating response: ${markdownText(artifact.responseId)}`].join("\n\n");
}

/** Fetch this submitted response's evidence, reuse an equivalent run, or persist a verified brief. */
export async function briefResponse(
  formId: string,
  responseId: string,
  opts: BriefOptions = {},
): Promise<BriefResult> {
  const [clientModule, runsModule, dbModule, schemaModule] = await Promise.all([
    import("@/lib/ai/client"),
    import("@/lib/ai/runs"),
    import("@/lib/db/client"),
    import("@/lib/db/schema"),
  ]);
  const { aiAvailableForForm, aiNotReadyReason, llmClient } = clientModule;
  const { cachedRun, recordRun } = runsModule;
  const { db } = dbModule;
  const { answers, forms, responses } = schemaModule;

  const [row] = await db.select({
    settings: forms.settings,
    passwordHash: forms.passwordHash,
    responsesRevision: forms.responsesRevision,
  })
    .from(responses)
    .innerJoin(forms, eq(forms.id, responses.formId))
    .where(and(
      eq(responses.id, responseId),
      eq(responses.formId, formId),
      inArray(responses.status, ["submitted", "edited"]),
      isNull(responses.deletedAt),
    ))
    .limit(1);
  if (!row) return { status: "unavailable", reason: "response_not_submitted" };
  if (!aiAvailableForForm(row.settings, row.passwordHash !== null)) return { status: "unavailable", reason: "not_configured" };

  const key: AiRunKey = {
    formId,
    feature: "brief",
    filterHash: briefScopeHash(responseId),
    responsesRevision: row.responsesRevision,
    promptVersion: PROMPT_VERSION,
  };
  if (!opts.force) {
    const hit = await cachedRun<StoredBrief>(key);
    if (hit) return { status: "ready", ...hit, markdown: briefToMarkdown(hit.artifact), cached: true };
  }
  // A cached brief costs nothing; a new one needs the model. Connected to Admin is
  // not enough: ask whether it would serve the `best` tier now (a fresh install
  // has no model for Pampas). An injected client is a test's.
  if (!opts.client) {
    const notReady = await aiNotReadyReason("best");
    if (notReady) return { status: "unavailable", reason: notReady };
  }

  const selected = await db.select({
    responseId: answers.responseId,
    fieldKey: answers.fieldKey,
    text: answers.text,
    value: answers.value,
  })
    .from(answers)
    .where(and(eq(answers.formId, formId), eq(answers.responseId, responseId)))
    .orderBy(answers.id);

  const rows: AnswerRow[] = selected.flatMap((answer) => {
    const value = answer.text ?? (answer.value === null ? null : JSON.stringify(answer.value));
    return value === null ? [] : [{
      responseId: answer.responseId,
      fieldKey: answer.fieldKey,
      value: clampForModel(value, VALUE_MAX_CHARS),
    }];
  });
  const client = opts.client ?? llmClient();

  try {
    const detail = await client.completeDetailed({
      system: SYSTEM,
      user: dataBlock(rows),
      tier: "best",
      maxTokens: 2048,
      temperature: 0.2,
      schema: responseBriefSchema,
      ...(opts.externalUserId ? { externalUserId: opts.externalUserId } : {}),
    });
    const parsed = briefFromCompletion(detail.text, rows, responseId);
    await recordRun(key, { ...detail, tier: "best" }, [responseId], parsed);
    return { status: "ready", ...parsed, markdown: briefToMarkdown(parsed.artifact), cached: false };
  } catch (error) {
    // Admin's refusal is said as itself; anything else is worth one retry.
    return { status: "unavailable", reason: gatewayRefusal(error) ?? "request_failed" };
  }
}
