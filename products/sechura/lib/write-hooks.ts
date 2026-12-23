import { registerCardHooks } from "@/lib/core/card/notify";
import { registerUndoHook } from "@/lib/core/undo/undo";
import { registerAutomationHooks } from "@/lib/automations/engine/hook";
import { registerSlaHook } from "@/lib/core/sla/clock";
import { registerApprovalHooks } from "@/lib/core/approvals/jobs";
import { registerAiMarkHook } from "@/lib/ai/step/marks";
import { registerPortalNotifyHook } from "@/lib/portal/notify";
import { registerSuiteEventHook } from "@/lib/suite-events/emit";
import { registerWorkHook } from "@/lib/suite/work-door";
import { registerAutoFollowHook } from "@/lib/core/preferences/follow";

/**
 * Registered in BOTH processes that issue record commands: the web app (instrumentation.ts) and the job
 * worker (an import writes through createRecord too). Add hooks here, not in either entrypoint.
 * Idempotent. Search indexing is not a hook: the core commands do it themselves.
 */
export function registerAppWriteHooks(): void {
  registerCardHooks();
  registerUndoHook();
  registerAutomationHooks(); // Record events → automation triggers and record waits
  registerSlaHook(); // SLA clocks follow stage, assignment and comments
  registerApprovalHooks(); // Edits start a new approval generation; archiving cancels
  registerAiMarkHook(); // An automation's write of AI text marks the field; nothing for any other write
  registerPortalNotifyHook(); // A client hears of a status change it follows, or a reply to its comment
  registerAutoFollowHook(); // A person who chose to follows what they create or are put on
  registerSuiteEventHook(); // An item finished is told to the suite (ids only)
  registerWorkHook(); // The app a record was asked for from hears when it is finished
}
