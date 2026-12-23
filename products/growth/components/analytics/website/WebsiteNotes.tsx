"use client";

import { useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf, useHeld } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { DateInput } from "@/packages/brand/react/DateField";
import { Input } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { MoreAbout } from "@/components/shell/MoreAbout";

type Mark = { day: string; label: string; kind: "note" | "send"; noteId?: string; href?: string; mine: boolean };

/** A note's Remove is for its writer or a manager. */
export function WebsiteNotes({
  marks,
  dayWords,
  today,
  add,
  remove,
}: {
  marks: readonly Mark[];
  dayWords: Readonly<Record<string, string>>;
  today: string;
  add: (prev: ActionState, form: FormData) => Promise<ActionState>;
  remove: (noteId: string) => Promise<ActionState>;
}) {
  const [pending, start] = useTransition();
  const held = useHeld(pending);
  return (
    <MoreAbout title={marks.length ? `Notes and sends under the chart (${marks.length})` : "Add a note under the chart"}>
      <div className="growth-stack">
        {marks.length ? (
          <ul className="growth-web-marks">
            {marks.map((m, i) => (
              <li key={`${m.day}-${i}`}>
                <span className="growth-muted">{dayWords[m.day] ?? m.day}</span> {m.href ? <a href={m.href}>{m.label}</a> : m.label}
                {m.kind === "send" ? <span className="growth-muted"> (sent)</span> : null}
                {m.noteId && m.mine ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    {...held(m.noteId, () =>
                      start(async () => {
                        const done = await answerOf(remove(m.noteId!));
                        toast(done.error ?? done.notice ?? "Removed", { tone: done.error ? "danger" : "success" });
                      })
                    )}
                  >
                    Remove
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        <ActionForm action={add} className="growth-web-note-form">
          <Field label="Day">
            <DateInput name="day" defaultValue={today} max={today} required />
          </Field>
          <Field label="Note" hint="At most 140 characters, such as New price book live.">
            <Input name="text" maxLength={140} required />
          </Field>
          <Button type="submit" size="sm" variant="secondary">
            Add a note
          </Button>
        </ActionForm>
      </div>
    </MoreAbout>
  );
}
