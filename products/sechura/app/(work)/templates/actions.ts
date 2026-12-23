"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod/v3";
import { requireUiApproval } from "@/lib/access/capabilities";
import { requirePageActor } from "@/lib/auth/page";
import { ENTITY_KEY_RE, NAMESPACE_RE } from "@/lib/config/keys";
import { composeTemplate, GuidedAnswersSchema, specFromAnswers } from "@/lib/templates/compose";
import { draftTemplate } from "@/lib/templates/draft";
import { saveBoardAsTemplate } from "@/lib/templates/from-board";
import { CATEGORY_KEYS } from "@/lib/templates/look";
import { templatePreview, type TemplatePreview } from "@/lib/templates/preview";
import { archiveWorkspaceTemplate, readPackage, saveWorkspaceTemplate } from "@/lib/templates/workspace-templates";
import { toUiError, type UiState } from "@/lib/ui/run";
import type { Fixtures } from "@/templates/sample";
import { addSampleRecords, startFromTemplate, type UseResult } from "@/templates/gallery";

/**
 * The commands decide who may: using a template is an admin's, in the app with a recent sign-in; saving one is
 * anyone's who may propose configuration and, from a board, may configure it.
 */
const BAD = { error: "That request wasn't understood." } as const;
const KEY = z.string().regex(NAMESPACE_RE);

export interface UsedTemplate extends Pick<UseResult, "board" | "waiting" | "samples" | "sampleNote"> { name: string }

export async function startTemplateAction(input: unknown): Promise<UiState<UsedTemplate>> {
  const p = z.object({ key: KEY, name: z.string().max(200), teams: z.record(z.string(), z.string().max(64)).optional(), samples: z.boolean(), again: z.boolean().optional() }).strict().safeParse(input);
  if (!p.success) return BAD;
  try {
    const r = await startFromTemplate(await requirePageActor("/templates"), p.data);
    revalidatePath("/", "layout");
    return { ok: true, data: { name: p.data.name, board: r.board, waiting: r.waiting, samples: r.samples, sampleNote: r.sampleNote } };
  } catch (e) { return toUiError(e); }
}

export async function addSamplesAction(input: unknown): Promise<UiState<{ records: number }>> {
  const p = z.object({ install: z.string().uuid() }).strict().safeParse(input);
  if (!p.success) return BAD;
  try {
    const r = await addSampleRecords(await requirePageActor("/templates"), p.data.install);
    revalidatePath("/", "layout");
    return { ok: true, data: { records: r.records } };
  } catch (e) { return toUiError(e); }
}

export interface Draft { file: Record<string, unknown>; fixtures: Fixtures | null; preview: TemplatePreview; name: string; summary: string }
const draftOf = (file: Record<string, unknown>, fixtures: Fixtures | null): Draft => {
  const meta = file.template as { name: string; summary?: string };
  return { file, fixtures, preview: templatePreview(file, fixtures), name: meta.name, summary: meta.summary ?? "" };
};

export async function guidedDraftAction(input: unknown): Promise<UiState<Draft>> {
  const p = GuidedAnswersSchema.safeParse(input);
  if (!p.success) return { error: "Name the board, say what each row is, and give it at least two stages." };
  await requirePageActor("/templates");
  try {
    const { file, fixtures } = composeTemplate(specFromAnswers(p.data));
    return { ok: true, data: draftOf(file, fixtures) };
  } catch (e) { return toUiError(e); }
}

export async function describeDraftAction(input: unknown): Promise<UiState<Draft> & { off?: boolean }> {
  const p = z.object({ brief: z.string().trim().min(1).max(2000) }).strict().safeParse(input);
  if (!p.success) return { error: "Say what you need to track first." };
  try {
    const r = await draftTemplate(await requirePageActor("/templates"), p.data.brief);
    if (!r.ok) return { error: r.message, ...(r.code === "ai_off" ? { off: true } : {}) };
    return { ok: true, data: draftOf(r.file, r.fixtures) };
  } catch (e) { return toUiError(e); }
}

/** Keeps a draft as one of the workspace's templates; with `use`, installs it straight away too. */
export async function keepDraftAction(input: unknown): Promise<UiState<{ key: string; used: UsedTemplate | null }>> {
  const p = z.object({ file: z.record(z.string(), z.unknown()), fixtures: z.unknown().optional(), source: z.enum(["guided", "assistant"]), use: z.boolean(), samples: z.boolean().optional() }).strict().safeParse(input);
  if (!p.success) return BAD;
  try {
    const actor = await requirePageActor("/templates");
    // Refused before it is kept: each try would leave another copy in Your templates.
    if (p.data.use) requireUiApproval(actor);
    const t = await saveWorkspaceTemplate(actor, { file: p.data.file, fixtures: (p.data.fixtures as Fixtures | null) ?? null, source: p.data.source });
    let used: UsedTemplate | null = null;
    if (p.data.use) {
      const r = await startFromTemplate(actor, { key: t.key, samples: p.data.samples ?? true });
      used = { name: t.name, board: r.board, waiting: r.waiting, samples: r.samples, sampleNote: r.sampleNote };
    }
    revalidatePath("/", "layout");
    return { ok: true, data: { key: t.key, used } };
  } catch (e) { return toUiError(e); }
}

export async function importTemplateAction(input: unknown): Promise<UiState<{ key: string; name: string }>> {
  const p = z.object({ text: z.string().min(2).max(2_000_000) }).strict().safeParse(input);
  if (!p.success) return { error: "Choose a template file first." };
  let json: unknown;
  try { json = JSON.parse(p.data.text); } catch { return { error: "That file isn't a template: it isn't JSON." }; }
  try {
    const actor = await requirePageActor("/templates");
    const { file, fixtures } = readPackage(json);
    const t = await saveWorkspaceTemplate(actor, { file, fixtures, source: "import" });
    revalidatePath("/templates");
    return { ok: true, data: { key: t.key, name: t.name } };
  } catch (e) { return toUiError(e); }
}

export async function archiveTemplateAction(input: unknown): Promise<UiState<null>> {
  const p = z.object({ id: z.string().uuid() }).strict().safeParse(input);
  if (!p.success) return BAD;
  try {
    await archiveWorkspaceTemplate(await requirePageActor("/templates"), p.data.id);
    revalidatePath("/templates");
    return { ok: true, data: null };
  } catch (e) { return toUiError(e); }
}

export async function saveBoardTemplateAction(input: unknown): Promise<UiState<{ key: string; name: string; left: string[] }>> {
  const p = z.object({
    board: z.string().regex(ENTITY_KEY_RE), name: z.string().trim().min(1).max(200), description: z.string().max(2000).optional(),
    category: z.enum(CATEGORY_KEYS), automations: z.boolean(), dashboards: z.boolean(),
    samples: z.union([z.literal(false), z.object({ people: z.boolean(), updates: z.boolean() }).strict()]),
  }).strict().safeParse(input);
  if (!p.success) return BAD;
  try {
    const r = await saveBoardAsTemplate(await requirePageActor("/templates"), p.data);
    revalidatePath("/templates");
    return { ok: true, data: { key: r.template.key, name: r.template.name, left: r.left } };
  } catch (e) { return toUiError(e); }
}
