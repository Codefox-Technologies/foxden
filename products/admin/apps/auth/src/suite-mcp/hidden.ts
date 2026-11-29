/**
 * Tools the gateway leaves out of `tools/list` and its index, though a product still lists them: a tool
 * whose product description starts with `RETIRED` always answers an error, so listing it costs every
 * session its schema for nothing.
 *
 * Earlier this also hid "superseded" tools (a single whose whole job a bulk or `action` tool
 * does) so a client that cached the old name kept working. The product owner retired the per-product
 * MCP doors and dropped that compatibility the same day, so the products deleted those tools instead.
 */
export function isHidden(_name: string, description: unknown): boolean {
  return typeof description === "string" && description.trimStart().startsWith("RETIRED");
}
