/**
 * A subscriber delivery's signature headers and what the answer means. Header names and signature formats are wire
 * format: each caller names its own, so every existing subscriber keeps verifying. The value is always
 * `sha256=<hex>`; a timestamped profile signs `signedBodyPayload(timestamp, body)`, in seconds.
 */

import { signBody, signedBodyPayload } from "../contracts/hmac.ts";

export type SignatureProfile =
  | {
      /** `sha256=<hex>` over the raw body. */
      kind: "body";
      header: string;
    }
  | {
      /** `sha256=<hex>` over `${timestamp}.${body}`, the timestamp sent beside it. */
      kind: "timestamped";
      header: string;
      timestampHeader: string;
    };

/** The caller's own headers first, then the timestamp where the profile has one, then the signature. */
export function signedHeaders(args: {
  body: string;
  secret: string;
  profile: SignatureProfile;
  headers?: Record<string, string>;
  now?: Date;
}): Record<string, string> {
  const out: Record<string, string> = { ...args.headers };
  if (args.profile.kind === "timestamped") {
    const timestamp = Math.floor((args.now ?? new Date()).getTime() / 1000).toString();
    out[args.profile.timestampHeader] = timestamp;
    out[args.profile.header] = signBody(signedBodyPayload(timestamp, args.body), args.secret);
  } else {
    out[args.profile.header] = signBody(args.body, args.secret);
  }
  return out;
}

export interface DeliveryVerdict {
  /** 2xx. */
  ok: boolean;
  /** 410: the receiver said it is gone for good; disable rather than retry. */
  gone: boolean;
  /** A 4xx other than 408 / 425 / 429: the subscriber refuses it, so retrying will not change that. */
  permanent: boolean;
}

/** What a subscriber's HTTP status means for the delivery. */
export function judgeStatus(status: number): DeliveryVerdict {
  const ok = status >= 200 && status < 300;
  return {
    ok,
    gone: status === 410,
    permanent: !ok && status >= 400 && status < 500 && ![408, 425, 429].includes(status),
  };
}

