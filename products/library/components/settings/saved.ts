import type { ActionState } from "@codefox/shared/http/action.ts";
import { isRedirect, toast, toastError } from "@/packages/brand/react/toast-store";

/** For a form whose own notice may sit out of view. Pass it as `onSuccess`. */
export function toastNotice(state: ActionState): void {
  if (state.notice) toast(state.notice, { tone: "success" });
}

/** Pass it as `onError`: `ActionForm` turns a throw (offline, a 500) into a refusal, so this covers both. */
export function toastRefusal(title: string): (state: ActionState) => void {
  return (state) => {
    if (state.error) toastError(title, new Error(state.error));
  };
}

/**
 * For an action outside a form: a throw becomes a toast, never the error boundary. A redirect passes
 * through. `undo` puts back an optimistic change first.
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
