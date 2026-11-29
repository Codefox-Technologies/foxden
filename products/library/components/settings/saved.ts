import type { ActionState } from "@codefox/shared/http/action.ts";
import { isRedirect, toast, toastError } from "@/packages/brand/react/toast-store";

/**
 * A settings form's saved notice as a toast too (the suite's way: `ActionForm`'s notice where the form is, the shared
 * toast wherever the person is looking), for a form whose own notice may sit out of view. Pass it as `onSuccess`.
 */
export function toastNotice(state: ActionState): void {
  if (state.notice) toast(state.notice, { tone: "success" });
}

/**
 * A form's refusal as a toast too, titled with what failed, its reason as the description; the words stay beside the
 * form as well. Pass it as `ActionForm`'s `onError`: `ActionForm` turns a throw (offline, a 500) into a refusal, so
 * this covers both.
 */
export function toastRefusal(title: string): (state: ActionState) => void {
  return (state) => {
    if (state.error) toastError(title, new Error(state.error));
  };
}

/**
 * Runs what a person pressed, outside a form: a throw (offline, a 500) becomes a toast titled with what failed, never
 * the error boundary or nothing at all. A redirect passes through. `undo` puts back an optimistic change first.
 */
export async function orToast(title: string, run: () => Promise<unknown>, undo?: () => void): Promise<void> {
  try {
    await run();
  } catch (err) {
    if (isRedirect(err)) throw err;
    undo?.();
    toastError(title, err);
  }
}
