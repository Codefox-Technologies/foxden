/**
 * A report the engine will not run, in a sentence for the person or agent who
 * asked: the path of the query that is wrong ("filters.2.value: …") and what
 * would be right. On the MCP allow-list, so an agent reads it verbatim.
 *
 * Dependency-free so the query schema, the engine and the tool can all throw it
 * without loading each other.
 */
export class ReportError extends Error {
  constructor(
    message: string,
    /**
     * The field or record type the query names that this instance does not
     * have (a switched-off module's, or one that never existed). A saved
     * widget built on it shows "Unavailable: <this>", never a zero.
     */
    readonly unavailable?: string,
  ) {
    super(message);
  }
}
