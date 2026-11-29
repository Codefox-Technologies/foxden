import { ROLES, type Role } from "@codefox/shared/access";
import { z } from "zod/v3";

/**
 * GET /api/v1/me (0033). Zod-only imports: the OpenAPI registry consumes this.
 * `kind` is how an integration tells an organisation service identity's key
 * (`agent`) from a person's (Fennec's Settings warns on a person's).
 */
export const meResponseSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  kind: z.enum(["person", "agent"]),
  // The suite's roles, never re-spelled here (vocabulary-parity).
  role: z.enum(ROLES as [Role, ...Role[]]),
});
