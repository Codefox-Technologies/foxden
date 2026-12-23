import type { Issue } from "@codefoxai/pampas-core";
import { generateDefinition } from "@/lib/ai/generate";
import { EXTRACT_MAX_CHARS } from "@/lib/ai/extract";
import { PROMPT_VERSION as GENERATE_PROMPT_VERSION } from "@/lib/ai/prompts/generate";
import { recordRun } from "@/lib/ai/runs";
import { aiUnavailableIssue } from "@/lib/ai/words";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { db } from "@/lib/db/client";
import { DefinitionInvalid, importDefinition } from "@/lib/forms/service";

interface GenerateFormRequest {
  name: string;
  key: string;
  prompt: string;
  /** Reference text the caller already extracted (an uploaded file, pasted notes). */
  documentText?: string;
  /** True when `documentText` was already truncated by the caller's extraction. */
  documentTruncated?: boolean;
  actor: Actor;
}

type GenerateFormResult =
  | { ok: true; formId: string; key: string; stripped: string[]; notes: string[]; dropped: number }
  | { ok: false; code: GenerateFormErrorCode; message: string; issues?: Issue[] };

type GenerateFormErrorCode =
  | "ai_unavailable"
  | "generation_failed"
  | "definition_invalid"
  | "key_in_use";

function issueText(issues: { path: string; message: string }[]): string {
  return issues.map((issue) => `${issue.path || "$"}: ${issue.message}`).join("\n");
}

/** Stable per-content run key. */
function generationFilterHash(prompt: string, documentText?: string): string {
  const contentHash = sha256Hex(`${prompt}${documentText ?? ""}`);
  return sha256Hex(JSON.stringify(["generate", GENERATE_PROMPT_VERSION, contentHash])).slice(0, 32);
}

export async function generateForm(req: GenerateFormRequest): Promise<GenerateFormResult> {
  const documentText = req.documentText || undefined;
  const generated = await generateDefinition({
    prompt: req.prompt,
    documentText,
  }, {
    // The person generating: Admin meters the call on them.
    externalUserId: req.actor.type === "user" ? req.actor.id : undefined,
  });
  if (!generated.ok || !generated.definition) {
    // AI never ran (not connected to Admin, or Admin refused): not a draft
    // that failed to validate, and not something a retry changes.
    const unavailable = aiUnavailableIssue(generated.issues);
    if (unavailable) return { ok: false, code: "ai_unavailable", message: unavailable.message, issues: generated.issues };
    return {
      ok: false,
      code: "generation_failed",
      message: issueText(generated.issues ?? []) || "The form could not be generated.",
      issues: generated.issues,
    };
  }

  try {
    const imported = await importDefinition(generated.definition, {
      name: req.name,
      key: req.key,
      dev: process.env.NODE_ENV === "development",
    });
    if (generated.detail) {
      await recordRun(
        {
          formId: imported.formId,
          feature: "generate",
          filterHash: generationFilterHash(req.prompt, documentText),
          responsesRevision: 1,
          promptVersion: GENERATE_PROMPT_VERSION,
        },
        generated.detail,
        [],
        { ok: generated.ok, dropped: generated.dropped, notes: generated.notes },
      );
    }
    await writeAudit(db, {
      actor: req.actor,
      action: "form.create",
      targetType: "form",
      targetId: imported.formId,
      meta: { generated: true, dropped: generated.dropped },
    });
    const notes = [
      ...generated.notes,
      ...(req.documentTruncated
        ? [`Imported document text was truncated to ${EXTRACT_MAX_CHARS.toLocaleString("en-GB")} characters.`]
        : []),
    ];
    return { ok: true, formId: imported.formId, key: req.key, stripped: imported.stripped, notes, dropped: generated.dropped };
  } catch (e) {
    if (e instanceof DefinitionInvalid) {
      return { ok: false, code: "definition_invalid", message: issueText(e.issues), issues: e.issues };
    }
    if (isUniqueViolation(e)) return { ok: false, code: "key_in_use", message: "That form key is already in use." };
    throw e;
  }
}
