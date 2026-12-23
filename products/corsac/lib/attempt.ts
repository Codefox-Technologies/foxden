import { errorMessage, isRedirect, toastError, type ToastOptions } from "@/packages/brand/react/toast-store";

/**
 * Never rejects: a refusal or a throw posts an error toast and comes back as `{ error }`, so the caller can
 * put back what it showed early. A redirect is a navigation and passes through. `inline` is for a refusal that
 * belongs to a field: only a throw is toasted then.
 */
type AttemptOptions<T> = Omit<ToastOptions, "tone" | "description"> & {
  inline?: boolean | ((result: T) => boolean);
};

/** A production server error is Next's sentence about digests; this is what it means to the reader. */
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
 * A refusal is toasted as well as shown in the form, which may be below the fold. `inline` keeps it to the
 * form: for a refusal of one field, or a page with no Toaster (sign-in, invite, reset).
 */
export function guard<S>(
  title: string,
  action: (prev: S, data: FormData) => Promise<S>,
  inline: AttemptOptions<S>["inline"] = false,
): (prev: S, data: FormData) => Promise<S> {
  return (prev, data) => attempt(title, () => action(prev, data), { inline });
}
