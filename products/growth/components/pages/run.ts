import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { toast, toastError } from "@/packages/brand/react/Toaster";

/** True when it went. */
export async function run(act: () => Promise<ActionState>, fail: string): Promise<boolean> {
  const done = await answerOf(act());
  if (done.error) {
    toastError(fail, done.error);
    return false;
  }
  toast(done.notice ?? "Done.", { tone: "success" });
  return true;
}
