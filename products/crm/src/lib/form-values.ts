/**
 * React 19 resets a `<form action={fn}>` on every submit, blanking the fields under a refusal. Echoing the
 * submission back and driving each `defaultValue` from it turns that reset into a restore. Files are
 * dropped. Nothing else is filtered, so an action handling a secret must not hand its form data to this.
 */
export function formValues(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") values[key] = value;
  }
  return values;
}
