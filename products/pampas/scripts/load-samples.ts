/**
 * Template sample loader for scripts/import-form.ts.
 *
 * Every row goes through createDraft -> saveDraft -> submitDraft so version
 * pinning, engine validation, answer normalisation and delivery behaviour are
 * the same as a real response. The only script-only write is the final
 * submitted_at backdate, performed after submit in its own transaction so a
 * fresh instance immediately has useful time-series data.
 */
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { eq } from "drizzle-orm";
import type { Answers } from "@codefoxai/pampas-core";
import { db } from "@/lib/db/client";
import { responses } from "@/lib/db/schema";
import { loadPublished } from "@/lib/forms/service";
import { createDraft, saveDraft } from "@/lib/responses/drafts";
import { bumpResponsesRevision } from "@/lib/responses/revision";
import { submitDraft } from "@/lib/responses/submit";
import type { SampleResponse } from "@/lib/templates/registry";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function readSampleResponses(definitionFile: string): Promise<SampleResponse[]> {
  const absoluteDefinition = resolve(definitionFile);
  const sampleFile = join(dirname(absoluteDefinition), "sample-responses", basename(absoluteDefinition));
  let raw: string;
  try {
    raw = await readFile(sampleFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`no sample responses found for ${definitionFile}: ${sampleFile}`);
    }
    throw error;
  }
  const input: unknown = JSON.parse(raw);
  if (!Array.isArray(input)) throw new Error(`sample file must contain an array: ${sampleFile}`);
  return input.map((sample, index) => {
    if (!isRecord(sample) || !isRecord(sample.answers)) throw new Error(`sample ${index} must contain an answers object`);
    if (sample.submittedAgoDays !== undefined && (!Number.isInteger(sample.submittedAgoDays) || (sample.submittedAgoDays as number) < 0)) {
      throw new Error(`sample ${index} has an invalid submittedAgoDays`);
    }
    return {
      answers: sample.answers,
      ...(sample.submittedAgoDays === undefined ? {} : { submittedAgoDays: sample.submittedAgoDays as number }),
    };
  });
}

export async function loadSampleResponses(formKey: string, samples: SampleResponse[]): Promise<{ loaded: number }> {
  const published = await loadPublished(formKey);
  if (!published) throw new Error(`cannot load samples: ${formKey} is not published`);
  if (!published.form.testMode) throw new Error(`cannot load samples: ${formKey} is not in test mode`);
  const finalPageId = published.version.definition.pages.at(-1)!.id;
  const baseTime = new Date();

  for (const [index, sample] of samples.entries()) {
    const draft = await createDraft({ formKey, hidden: {}, utm: {} });
    if ("error" in draft) throw new Error(`sample ${index}: draft failed (${draft.error})`);

    const saved = await saveDraft(draft.resumeToken, {
      answers: sample.answers,
      currentPageId: finalPageId,
      updatedAt: baseTime.toISOString(),
    });
    if ("error" in saved) throw new Error(`sample ${index}: answer save failed (${saved.error})`);

    const submitted = await submitDraft(
      draft.resumeToken,
      { answers: sample.answers as Answers },
      { nowDate: baseTime.toISOString().slice(0, 10) },
    );
    if (!submitted.ok) throw new Error(`sample ${index}: submit failed (${submitted.code})`);

    if (sample.submittedAgoDays !== undefined) {
      const submittedAt = new Date(baseTime.getTime() - sample.submittedAgoDays * 86_400_000);
      await db.transaction(async (tx) => {
        await tx.update(responses).set({ submittedAt }).where(eq(responses.id, submitted.responseId));
      });
    }
  }

  await bumpResponsesRevision(db, [published.form.id]);

  return { loaded: samples.length };
}
