import { createPrivateKey, sign } from "node:crypto";
import { NextRequest } from "next/server";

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
