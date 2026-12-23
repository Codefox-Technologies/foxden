import { isRedirect, toastError } from "@/packages/brand/react/toast-store";

/**
 * A room action that threw is said in a toast titled `failed`, never left to the error boundary. Null once
 * said. A refusal (`{ error }`) stays the caller's to say, and a redirect passes through.
 */
export async function caught<T>(failed: string, call: Promise<T>, options: { id?: string } = {}): Promise<T | null> {
  try {
    return await call;
  } catch (error) {
    if (isRedirect(error)) throw error;
    toastError(failed, error, options);
    return null;
  }
}

export { toastRefusal } from "@/components/settings/saved";
