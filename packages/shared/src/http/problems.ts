import type { z } from "zod/v3";

/**
 * RFC 9457 problem responses — the error shape for keyed endpoints (/api/v1
 * and /api/mcp transport errors). Plain `Response` so route handlers can
 * return it directly.
 *
 * Written twice before this (Corsac and Pampas, the Pampas copy headed "Ported
 * from Corsac"); Pampas' superset is what lands here — `headers` for
 * WWW-Authenticate, and `extensions` for RFC 9457 extension members (a stable
 * machine `code` such as `revision_conflict`, or `issues` carrying validation
 * paths).
 *
 * zod is a type-only import here, so this module stays usable without it.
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
