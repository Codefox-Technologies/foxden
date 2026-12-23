import { beforeEach, expect, it } from "vitest";
import { sql } from "@/lib/db/client";
import { clearSentMailbox, sentMailbox } from "@/lib/email/transport";
import { publishForm } from "@/lib/forms/publish";
import { importDefinition } from "@/lib/forms/service";
import { runRetentionSweep } from "@/lib/retention/sweep";
import { resetDb } from "@/lib/test/db";
import { createDraft, readDraft, saveDraft, sendResumeLink } from "./drafts";

/** "Continue later" keeps the answers for weeks and the files for three days: the form and the email both say so. */
const FORM = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "name", key: "name", type: "short_text", label: "Name", pageId: "p1" },
    { id: "cv", key: "cv", type: "file_upload", label: "CV", pageId: "p1" },
    { id: "sig", key: "sig", type: "signature", label: "Sign", pageId: "p1" },
  ],
  screens: { thankYou: { title: "Thanks" } },
};

beforeEach(async () => {
  clearSentMailbox();
  await resetDb();
});

it("a resumed draft asks again for the files that were deleted, and keeps the rest", async () => {
  const { formId } = await importDefinition(FORM, { key: "apply", name: "Apply", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  const d = await createDraft({ formKey: "apply", hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  const file = (id: string, field: string) => sql`INSERT INTO files (id, response_id, field_id, name, size, declared_mime, sniffed_mime, storage_key)
    VALUES (${id}, ${d.responseId}, ${field}, 'cv.pdf', 10, 'application/pdf', 'application/pdf', ${`files/${d.responseId}/${id}`})`;
  await file("fil_cv", "cv");
  await file("fil_sig", "sig");
  const answers = { name: "Ada", cv: ["fil_cv"], sig: { fileId: "fil_sig", signedAt: "2026-12-01T00:00:00Z" } };
  await saveDraft(d.resumeToken, { answers, currentPageId: "p1", updatedAt: new Date().toISOString() });
  expect(await readDraft(d.resumeToken)).toMatchObject({ answers, filesRemoved: [] });

  await runRetentionSweep("job_a", new Date(Date.now() + 5 * 86_400_000));
  const later = await readDraft(d.resumeToken);
  if (later?.status !== "draft") throw new Error("the draft is gone");
  expect(later.answers).toEqual({ name: "Ada", cv: [] });
  expect(later.filesRemoved).toEqual(["cv", "sig"]);

  expect(await sendResumeLink(d.resumeToken, "ada@example.com", "203.0.113.9")).toEqual({ ok: true });
  expect(sentMailbox.at(-1)!.text).toContain("Files and signatures are kept for 3 days");
});
