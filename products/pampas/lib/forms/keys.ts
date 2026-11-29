import { slugify } from "@codefox/shared/format/slug.ts";

/**
 * The form-key rule and derivation, shared by the dashboard actions, the REST
 * forms route, and the MCP create_form tool — previously three verbatim
 * copies because route/tool files cannot export helpers.
 */
export const FORM_KEY = /^[a-z][a-z0-9_]*$/;

/** Derives a key from a form name — the dashboard's slug rule. */
export function slugifyFormKey(name: string): string {
  const slug = slugify(name, { separator: "_" });
  if (!slug) return "";
  return /^[a-z]/.test(slug) ? slug : `form_${slug}`;
}
