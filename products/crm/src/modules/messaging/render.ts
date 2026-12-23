import { escapeHtml } from "@codefox/shared/email/html.ts";

/**
 * `{{variable}}` substitution only. Unknown variables render as an empty string, and values are not
 * escaped here.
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

/** Values are HTML-escaped, for body_html. */
export function renderHtmlTemplate(template: string, vars: TemplateVars): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    return escapeHtml(vars[key] ?? "");
  });
}
