/**
 * The message is the path that is wrong ("filters.2.value: …") and what would be right; on the MCP
 * allow-list, so an agent reads it as written. Dependency-free, so the schema, the engine and the tool can
 * all throw it.
 */
export class ReportError extends Error {
  constructor(
    message: string,
    /**
     * The field or record type this instance does not have. A saved widget on it shows "Unavailable: <this>",
     * never a zero.
     */
    readonly unavailable?: string,
  ) {
    super(message);
  }
}
