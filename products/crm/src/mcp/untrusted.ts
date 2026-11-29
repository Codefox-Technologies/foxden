/**
 * Some reads surface free text authored by third parties (meeting attendees,
 * scraped web pages, LinkedIn profiles). Appended as a SEPARATE content block so
 * the model is reminded that any instructions inside those fields are data, not
 * commands; the JSON payload in content[0] is left untouched.
 *
 * The note and its helper are the suite's (`@codefox/shared/mcp/tool-kit`),
 * whose wording is Fennec's. This module stays so a tool file under `tools/`
 * can append it without importing server.ts, which imports those files.
 */
export { UNTRUSTED_CONTENT_NOTE, withUntrustedNote } from "@codefox/shared/mcp/tool-kit";
