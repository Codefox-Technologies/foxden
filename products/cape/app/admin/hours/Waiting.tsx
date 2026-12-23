"use client";
import { Editor, Field, Loading, request, useResource } from "../ui";
import styles from "../Admin.module.css";

type Queue = { maxWaitSeconds: number; wrapupSeconds: number };

export default function Waiting() {
  const resource = useResource<{ queue: Queue }>("/api/admin/queue");
  const queue = resource.data?.queue;
  if (!queue) return <Loading resource={resource} />;
  const toDraft = (q: Queue) => ({ maxWaitSeconds: q.maxWaitSeconds, wrapupSeconds: q.wrapupSeconds });
  const field = (draft: Queue, set: (next: Queue) => void, name: keyof Queue, label: string, min: number, max: number, hint: string) => <Field name={name} label={label} hint={`${min} to ${max} seconds. ${hint}`}>{props =>
    <input {...props} className="fx-input" type="number" min={min} max={max} required value={Number.isNaN(draft[name]) ? "" : draft[name]} onChange={e => set({ ...draft, [name]: e.target.valueAsNumber })} />}</Field>;
  return <Editor title="Waiting and notes" description="How long a caller waits for someone to answer, and how long your team has after each call."
    initial={toDraft(queue)} save={async draft => toDraft((await request<{ queue: Queue }>("/api/admin/queue", "PATCH", draft)).queue)}>{(draft, set) => <div className={styles.grid}>
    {field(draft, set, "maxWaitSeconds", "Longest wait (seconds)", 30, 600, "Then the caller can leave a voicemail.")}
    {field(draft, set, "wrapupSeconds", "Time for notes after a call (seconds)", 30, 1800, "No passed-on or auto-dialled call reaches them meanwhile; saving sooner ends it.")}
  </div>}</Editor>;
}
