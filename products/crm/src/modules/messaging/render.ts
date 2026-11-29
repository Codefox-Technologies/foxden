import { escapeHtml } from "@codefox/shared/email/html.ts";

/** The suite's one escape, re-exported so partner-facing mail modules import it without naming the vendor. */
export { escapeHtml };

/**
 * Minimal, safe template rendering: `{{variable}}` substitution only —
 * no logic, no partials. Unknown variables render as empty string.
 */

export interface TemplateVars {
  firstName?: string;
  lastName?: string;
  fullName?: string;
  companyName?: string;
  dealTitle?: string;
  brandName?: string;
  senderName?: string;
  [key: string]: string | undefined;
}

export function renderTemplate(template: string, vars: TemplateVars): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    return vars[key] ?? "";
  });
}

/** Same substitution but HTML-escapes variable values (for body_html). */
export function renderHtmlTemplate(template: string, vars: TemplateVars): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    return escapeHtml(vars[key] ?? "");
  });
}
