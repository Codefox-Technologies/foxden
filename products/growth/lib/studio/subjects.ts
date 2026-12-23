import { and, eq } from "drizzle-orm";
import { z } from "zod/v3";
import type { Refused } from "@/lib/access/manage";
import { AI_WORDS, aiNotReady, AiError, llmClient } from "@/lib/ai/client";
import type { User } from "@/lib/auth/session";
import { companyName } from "@/lib/company/name";
import type { Env } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { campaigns, studioDrafts } from "@/lib/db/schema";
import { checkDocument } from "@/lib/design/document";
import { buildSubjectPayload, type SubjectPayload } from "./prompt";
import { emailText, withoutQuotes } from "./text";
import { subjectPasses } from "./guard";
import { takeCall } from "./caps";
import { outcomeUnknown, type UnknownOutcome } from "./drafter";
import { REQUEST_ID } from "./drafts";
import { getVoice } from "./voice";
import { findStep } from "@/lib/journeys/definition";
import { journeyWithVersions, workingVersion } from "@/lib/journeys/journeys";
import { JOURNEY_DRAFT_REFUSE, DRAFT_REFUSE, SUBJECT_REFUSE } from "./words";

/** Seven are asked for and each is read in code after, so that five pass. Nothing is saved. */
export const SUBJECT_COUNT = 5;

const pairs = z.object({ subjects: z.array(z.object({ subject: z.string().trim().min(1), preview: z.string().trim().default("") })).min(1).max(12) });
const SCHEMA = {
  name: "subject_lines",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["subjects"],
    properties: { subjects: { type: "array", items: { type: "object", additionalProperties: false, required: ["subject", "preview"], properties: { subject: { type: "string" }, preview: { type: "string" } } } } },
  },
} as const;

async function ask(payload: SubjectPayload, asker: { id: string }, requestId: string | null, opts: { env?: Env; fetchImpl?: typeof fetch; db?: Db }): Promise<Refused | UnknownOutcome | string> {
  const notReady = await aiNotReady("fast", opts);
  if (notReady) return { error: AI_WORDS[notReady] };
  // The same ask sent again with its request id counts once.
  const taken = await takeCall(opts.db ?? getDb(), asker.id, "subjects", requestId);
  if ("error" in taken) return taken;
  try {
    const done = await llmClient(asker, { ...opts, timeoutMs: 30_000 }).completeDetailed({
      tier: "fast",
      system: payload.system,
      user: payload.user,
      maxTokens: 1200,
      schema: SCHEMA,
      temperature: 0.7,
      requestId: `growth.studio.subjects:${asker.id}:${requestId ?? crypto.randomUUID()}`,
      ...(requestId ? { keepForRepeat: true } : {}),
    });
    return done.text;
  } catch (err) {
    if (err instanceof AiError && (err.kind === "rate_limit" || err.status === 429)) return { error: AI_WORDS.limit };
    console.warn("[ai] subject suggestions failed:", err instanceof Error ? err.message : "unknown");
    // Only an ask the caller can send again under its own id has an unknown outcome worth sending again.
    if (requestId && outcomeUnknown(err)) return { error: SUBJECT_REFUSE.failed, unknown: true };
    return { error: SUBJECT_REFUSE.failed };
  }
}

export async function suggestSubjects(
  db: DbOrTx,
  by: User,
  input: { campaignId?: unknown; draftId?: unknown; journeyId?: unknown; stepId?: unknown; document?: unknown; subject?: unknown; requestId?: unknown },
  opts: { env?: Env; fetchImpl?: typeof fetch } = {},
): Promise<Refused | UnknownOutcome | { subjects: Array<{ subject: string; preview: string }> }> {
  if (input.requestId !== undefined && input.requestId !== null && (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId))) return { error: DRAFT_REFUSE.requestId };
  const requestId = typeof input.requestId === "string" ? input.requestId : null;
  let text = "";
  let subject = typeof input.subject === "string" ? input.subject : "";
  if (typeof input.campaignId === "string" && input.campaignId) {
    const [c] = await db.select({ subject: campaigns.subject, document: campaigns.document }).from(campaigns).where(eq(campaigns.id, input.campaignId)).limit(1);
    if (!c) return { error: SUBJECT_REFUSE.campaign };
    text = emailText(withoutQuotes(c.document));
    subject = subject || c.subject;
  } else if (typeof input.draftId === "string" && input.draftId) {
    const [d] = await db.select({ document: studioDrafts.document, subjects: studioDrafts.subjects }).from(studioDrafts).where(and(eq(studioDrafts.id, input.draftId), eq(studioDrafts.madeFor, by.id))).limit(1);
    if (!d) return { error: SUBJECT_REFUSE.draft };
    if (!d.document) return { error: DRAFT_REFUSE.notEmail };
    text = emailText(withoutQuotes(d.document));
    subject = subject || d.subjects[0]?.subject || "";
  } else if (input.journeyId !== undefined && input.document === undefined) {
    const j = typeof input.journeyId === "string" ? await journeyWithVersions(db, input.journeyId) : null;
    const v = j && j.journey.state !== "archived" ? workingVersion(j) : null;
    const step = v && typeof input.stepId === "string" ? findStep(v.definition, input.stepId) : null;
    if (!step || step.kind !== "email") return { error: JOURNEY_DRAFT_REFUSE.notEmail };
    text = emailText(withoutQuotes(step.document));
    subject = subject || step.subject;
  } else if (input.document !== undefined) {
    const { document } = checkDocument(input.document);
    if (!document) return { error: SUBJECT_REFUSE.empty };
    text = emailText(withoutQuotes(document));
  }
  if (!text.replace(/\s+/g, "").length) return { error: SUBJECT_REFUSE.empty };
  const voice = await getVoice(db);
  const answered = await ask(buildSubjectPayload({ company: await companyName(db), voice, subject, text }), by, requestId, opts);
  if (typeof answered !== "string") return answered;
  let raw: unknown = null;
  try {
    raw = JSON.parse(answered.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    raw = null;
  }
  const shaped = pairs.safeParse(raw);
  if (!shaped.success) return { error: SUBJECT_REFUSE.malformed };
  const kept = shaped.data.subjects.filter((s) => subjectPasses(s.subject, voice)).map((s) => ({ subject: s.subject, preview: s.preview.slice(0, 150) }));
  if (!kept.length) return { error: SUBJECT_REFUSE.none };
  return { subjects: kept.slice(0, SUBJECT_COUNT) };
}
