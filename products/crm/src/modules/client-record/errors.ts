/**
 * A refusal from the client record (documents, decisions), written for the
 * person or agent who asked: `actionError` shows it on a form and the MCP
 * layer passes it through in its own words (`mcp/errors.ts`), as it does
 * `CompanyError`. A driver error stays scrubbed.
 */
export class RecordError extends Error {}
