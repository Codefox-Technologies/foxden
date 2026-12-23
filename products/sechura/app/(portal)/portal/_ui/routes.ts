import { currentPortalActorFromRequest } from "@/lib/portal/auth/current";
import { portalSameOrigin } from "@/lib/portal/auth/request";
import { portalRoute } from "@/lib/portal/auth/routes";
import type { PortalActor } from "@/lib/portal/contract";
import { logError } from "@/lib/ops/log";

const NO_STORE = { "cache-control": "no-store" };
export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

export async function portalCaller(req: Request, opts: { post: boolean }): Promise<{ actor: PortalActor } | { refuse: Response }> {
  const route = await portalRoute(req);
  if (!route) return { refuse: new Response("Not found", { status: 404, headers: NO_STORE }) };
  if (opts.post && !portalSameOrigin(req.headers, route.origin)) return { refuse: json({ error: "Bad origin." }, 403) };
  const actor = await currentPortalActorFromRequest();
  if (!actor || actor.workspaceId !== route.origin.workspaceId) return { refuse: json({ error: "Your session has ended. Sign in again to carry on." }, 401) };
  return { actor };
}

/** A domain refusal as the portal answers it (its message is written for a person); anything else, plainly. */
export function refusalResponse(e: unknown): Response {
  const err = e as { name?: unknown; code?: unknown; message?: unknown };
  if (err?.name === "DomainError" && typeof err.message === "string") {
    const status = err.code === "not_found" ? 404 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : 400;
    return json({ error: err.message, code: err.code }, status);
  }
  logError("[portal] route failed", e);
  return json({ error: "That didn't go through. Please try again in a moment." }, 500);
}

/** At most `max` files are read. */
export async function uploadsOf(form: FormData, max: number): Promise<Array<{ name: string; contentType: string; bytes: Uint8Array }>> {
  const files = form.getAll("files").filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f && (f as File).size > 0);
  return Promise.all(files.slice(0, max + 1).map(async (f) => ({ name: f.name, contentType: f.type || "application/octet-stream", bytes: new Uint8Array(await f.arrayBuffer()) })));
}

/** 5 files of 10 MB, the form's own fields and some slack: anything bigger is refused before it is read. */
export const MAX_POST_BYTES = 5 * 10 * 1024 * 1024 + 256 * 1024;

/**
 * These routes are outside proxy.ts's matcher, so nothing else bounds what `formData()` reads: the length must
 * be declared and within MAX_POST_BYTES. HTTP framing then holds the body to it.
 */
export function bodyRefusal(req: Request): Response | null {
  const declared = req.headers.get("content-length");
  if (declared === null || !/^\d{1,12}$/.test(declared)) return json({ error: "Send the form again: its size wasn't given." }, 411);
  if (Number(declared) > MAX_POST_BYTES) return json({ error: "That's too big to send. Files can be up to 10 MB, five at a time." }, 413);
  return null;
}

/** The posted form, or null when the body doesn't parse as one (cut off, or not multipart). */
export async function formOf(req: Request): Promise<FormData | null> {
  try { return await req.formData(); } catch { return null; }
}

export const unreadable = () => json({ error: "That didn't arrive whole. Please try again." }, 400);
