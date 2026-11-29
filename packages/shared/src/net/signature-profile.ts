/**
 * One signed POST to a subscriber's URL: the headers a signature profile
 * produces, and what the answer means.
 *
 * **Why this is here.** Corsac's webhooks (`lib/webhooks/deliver.ts`), Pampas'
 * destinations (`lib/destinations/webhook.ts`) and Admin's event router
 * (`contracts/suite-events-delivery.ts`) each signed a body with an HMAC,
 * built the header set, called `pinnedPost` and then re-derived "2xx is
 * delivered, 410 is gone, 4xx will not get better". The three now take this
 * one module. The send is `net/outbound.ts`'s `pinnedPost`. Resolving the
 * address (each product's own outbound policy), the retry schedule (`jobs/retry.ts`) and the delivery log (each product's own
 * table: Corsac one row per attempt, Pampas an attempt row plus the delivery's
 * state) stay with the product.
 *
 * **Header names and signature formats are wire format** and are not decided
 * here: each caller names its signature header, its timestamp header (or none)
 * and its extra headers, so every existing subscriber verifies exactly what it
 * verified before. The value is always `signBody(...)`, `sha256=<hex>`; a
 * timestamped profile signs `signedBodyPayload(timestamp, body)` and sends the
 * timestamp in seconds.
 */

import { signBody, signedBodyPayload } from "../contracts/hmac.ts";

export type SignatureProfile =
  | {
      /** `sha256=<hex>` over the raw body: Corsac, and Pampas' `den` profile. */
      kind: "body";
      header: string;
    }
  | {
      /** `sha256=<hex>` over `${timestamp}.${body}`, the timestamp sent beside it. */
      kind: "timestamped";
      header: string;
      timestampHeader: string;
    };

/**
 * The request headers for one delivery of `body`: the caller's own `headers`
 * first (content-type, event id, delivery id ...), then the timestamp where the
 * profile has one, then the signature.
 */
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

