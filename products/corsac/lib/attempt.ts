import { errorMessage, isRedirect, toastError, type ToastOptions } from "@/packages/brand/react/toast-store";

/**
 * Every failure answers the person who acted, not only every success.
 *
 * `attempt` runs one action from a control. A refusal (`{ error }`) or a throw
 * (the network down, a 500, a service error the action did not expect) posts an
 * error toast titled in the action's words ("Could not void Q3 contract"), and
 * comes back as `{ error }`, so the caller can put back what it showed early and
 * stop its spinner: it never rejects, except for a redirect, which is a
 * navigation and passes through.
 *
 * `inline` is for a form whose refusals belong to a field: those stay the form's
 * to show, under the field, so only a throw is toasted. Either way the caller
 * gets `{ error }` for its own alert.
 */
export type AttemptOptions<T> = Omit<ToastOptions, "tone" | "description"> & {
  inline?: boolean | ((result: T) => boolean);
};

/** A server error in a production build is Next's sentence about digests; this is what it means to the reader. */
function reasonOf(error: unknown): unknown {
  const digest = typeof error === "object" && error !== null && "digest" in error;
  return digest ? { status: 500 } : error;
}

export async function attempt<T>(
  title: string,
  run: () => Promise<T>,
  { inline = false, ...toastOptions }: AttemptOptions<T> = {},
): Promise<T & { error?: string }> {
  let result: T;
  try {
    result = await run();
  } catch (e) {
    if (isRedirect(e)) throw e;
    const reason = reasonOf(e);
    toastError(title, reason, toastOptions);
    return { error: errorMessage(reason) } as T & { error?: string };
  }
  const error = (result as { error?: unknown } | null | undefined)?.error;
  const quiet = typeof inline === "function" ? inline(result) : inline;
  if (typeof error === "string" && error && !quiet) toastError(title, error, toastOptions);
  return result as T & { error?: string };
}

/**
 * `attempt` for an `ActionForm`'s action. A refusal stays the form's focused alert and is toasted too, so a form
 * below the fold or in a drawer still answers where the person is looking; a throw lands in both the same way.
 * `inline` keeps a refusal that belongs to one field (or a page with no Toaster: sign-in, invite, reset) to the form.
 */
export function guard<S>(
  title: string,
  action: (prev: S, data: FormData) => Promise<S>,
  inline: AttemptOptions<S>["inline"] = false,
): (prev: S, data: FormData) => Promise<S> {
  return (prev, data) => attempt(title, () => action(prev, data), { inline });
}
