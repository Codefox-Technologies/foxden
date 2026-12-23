/** RFC 7644 §3.12. `reason` is Sechura's own word for the audit row, in terms an admin reads. */
export type ScimType =
  | "invalidFilter" | "tooMany" | "uniqueness" | "mutability" | "invalidSyntax"
  | "invalidPath" | "noTarget" | "invalidValue" | "invalidVers" | "sensitive";

export class ScimError extends Error {
  constructor(
    readonly status: number,
    readonly scimType: ScimType | undefined,
    readonly detail: string,
    readonly reason: string = scimType ?? `http_${status}`,
  ) {
    super(detail);
    this.name = "ScimError";
  }
}

export const isScimError = (e: unknown): e is ScimError => e instanceof ScimError;

export const invalidValue = (detail: string, reason = "invalid_value") => new ScimError(400, "invalidValue", detail, reason);
export const invalidSyntax = (detail: string) => new ScimError(400, "invalidSyntax", detail, "invalid_syntax");
export const invalidFilter = (detail: string) => new ScimError(400, "invalidFilter", detail, "invalid_filter");
export const invalidPath = (detail: string) => new ScimError(400, "invalidPath", detail, "invalid_path");
/**
 * One sentence for a user or group that doesn't exist or that SCIM may not see: guests, clients, agents,
 * hand-made teams.
 */
export const NOT_FOUND_DETAIL = "No such resource.";
export const scimNotFound = () => new ScimError(404, undefined, NOT_FOUND_DETAIL, "not_found");
