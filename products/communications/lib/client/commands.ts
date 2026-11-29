import type { ConversationStatus, ConversationSummary } from "../domain/types";
import type { StaffUser } from "../auth/types";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { write } from "./api";

export type ConversationCommandId = "assign" | "resolve" | "reopen" | "waiting";
export type ConversationCommand = {
  id: ConversationCommandId;
  label: string;
  change: { assigneeId?: string; status?: ConversationStatus };
};

// What PATCH /api/conversations/:id will accept from this user, minus no-ops.
// The route takes a status or an assignee from any active member who can see
// the inbox (the conversation being loaded proves that). These are the one-step
// changes; handing it to a teammate is "Assign to…" (InboxWorkspace), which
// opens the thread's owner menu on the people who can hold it.
export function conversationCommands(
  conversation: Pick<ConversationSummary, "status" | "assigneeId">,
  user: Pick<StaffUser, "id" | "status">,
): ConversationCommand[] {
  if (user.status !== "active") return [];
  const commands: ConversationCommand[] = [];
  if (conversation.assigneeId !== user.id)
    commands.push({ id: "assign", label: "Assign to me", change: { assigneeId: user.id } });
  if (conversation.status === "resolved")
    commands.push({ id: "reopen", label: "Reopen", change: { status: "open" } });
  else
    commands.push({ id: "resolve", label: "Resolve", change: { status: "resolved" } });
  if (conversation.status === "open")
    commands.push({ id: "waiting", label: "Set waiting", change: { status: "waiting" } });
  return commands;
}

export type ConversationChange = { assigneeId?: string | null; status?: ConversationStatus };

/**
 * Answers a conversation change with the suite's toast, and offers Undo: the changed fields put back as they were,
 * against the version the change produced. If somebody moved the conversation on in between, the PATCH refuses with
 * 409 and the undo says so rather than overwriting them.
 *
 * An Undo toast has no clock by default (toast-store.ts); this one is given ten seconds on purpose. It lands on the
 * thread, over the composer's Send button, and the next thing a person does after taking a conversation is reply:
 * a toast that waits there until dismissed is in the way of the very next action. Hovering or focusing the stack
 * (F8) still stops the clock.
 */
export function toastConversationChange(
  before: Pick<ConversationSummary, "id" | "contactName" | "status" | "assigneeId">,
  after: Pick<ConversationSummary, "version">,
  change: ConversationChange,
  said: string,
  headers: Record<string, string>,
  done: () => void,
): void {
  const back: ConversationChange = {};
  if ("assigneeId" in change) back.assigneeId = before.assigneeId;
  if ("status" in change) back.status = before.status;
  toast(`${before.contactName}: ${said}.`, {
    // Resolving is the job done; the other changes are just changes.
    tone: change.status === "resolved" ? "success" : "info",
    // An Undo toast keeps no clock by default; ten seconds is long enough to
    // change your mind and short enough that a run of resolves does not pile up.
    duration: 10_000,
    action: {
      label: "Undo",
      onClick: () =>
        void write(`/conversations/${before.id}`, { expectedVersion: after.version, ...back }, "PATCH", headers)
          .then(() => toast(`${before.contactName}: put back.`))
          .catch((error) => toastError("Could not undo that.", error))
          .finally(done),
    },
  });
}
