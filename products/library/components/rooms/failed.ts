import { isRedirect, toastError } from "@/packages/brand/react/toast-store";

/**
 * A room action that threw (the network down, a 500, a server action that crashed) said in the shared toast titled
 * `failed`, never left to the error boundary or an unhandled rejection: what `call` answered, or null once said. A
 * refusal (`{ error }`) is an answer, and stays the caller's to say. A redirect is a navigation and passes through.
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

/** `ActionForm`'s `onError`, shared with settings and every other form (components/settings/saved.ts). */
export { toastRefusal } from "@/components/settings/saved";
