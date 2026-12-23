import { clientIp } from "@/lib/auth/request-guard";
import { env } from "@/lib/config/env";
import { readerMayAct } from "./reader";

/**
 * No cookie, no Origin, no session: the token is the credential. Each answer is uncached and kept out of search
 * engines; a browser's form is sent back to its page (303) while a mail app's one-click POST gets its plain 200.
 */
export const READER_HEADERS = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "content-type": "text/plain; charset=utf-8" } as const;

export function tooMany(): Response {
  return new Response("Too many requests from here. Wait a minute, then try again.", { status: 429, headers: { ...READER_HEADERS, "retry-after": "60" } });
}

export function doesNotWork(): Response {
  return new Response("This link does not work. Open it from the email again.", { status: 400, headers: READER_HEADERS });
}

export function backTo(path: string): Response {
  return new Response(null, { status: 303, headers: { ...READER_HEADERS, location: `${env().BASE_URL}${path}` } });
}

export const mayAct = (req: Request, token: string): boolean => readerMayAct(clientIp(req) ?? "unknown", token);

export async function formOf(req: Request): Promise<FormData> {
  try {
    return await req.formData();
  } catch {
    return new FormData();
  }
}
