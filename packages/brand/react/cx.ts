/**
 * Join class names, dropping the falsy ones.
 *
 * Dependency-free on purpose: this package cannot reach a product's
 * `tailwind-merge` (it resolves outside every product's node_modules), and it
 * does not need to — the `fx-*` classes live in the `components` layer, so a
 * Tailwind utility a caller passes already outranks them by the cascade rather
 * than by being merged away.
 */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
