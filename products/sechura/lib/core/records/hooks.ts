import type { Tx } from "@/lib/db/tx";
import type { Actor } from "@/lib/access/actor";
import type { EventCause, Id, RecordRow } from "../types";
import type { RecordEventKind } from "./events";
import { emitProjection } from "@/lib/portal/projection";

/** Run inside every record command's transaction, after its writes and its event. */
export interface RecordChange {
  kind: RecordEventKind;
  actor: Actor;
  record: RecordRow;
  before: RecordRow | null;
  eventId: number;
  touchedFieldIds: Id[];
  linkDelta: { added: Array<{ fieldId: Id; from: Id; to: Id }>; removed: Array<{ fieldId: Id; from: Id; to: Id }> };
  /** An automation's writes carry `run:<id>`, for loop protection. */
  cause?: EventCause;
  causeRef?: string | null;
  checklistItem?: true;
}
export type WriteHook = (tx: Tx, change: RecordChange) => Promise<void>;

// On globalThis: a hook registered from instrumentation must be seen by every server bundle's copy of this
// module.
const g = globalThis as unknown as { __workWriteHooks?: WriteHook[] };
const hooks: WriteHook[] = (g.__workWriteHooks ??= []);

export function registerWriteHook(hook: WriteHook): () => void {
  hooks.push(hook);
  return () => {
    const i = hooks.indexOf(hook);
    if (i >= 0) hooks.splice(i, 1);
  };
}

/**
 * The portal projection runs first and is not a registered hook: it is part of the write itself, so no
 * writer can commit a record and leave a client's copy behind.
 */
export async function runWriteHooks(tx: Tx, change: RecordChange): Promise<void> {
  await emitProjection(tx, { kind: "record", change });
  for (const h of hooks) await h(tx, change);
}
