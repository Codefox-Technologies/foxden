"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastRefusal } from "../../failed";
import { Field, Input, Textarea } from "@/packages/brand/react/controls";
import { ANSWER_MAX } from "@/lib/rooms/gate/words";
import type { Question } from "@/lib/rooms/gate/steps/answer-questions";
import v from "../../visitor.module.css";
import g from "../gate.module.css";

type Action = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * Answer questions, as the visitor takes it (lib/rooms/gate/steps/answer-questions.ts): each question as
 * the owner wrote it, a choice as buttons a thumb can press, and their earlier answers filled in when a
 * question has been added since.
 */
export function Questions({ questions, given, action }: { questions: Question[]; given: Record<string, string>; action: Action }) {
  const [values, setValues] = useState<Record<string, string>>(given);
  const set = (id: string, value: string) => setValues((all) => ({ ...all, [id]: value }));
  return (
    <ActionForm<ActionState> action={action} className={g.form} errorClassName={g.error} onError={toastRefusal("Your answers were not sent")}>
      {questions.map((q) =>
        q.type === "choice" ? (
          <fieldset key={q.id} className={g.choices}>
            <legend className="fx-label">{q.label}{q.required ? "" : " (optional)"}</legend>
            {q.hint && <p className="fx-hint">{q.hint}</p>}
            {q.options.map((o) => (
              <label key={o} className={g.option}>
                <input type="radio" name={`q:${q.id}`} value={o} checked={values[q.id] === o} onChange={() => set(q.id, o)} required={q.required} />
                <span>{o}</span>
              </label>
            ))}
          </fieldset>
        ) : (
          <Field key={q.id} label={`${q.label}${q.required ? "" : " (optional)"}`} hint={q.hint}>
            {q.type === "long" ? (
              <Textarea name={`q:${q.id}`} rows={4} maxLength={ANSWER_MAX.long} required={q.required} className="fx-input-touch" value={values[q.id] ?? ""} onChange={(e) => set(q.id, e.currentTarget.value)} />
            ) : (
              <Input name={`q:${q.id}`} maxLength={ANSWER_MAX.short} required={q.required} className="fx-input-touch" value={values[q.id] ?? ""} onChange={(e) => set(q.id, e.currentTarget.value)} />
            )}
          </Field>
        ),
      )}
      <button type="submit" className={v.primary}>Send my answers</button>
    </ActionForm>
  );
}
