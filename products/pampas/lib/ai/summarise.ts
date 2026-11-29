import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { clampForModel, type LlmClient } from "@codefox/shared/ai";
import { dataBlock, type AnswerRow } from "@/lib/ai/boundary";
import { verifyCitations } from "@/lib/ai/cite";
import { PROMPT_VERSION, SYSTEM } from "@/lib/ai/prompts/summarise";
import type { AiRunKey } from "@/lib/ai/runs";
import { gatewayRefusal } from "@/lib/ai/words";
import { filterHash, responseFilterWhere, type ResponseFilter } from "@/lib/responses/filter";

export const SUMMARISE_MAX_ROWS = 400;
const VALUE_MAX_CHARS = 2_000;

export const themeSchema = z.object({
  text: z.string().trim().min(1).max(400),
  responseId: z.string(),
  fieldKey: z.string(),
  quote: z.string().max(600).optional(),
});

export const artifactSchema = z.object({
  themes: z.array(themeSchema).max(12).default([]),
  outliers: z.array(themeSchema).max(6).default([]),
  perQuestion: z.array(z.object({
    fieldKey: z.string(), text: z.string().trim().min(1).max(300),
  })).max(50).default([]),
  nps: z.object({ text: z.string().max(400) }).optional(),
}).strict();

export type SummaryArtifact = z.infer<typeof artifactSchema>;

const EMPTY_ARTIFACT: SummaryArtifact = { themes: [], outliers: [], perQuestion: [] };

export interface ParsedSummary {
  artifact: SummaryArtifact;
  dropped: number;
  malformed: boolean;
}

interface StoredSummary extends ParsedSummary {
  responses: number;
}

export type SummariseResult =
  | ({ status: "ready"; cached: boolean; empty?: true } & StoredSummary)
  | { status: "unavailable"; reason: string };

export interface SummariseOptions {
  client?: LlmClient;
  force?: boolean;
  /** The Pampas user the call is for, whom Codefox Admin meters it on. Nothing else about them leaves. */
  externalUserId?: string;
}

const responseArtifactSchema = {
  name: "response_summary",
  schema: {
    type: "object",
    properties: {
      themes: { type: "array", maxItems: 12, items: { $ref: "#/$defs/claim" } },
      outliers: { type: "array", maxItems: 6, items: { $ref: "#/$defs/claim" } },
      perQuestion: {
        type: "array", maxItems: 50,
        items: {
          type: "object",
          properties: { fieldKey: { type: "string" }, text: { type: "string" } },
          required: ["fieldKey", "text"], additionalProperties: false,
        },
      },
      nps: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"], additionalProperties: false,
      },
    },
    required: ["themes", "outliers", "perQuestion"],
    additionalProperties: false,
    $defs: {
      claim: {
        type: "object",
        properties: {
          text: { type: "string" }, responseId: { type: "string" },
          fieldKey: { type: "string" }, quote: { type: "string" },
        },
        required: ["text", "responseId", "fieldKey"], additionalProperties: false,
      },
    },
  },
};

/** Parse and verify model output without touching the network or database. */
export function summariseFromCompletion(text: string, rows: AnswerRow[]): ParsedSummary {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { artifact: EMPTY_ARTIFACT, dropped: 0, malformed: true };
  }

  const parsed = artifactSchema.safeParse(value);
  if (!parsed.success) return { artifact: EMPTY_ARTIFACT, dropped: 0, malformed: true };

  const themes = verifyCitations(parsed.data.themes, rows);
  const outliers = verifyCitations(parsed.data.outliers, rows);
  return {
    artifact: { ...parsed.data, themes: themes.kept, outliers: outliers.kept },
    dropped: themes.dropped + outliers.dropped,
    malformed: false,
  };
}

/** Fetch the filtered evidence, reuse an equivalent run, or ask the model and persist its verified artifact. */
export async function summariseResponses(
  formId: string,
  filter: ResponseFilter,
  opts: SummariseOptions = {},
): Promise<SummariseResult> {
  // Deleted responses never leave for a model: a respondent who erased their answers erased them from this too.
  if (filter.filter === "deleted") return { status: "unavailable", reason: "deleted_responses" };
  const [clientModule, runsModule, dbModule, schemaModule] = await Promise.all([
    import("@/lib/ai/client"),
    import("@/lib/ai/runs"),
    import("@/lib/db/client"),
    import("@/lib/db/schema"),
  ]);
  const { aiAvailableForForm, aiNotReadyReason, llmClient } = clientModule;
  const { cachedRun, recordRun } = runsModule;
  const { db } = dbModule;
  const { answers, forms, formVersions, responses } = schemaModule;
  const [form] = await db.select({
    settings: forms.settings,
    passwordHash: forms.passwordHash,
    testMode: forms.testMode,
    responsesRevision: forms.responsesRevision,
  }).from(forms).where(eq(forms.id, formId)).limit(1);
  if (!form) return { status: "unavailable", reason: "form_not_found" };
  if (!aiAvailableForForm(form.settings, form.passwordHash !== null)) return { status: "unavailable", reason: "not_configured" };
  // Connected to Admin is not enough: ask whether it would serve the `best` tier
  // now (a fresh install has no model for Pampas). An injected client is a test's.
  if (!opts.client) {
    const notReady = await aiNotReadyReason("best");
    if (notReady) return { status: "unavailable", reason: notReady };
  }

  const key: AiRunKey = {
    formId,
    feature: "summarise",
    filterHash: filterHash(filter),
    responsesRevision: form.responsesRevision,
    promptVersion: PROMPT_VERSION,
  };
  if (!opts.force) {
    const hit = await cachedRun<StoredSummary>(key);
    if (hit) return { status: "ready", ...hit, cached: true };
  }

  const selected = await db.select({
    responseId: answers.responseId,
    fieldKey: answers.fieldKey,
    value: answers.value,
  })
    .from(answers)
    .innerJoin(responses, eq(responses.id, answers.responseId))
    .innerJoin(formVersions, eq(formVersions.id, answers.versionId))
    .where(and(
      eq(answers.formId, formId),
      responseFilterWhere(formId, filter, { testMode: form.testMode }),
      sql`exists (
        select 1 from jsonb_array_elements(${formVersions.definition}->'fields') as field
        where field->>'key' = ${answers.fieldKey}
          and field->>'type' in ('long_text', 'short_text', 'opinion_scale')
      )`,
    ))
    .orderBy(desc(responses.submittedAt), desc(responses.updatedAt), desc(answers.id))
    .limit(SUMMARISE_MAX_ROWS);

  const rows: AnswerRow[] = selected.flatMap((row) => {
    if (row.value === null || !["string", "number"].includes(typeof row.value)) return [];
    return [{ responseId: row.responseId, fieldKey: row.fieldKey, value: clampForModel(String(row.value), VALUE_MAX_CHARS) }];
  });
  const responseIds = [...new Set(rows.map((row) => row.responseId))];
  // No evidence → no model call and no AiRun row; the UI shows its empty state.
  if (responseIds.length === 0) {
    return { status: "ready", cached: false, empty: true, artifact: EMPTY_ARTIFACT, dropped: 0, malformed: false, responses: 0 };
  }
  const client = opts.client ?? llmClient();

  try {
    const detail = await client.completeDetailed({
      system: SYSTEM,
      user: dataBlock(rows),
      tier: "best",
      maxTokens: 4096,
      temperature: 0.2,
      schema: responseArtifactSchema,
      ...(opts.externalUserId ? { externalUserId: opts.externalUserId } : {}),
    });
    const parsed = summariseFromCompletion(detail.text, rows);
    const stored: StoredSummary = { ...parsed, responses: responseIds.length };
    await recordRun(key, { ...detail, tier: "best" }, responseIds, stored);
    return { status: "ready", ...stored, cached: false };
  } catch (error) {
    // Admin's refusal (switched off, at its limit, no routed model) is said as
    // itself; anything else is a failed call worth one retry.
    return { status: "unavailable", reason: gatewayRefusal(error) ?? "request_failed" };
  }
}
