import type { z } from "zod/v3";

/**
 * RFC 9457 problem responses, for keyed endpoints. `headers` for WWW-Authenticate, `extensions` for members such
 * as a stable machine `code`. zod is a type-only import, so this module works without it.
 */
export function problem(
  status: number,
  title: string,
  detail?: string,
  headers: Record<string, string> = {},
  extensions: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({
      type: "about:blank",
      title,
      status,
      ...(detail !== undefined ? { detail } : {}),
      ...extensions,
    }),
    { status, headers: { ...headers, "content-type": "application/problem+json" } },
  );
}

/** 422 problem for a failed zod parse; field paths surface in `detail` via flatten(). */
export function zodProblem(err: z.ZodError, headers: Record<string, string> = {}): Response {
  return problem(422, "Validation failed", JSON.stringify(err.flatten()), headers);
}
