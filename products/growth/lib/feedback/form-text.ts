/** Undefined when it was not sent (or was a file). */
export const text = (form: FormData, name: string): string | undefined => {
  const v = form.get(name);
  return typeof v === "string" ? v : undefined;
};
