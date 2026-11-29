import type { Issue } from "@codefoxai/pampas-core";
import { generateDefinition } from "@/lib/ai/generate";
import { EXTRACT_MAX_CHARS, extractDocumentText } from "@/lib/ai/extract";
import { PROMPT_VERSION as GENERATE_PROMPT_VERSION } from "@/lib/ai/prompts/generate";
import { recordRun } from "@/lib/ai/runs";
import { aiUnavailableIssue } from "@/lib/ai/words";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { sha256Hex } from "@codefox/shared/auth/tokens.ts";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";
import { OutboundBlockedError, pinnedGet } from "@/lib/destinations/outbound";
import { DefinitionInvalid, importDefinition } from "@/lib/forms/service";

/**
 * AI form generation, factored out of the `/forms` server action so the MCP
 * `generate_form` tool drives the SAME path (§11's no-parallel-data-path rule):
 * assemble the reference document, ask the model for a definition, import it,
 * record the run, and audit — one lifecycle, one set of rules, whether the
 * caller is the builder dialog or an agent.
 *
 * The caller supplies reference material either as text it already holds
 * (`documentText` — the dialog extracts an uploaded file to this; an agent
 * pastes what it read) or as a `documentUrl` fetched here through the
 * SSRF-guarded `pinnedGet` and extracted server-side. Bytes never reach this
 * layer directly — file upload and its size ceiling stay with the HTTP caller.
 */

export interface GenerateFormRequest {
  name: string;
  key: string;
  prompt: string;
  /** Reference text the caller already extracted (an uploaded file, pasted notes). */
  documentText?: string;
  /** True when `documentText` was already truncated by the caller's extraction. */
  documentTruncated?: boolean;
  /** A document URL fetched and extracted here, behind the outbound guard. */
  documentUrl?: string;
  templateId?: string;
  testMode?: boolean;
  /** Audit identity — `user` for the dashboard, `mcp` for the MCP tool. */
  actor: Actor;
}

export type GenerateFormResult =
  | { ok: true; formId: string; key: string; stripped: string[]; notes: string[]; dropped: number }
  | { ok: false; code: GenerateFormErrorCode; message: string; issues?: Issue[] };

export type GenerateFormErrorCode =
  | "document_url_blocked"
  | "document_fetch_failed"
  | "document_too_large"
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

/**
 * Record one `generate` AI run against a form. Shared by this module (a new
 * form, always at revision 1) and the builder's generate-into-an-existing-form
 * action (which passes that form's current responses revision).
 */
export async function recordGeneration(
  formId: string,
  responsesRevision: number,
  prompt: string,
  documentText: string | undefined,
  generated: Awaited<ReturnType<typeof generateDefinition>>,
): Promise<void> {
  if (!generated.detail) return;
  await recordRun(
    {
      formId,
      feature: "generate",
      filterHash: generationFilterHash(prompt, documentText),
      responsesRevision,
      promptVersion: GENERATE_PROMPT_VERSION,
    },
    generated.detail,
    [],
    { ok: generated.ok, dropped: generated.dropped, notes: generated.notes },
  );
}

/**
 * Assemble the reference document text from the caller's already-extracted
 * text and/or a fetched URL, combined and capped exactly as the builder does.
 * Returns the (optional) text plus whether anything was truncated, or a typed
 * error for a blocked/failed/oversized URL.
 */
async function assembleDocument(
  req: Pick<GenerateFormRequest, "documentText" | "documentTruncated" | "documentUrl">,
): Promise<{ text?: string; truncated: boolean } | { code: GenerateFormErrorCode; message: string }> {
  const sources: string[] = [];
  let truncated = req.documentTruncated === true;

  if (req.documentText) sources.push(req.documentText);

  if (req.documentUrl) {
    let fetched;
    try {
      fetched = await pinnedGet({ url: req.documentUrl });
    } catch (e) {
      if (e instanceof OutboundBlockedError) {
        return { code: "document_url_blocked", message: "The document URL is not allowed." };
      }
      throw e;
    }
    if (fetched.status < 200 || fetched.status >= 300) {
      return { code: "document_fetch_failed", message: "The document could not be fetched." };
    }
    const extracted = await extractDocumentText(fetched.body);
    if ("error" in extracted) return { code: "document_too_large", message: "The document is too large." };
    sources.push(extracted.text);
    truncated ||= extracted.truncated;
  }

  const combined = sources.join("\n\n");
  if (combined.length > EXTRACT_MAX_CHARS) truncated = true;
  return { text: combined.slice(0, EXTRACT_MAX_CHARS) || undefined, truncated };
}

/**
 * Generate a form from a prompt (and optional reference document), import it as
 * a draft, record the AI run, and audit as `form.create` with `generated: true`.
 * All failure paths are typed results — the HTTP/MCP caller maps them to its
 * own surface.
 */
export async function generateForm(req: GenerateFormRequest): Promise<GenerateFormResult> {
  const assembled = await assembleDocument(req);
  if ("code" in assembled) return { ok: false, code: assembled.code, message: assembled.message };
  const documentText = assembled.text;

  const generated = await generateDefinition({
    prompt: req.prompt,
    templateId: req.templateId,
    documentText,
  }, {
    // The person generating (the dashboard's user, or the one whose MCP key it is): Admin meters the call on them.
    externalUserId: req.actor.type === "user" || req.actor.type === "mcp" ? req.actor.id : undefined,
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
      testMode: req.testMode ?? false,
      dev: process.env.NODE_ENV === "development",
    });
    await recordGeneration(imported.formId, 1, req.prompt, documentText, generated);
    await writeAudit(db, {
      actor: req.actor,
      action: "form.create",
      targetType: "form",
      targetId: imported.formId,
      meta: { generated: true, dropped: generated.dropped },
    });
    const notes = [
      ...generated.notes,
      ...(assembled.truncated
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

/**
 * The builder's Generate: a definition for an EXISTING form, written nowhere
 * (the builder applies it as one undoable command; an agent saves it with
 * update_form_definition). The AI run is recorded against the form at its
 * current responses revision. Null when the form does not exist.
 */
export async function generateIntoForm(
  formId: string,
  prompt: string,
  opts: { templateId?: string; externalUserId?: string },
): Promise<Awaited<ReturnType<typeof generateDefinition>> | null> {
  const [form] = await db.select({ responsesRevision: forms.responsesRevision })
    .from(forms)
    .where(eq(forms.id, formId))
    .limit(1);
  if (!form) return null;
  const generated = await generateDefinition(
    { prompt, templateId: opts.templateId || undefined },
    { externalUserId: opts.externalUserId },
  );
  await recordGeneration(formId, form.responsesRevision, prompt.trim(), undefined, generated);
  return generated;
}
