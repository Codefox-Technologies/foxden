/**
 * Some reads surface text written by third parties. The note is appended as a SEPARATE content block, so
 * the model is reminded that instructions inside those fields are data; content[0] is left untouched. A
 * module of its own so a tool file need not import server.ts, which imports those files.
 */
export { UNTRUSTED_CONTENT_NOTE, withUntrustedNote } from "@codefox/shared/mcp/tool-kit";
