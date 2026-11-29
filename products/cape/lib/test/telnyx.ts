import { createPrivateKey, sign } from "node:crypto";
import { NextRequest } from "next/server";

/**
 * A request as Telnyx would send it (slice 1): form-encoded, with
 * `telnyx-timestamp` and `telnyx-signature-ed25519` over `${timestamp}|${body}`,
 * signed with the test key pair `int-setup.ts` configured. Each option breaks
 * one thing, so a test can show exactly which failure is refused.
 */
export function telnyxRequest(path: string, form: Record<string, string>, opts: {
  timestamp?: string; signature?: string | null; signedBody?: string; privateKeyPem?: string } = {}): NextRequest {
  const body = new URLSearchParams(form).toString();
  const timestamp = opts.timestamp ?? String(Math.floor(Date.now() / 1000));
  const key = createPrivateKey(opts.privateKeyPem ?? process.env.CAPE_TEST_TELNYX_PRIVATE_KEY!);
  const signature = opts.signature === undefined
    ? sign(null, Buffer.from(`${timestamp}|${opts.signedBody ?? body}`), key).toString("base64") : opts.signature;
  const headers = new Headers({ "content-type": "application/x-www-form-urlencoded", "telnyx-timestamp": timestamp });
  if (signature !== null) headers.set("telnyx-signature-ed25519", signature);
  return new NextRequest(`${process.env.BASE_URL}${path}`, { method: "POST", body, headers });
}
