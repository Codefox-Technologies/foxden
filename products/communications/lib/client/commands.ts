import type { ConversationStatus, ConversationSummary } from "../domain/types";
import type { StaffUser } from "../auth/types";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { write } from "./api";

export type ConversationCommandId = "assign" | "resolve" | "reopen" | "waiting";
type ConversationCommand = {
  id: ConversationCommandId;
  label: string;
  change: { assigneeId?: string; status?: ConversationStatus };
};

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
 * Undo writes against the version the change produced, so if somebody moved the conversation on in between it is
 * refused with 409.
 * The toast gets ten seconds, unlike other Undo toasts, because it lands over the composer's Send button.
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
