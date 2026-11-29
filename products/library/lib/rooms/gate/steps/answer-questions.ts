/**
 * Answer questions (design §11.4): a short form its owner sets, each question short text, a paragraph or
 * one of a few choices, required or not. Each submission keeps every question as it was asked with its
 * answer, beside the invitee and the time (WS8's visit record joins them by both). Done once every
 * question the step now requires is answered, so a required question added later asks only for itself.
 */
import { z } from "zod/v3";
import type { GivenAnswer } from "@/lib/db/schema";
import { RoomRefusal } from "@/lib/rooms/rooms";
import { newest, type GateStepKind } from "./step";
import { ANSWER_MAX, MAX_OPTIONS, MAX_QUESTIONS, QUESTION_TYPES } from "../words";
import { wordingFrom, wordingShape } from "./wording";

export { ANSWER_MAX, MAX_OPTIONS, MAX_QUESTIONS, QUESTION_TYPES, type QuestionType } from "../words";

const question = z.object({
  id: z.string().regex(/^q[0-9a-z]{1,12}$/),
  label: z.string().min(1).max(200),
  hint: z.string().min(1).max(300).optional(),
  type: z.enum(QUESTION_TYPES),
  options: z.array(z.string().min(1).max(ANSWER_MAX.choice)).max(MAX_OPTIONS),
  required: z.boolean(),
});

export type Question = z.infer<typeof question>;

const schema = z.object({ ...wordingShape, questions: z.array(question).min(1).max(MAX_QUESTIONS) });

export type AnswerQuestionsConfig = z.infer<typeof schema>;

const clean = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max + 1) : "");

/** The questions as the owner's editor sends them (a JSON list), checked; each keeps its id, or is given one. */
export function parseQuestions(json: string): Question[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json || "[]");
  } catch {
    throw new RoomRefusal("The questions could not be read. Reload the page and try again.");
  }
  if (!Array.isArray(raw) || !raw.length) throw new RoomRefusal("Add at least one question.");
  if (raw.length > MAX_QUESTIONS) throw new RoomRefusal(`A step asks at most ${MAX_QUESTIONS} questions.`);
  const used = new Set<string>();
  return raw.map((q: Record<string, unknown>, n) => {
    const label = clean(q?.label, 200);
    if (!label) throw new RoomRefusal(`Question ${n + 1} needs its words.`);
    if (label.length > 200) throw new RoomRefusal(`Question ${n + 1} is at most 200 characters.`);
    const hint = clean(q?.hint, 300);
    if (hint.length > 300) throw new RoomRefusal(`Question ${n + 1}'s hint is at most 300 characters.`);
    const type = QUESTION_TYPES.find((t) => t === q?.type) ?? "short";
    const options = type === "choice" ? [...new Set((Array.isArray(q?.options) ? q.options : []).map((o) => clean(o, ANSWER_MAX.choice)).filter(Boolean))] : [];
    if (type === "choice" && options.length < 2) throw new RoomRefusal(`Question ${n + 1} offers a choice: give it at least two options, one per line.`);
    if (options.length > MAX_OPTIONS) throw new RoomRefusal(`Question ${n + 1} offers at most ${MAX_OPTIONS} options.`);
    if (options.some((o) => o.length > ANSWER_MAX.choice)) throw new RoomRefusal(`Question ${n + 1}'s options are at most ${ANSWER_MAX.choice} characters each.`);
    let id = typeof q?.id === "string" && /^q[0-9a-z]{1,12}$/.test(q.id) && !used.has(q.id) ? q.id : "";
    for (let i = n + 1; !id; i++) if (!used.has(`q${i}`)) id = `q${i}`;
    used.add(id);
    return { id, label, ...(hint ? { hint } : {}), type, options, required: q?.required === true };
  });
}

/** Whether a given answer counts for a question: something, and for a choice one of its options. */
export const answered = (q: Question, value: string | undefined) => !!value && (q.type !== "choice" || q.options.includes(value));

/** The latest answers this person gave at this step, by question id. */
export function lastAnswers(rows: ReadonlyArray<{ stepId: string; inviteeId: string; answers: GivenAnswer[]; answeredAt: Date }>, stepId: string, inviteeId: string): Map<string, string> {
  const last = newest(rows.filter((r) => r.stepId === stepId && r.inviteeId === inviteeId), (r) => r.answeredAt);
  return new Map((last?.answers ?? []).map((a) => [a.id, a.value]));
}

export const answerQuestions: GateStepKind<AnswerQuestionsConfig, null> = {
  kind: "answer-questions",
  label: "Answer questions",
  describe: "A short form you write: what they are looking for, who else is involved, anything you need before the rest opens.",
  title: "Answer a few questions",
  opensFor: { default: "each_person", choices: ["each_person"] },
  connected: () => true,
  source: null,
  schema,
  async configure(raw) {
    return { ...wordingFrom(raw), questions: parseQuestions(raw.questions ?? "") };
  },
  prepare: async () => null,
  evaluate({ step, config, invitee, records }) {
    const rows = records.answers.filter((r) => r.stepId === step.id && r.inviteeId === invitee.id);
    if (!rows.length) return { state: "todo" };
    const given = lastAnswers(rows, step.id, invitee.id);
    if (!config.questions.every((q) => !q.required || answered(q, given.get(q.id)))) return { state: "todo" };
    return { state: "done", at: newest(rows, (r) => r.answeredAt)!.answeredAt };
  },
};
