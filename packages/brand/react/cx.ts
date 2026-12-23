/**
 * No `tailwind-merge`, on purpose: it does not resolve from here, and `fx-*` classes live in the `components`
 * layer, so a caller's Tailwind utility already outranks them.
 */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
