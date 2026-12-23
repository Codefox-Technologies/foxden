import { PUBLIC_FORM_COPY } from "@/lib/forms/words";

export const dynamic = "force-dynamic";

/**
 * The old address of forms drawn by Swift, kept for pages that still have one: 410 with a sentence. Nothing is
 * read from the request.
 */
export function POST(): Response {
  return Response.json({ state: "gone", title: PUBLIC_FORM_COPY.moved.title, message: PUBLIC_FORM_COPY.moved.body }, { status: 410, headers: { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" } });
}
