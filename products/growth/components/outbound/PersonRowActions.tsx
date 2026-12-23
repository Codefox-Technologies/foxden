"use client";

import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { RowActions, type RowAction } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";

type Door = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface PersonDoors {
  recordOutcome: Door;
  pause: Door;
  resume: Door;
  stop: Door;
}

/** Each entry keeps its own server checks; Stop is last and asks first. */
export function personRowActions(
  person: { name: string; sequenceId: string; enrolmentId: string; active: boolean },
  doors: PersonDoors,
  send: (door: Door, fields: Record<string, string>) => () => Promise<ActionState>,
): RowAction[] {
  const fields = { sequence_id: person.sequenceId, enrolment_id: person.enrolmentId };
  return [
    { label: "They replied", run: send(doors.recordOutcome, { ...fields, outcome: "replied_other" }) },
    { label: "Booked", run: send(doors.recordOutcome, { ...fields, outcome: "booked" }) },
    person.active ? { label: "Pause", run: send(doors.pause, fields) } : { label: "Resume", run: send(doors.resume, fields) },
    { label: "Stop", tone: "danger", confirm: `Stop the sequence for ${person.name}? Nothing more is sent to them.`, run: send(doors.stop, fields) },
  ];
}

export function PersonRowActions({ name, sequenceId, enrolmentId, active, doors }: { name: string; sequenceId: string; enrolmentId: string; active: boolean; doors: PersonDoors }) {
  const router = useRouter();
  const send = (door: Door, fields: Record<string, string>) => async () => {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const done = await answerOf(door({}, form));
    if (!done.error) {
      if (done.notice) toast(done.notice);
      router.refresh();
    }
    return done;
  };
  return <RowActions label={`Actions for ${name}`} actions={personRowActions({ name, sequenceId, enrolmentId, active }, doors, send)} />;
}
