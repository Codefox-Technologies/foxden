/**
 * The submission a failed server action echoes back so its form can refill.
 *
 * React 19 resets a `<form action={fn}>` on every submit: `startHostTransition`
 * queues a `requestFormReset`, and the commit that lands the action's result
 * calls `form.reset()`. That is right for an action that redirects and wrong for
 * one that returns a refusal — the fields are blanked underneath the error the
 * person is being asked to act on. The New Lead panel lost all twelve that way,
 * which left its duplicate override ("Not a duplicate — create anyway": tick,
 * submit again) unreachable without retyping the lead first.
 *
 * Echoing the submission back and driving each field's `defaultValue` from it
 * turns that reset into a restore: `reset()` puts back whatever `defaultValue`
 * holds, and by then it holds what was typed.
 *
 * Files are dropped — a File cannot seed a `defaultValue`, and an upload has no
 * business travelling back down. Nothing else is filtered, so an action handling
 * a secret must not hand its form data to this.
 */
export function formValues(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") values[key] = value;
  }
  return values;
}
