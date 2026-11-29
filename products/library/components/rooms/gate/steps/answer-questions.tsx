"use client";

import { useState } from "react";
import { Field, Input, Select, Textarea } from "@/packages/brand/react/controls";
import { PlusIcon } from "@/components/icons";
import { MAX_QUESTIONS, QUESTION_TYPE_WORDS, QUESTION_TYPES, type QuestionType } from "@/lib/rooms/gate/words";
import styles from "../gate.module.css";
import { Wording, type StepFieldsProps } from "./common";

interface Draft {
  id?: string;
  label: string;
  hint: string;
  type: QuestionType;
  options: string;
  required: boolean;
}

const fromConfig = (config: StepFieldsProps["config"]): Draft[] => {
  const qs = Array.isArray(config?.questions) ? (config.questions as Array<Record<string, unknown>>) : [];
  return qs.length
    ? qs.map((q) => ({
        id: typeof q.id === "string" ? q.id : undefined,
        label: typeof q.label === "string" ? q.label : "",
        hint: typeof q.hint === "string" ? q.hint : "",
        type: QUESTION_TYPES.find((t) => t === q.type) ?? "short",
        options: Array.isArray(q.options) ? q.options.join("\n") : "",
        required: q.required === true,
      }))
    : [{ label: "", hint: "", type: "short", options: "", required: true }];
};

/**
 * Answer questions (lib/rooms/gate/steps/answer-questions.ts): the questions in order, each a line, a
 * paragraph or one of a few answers, required or not. Posted as one JSON list the server checks; a
 * question keeps its id when edited, so the answers already given to it still count.
 */
export function AnswerQuestionsFields(props: StepFieldsProps) {
  const [qs, setQs] = useState<Draft[]>(() => fromConfig(props.config));
  const set = (n: number, change: Partial<Draft>) => setQs((all) => all.map((q, i) => (i === n ? { ...q, ...change } : q)));
  const move = (n: number, by: -1 | 1) =>
    setQs((all) => {
      const next = [...all];
      [next[n], next[n + by]] = [next[n + by]!, next[n]!];
      return next;
    });
  const json = JSON.stringify(qs.map((q) => ({ id: q.id, label: q.label, hint: q.hint, type: q.type, options: q.options.split("\n").map((o) => o.trim()).filter(Boolean), required: q.required })));
  return (
    <>
      <input type="hidden" name="questions" value={json} />
      <ol className={styles.questions} aria-label="Questions">
        {qs.map((q, n) => (
          <li key={n} className={styles.question}>
            <div className={styles.questionHead}>
              <span className={styles.questionNumber}>Question {n + 1}</span>
              <span className={styles.rowActions}>
                <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={n === 0} onClick={() => move(n, -1)} aria-label={`Move question ${n + 1} up`}>Up</button>
                <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={n === qs.length - 1} onClick={() => move(n, 1)} aria-label={`Move question ${n + 1} down`}>Down</button>
                <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={qs.length === 1} onClick={() => setQs((all) => all.filter((_, i) => i !== n))} aria-label={`Remove question ${n + 1}`}>Remove</button>
              </span>
            </div>
            <Field label="Question">
              <Input value={q.label} maxLength={200} required onChange={(e) => set(n, { label: e.currentTarget.value })} autoComplete="off" />
            </Field>
            <div className={styles.formRow}>
              <Field label="Answered as">
                <Select value={q.type} onChange={(e) => set(n, { type: e.currentTarget.value as QuestionType })}>
                  {QUESTION_TYPES.map((t) => (
                    <option key={t} value={t}>{QUESTION_TYPE_WORDS[t]}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Hint (optional)">
                <Input value={q.hint} maxLength={300} onChange={(e) => set(n, { hint: e.currentTarget.value })} autoComplete="off" />
              </Field>
            </div>
            {q.type === "choice" && (
              <Field label="Answers to choose from" hint="One per line, at least two.">
                <Textarea value={q.options} rows={3} onChange={(e) => set(n, { options: e.currentTarget.value })} />
              </Field>
            )}
            <label className={styles.choice}>
              <input type="checkbox" checked={q.required} onChange={(e) => set(n, { required: e.currentTarget.checked })} />
              <span className={styles.choiceLabel}>Required</span>
            </label>
          </li>
        ))}
      </ol>
      {qs.length < MAX_QUESTIONS && (
        <div>
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => setQs((all) => [...all, { label: "", hint: "", type: "short", options: "", required: false }])}>
            <PlusIcon />
            <span>Add a question</span>
          </button>
        </div>
      )}
      <Wording {...props} />
    </>
  );
}

