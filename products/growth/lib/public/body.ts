import { readCapped } from "@codefox/shared/http/body.ts";

/**
 * A request's body, read no further than `max` bytes: null once it passes the cap, whatever length the request
 * claimed.
 */
export { readCapped };

/** Sign-ups and guide requests carry short fields and verification tokens, no files. */
export const PUBLIC_FORM_BYTES = 1024 * 1024;
// Every form has an email field where the hosted page and embeds can show this refusal.
export const FORM_TOO_LARGE = { state: "invalid", errors: { email: "This form is too large. Shorten your answers and try again." } };

/** Check the stream before the multipart parser buffers it. Only an over-limit body returns null. */
export async function readCappedForm(req: Request, max: number): Promise<FormData | null> {
  try {
    const bytes = await readCapped(req, max);
    if (!bytes) return null;
    return await new Response(bytes, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    return new FormData();
  }
}
